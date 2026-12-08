import type {
  UploadSessionMeta,
  UploadStaging,
} from '@/fileUpload/staging/types';
import { newId } from '@/metadata/ids';
import type { MetaKv } from '@/metadata/types';

export type StagingHarness = {
  /** The shared store both replicas read. */
  kv: MetaKv;
  /** A fresh staging view, like one more API replica. */
  replica: (o?: { chunkMaxBytes?: number }) => UploadStaging;
};

const sessionId = () => `s${newId()}`.slice(0, 32).toLowerCase();

function meta(over: Partial<UploadSessionMeta> = {}): UploadSessionMeta {
  return {
    sessionId: sessionId(),
    teamId: 'team-1',
    userId: 'user-1',
    fileName: 'a.csv',
    totalBytes: 1000,
    bytesReceived: 0,
    gzipped: false,
    createdAtMs: Date.now(),
    updatedAtMs: Date.now(),
    chunkCount: 0,
    ...over,
  };
}

async function read(staging: UploadStaging, id: string): Promise<string> {
  const parts: Buffer[] = [];
  for await (const piece of await staging.openPayload(id)) {
    parts.push(Buffer.from(piece));
  }
  return Buffer.concat(parts).toString('utf8');
}

/**
 * Chunk staging as the API uses it from several replicas at once (H3). Every
 * case writes through one replica and reads through another.
 */
export function describeUploadStaging(
  backend: string,
  setup: () => Promise<StagingHarness>,
): void {
  describe(`upload staging (two replicas): ${backend}`, () => {
    let h: StagingHarness;
    let a: UploadStaging;
    let b: UploadStaging;
    beforeAll(async () => {
      h = await setup();
      a = h.replica();
      b = h.replica();
    });

    it('stores a 3-chunk upload that alternates replicas and reads it back from either', async () => {
      const m = meta();
      await a.createSession(m);
      const chunks = ['id,name\n', '1,alpha\n', '2,beta\n'];
      let cur = (await b.getSession(m.sessionId))!;
      for (const [i, text] of chunks.entries()) {
        const writer = i % 2 === 0 ? a : b;
        cur = await writer.appendChunk(cur, Buffer.from(text), {
          gzipped: false,
          nowMs: Date.now(),
        });
      }
      expect(cur.bytesReceived).toBe(chunks.join('').length);
      expect(cur.chunkCount).toBe(3);
      expect(await read(a, m.sessionId)).toBe(chunks.join(''));
      expect(await read(b, m.sessionId)).toBe(chunks.join(''));
    });

    it('lets one of two concurrent appends at the same offset win and leaves no orphan chunk', async () => {
      const m = meta();
      await a.createSession(m);
      const first = await a.appendChunk(m, Buffer.from('aaaa'), {
        gzipped: false,
        nowMs: Date.now(),
      });
      const results = await Promise.allSettled([
        a.appendChunk(first, Buffer.from('bbbb'), {
          gzipped: false,
          nowMs: Date.now(),
        }),
        b.appendChunk(first, Buffer.from('cccc'), {
          gzipped: false,
          nowMs: Date.now(),
        }),
      ]);
      const ok = results.filter(r => r.status === 'fulfilled');
      const lost = results.filter(r => r.status === 'rejected');
      expect(ok).toHaveLength(1);
      expect(lost).toHaveLength(1);
      expect((lost[0] as PromiseRejectedResult).reason).toMatchObject({
        status: 409,
        code: 'OFFSET_MISMATCH',
      });
      const stored = await b.getSession(m.sessionId);
      expect(stored?.chunkCount).toBe(2);
      expect(stored?.bytesReceived).toBe(8);
      expect(
        await h.kv.getBinary('upload_chunks', `${m.sessionId}::2`),
      ).toBeNull();
      expect(['aaaabbbb', 'aaaacccc']).toContain(await read(a, m.sessionId));
    });

    it('rejects a stale offset from a replica that read old meta', async () => {
      const m = meta();
      await a.createSession(m);
      await a.appendChunk(m, Buffer.from('1234'), {
        gzipped: false,
        nowMs: Date.now(),
      });
      await expect(
        b.appendChunk(m, Buffer.from('zzzz'), {
          gzipped: false,
          nowMs: Date.now(),
        }),
      ).rejects.toMatchObject({ status: 409, code: 'OFFSET_MISMATCH' });
    });

    it('refuses a fresh in-flight append, and takes over a stale one', async () => {
      const m = meta();
      await a.createSession(m);
      const key = `${m.sessionId}::meta`;
      const cur = (await h.kv.get<UploadSessionMeta>('upload_chunks', key))!;
      await h.kv.replace(
        'upload_chunks',
        key,
        { ...cur.value, pending: { n: 0, at: Date.now() } },
        { cas: cur.cas },
      );
      await expect(
        b.appendChunk(m, Buffer.from('data'), {
          gzipped: false,
          nowMs: Date.now(),
        }),
      ).rejects.toMatchObject({ status: 409 });

      const fresh = (await h.kv.get<UploadSessionMeta>('upload_chunks', key))!;
      await h.kv.replace(
        'upload_chunks',
        key,
        { ...fresh.value, pending: { n: 0, at: 1 } },
        { cas: fresh.cas },
      );
      const done = await b.appendChunk(m, Buffer.from('data'), {
        gzipped: false,
        nowMs: Date.now(),
      });
      expect(done.chunkCount).toBe(1);
      expect(done.pending).toBeUndefined();
      expect(await read(a, m.sessionId)).toBe('data');
    });

    it('fails the read with UPLOAD_INCOMPLETE when a chunk is gone', async () => {
      const m = meta();
      await a.createSession(m);
      const cur = await a.appendChunk(m, Buffer.from('one,'), {
        gzipped: false,
        nowMs: Date.now(),
      });
      await b.appendChunk(cur, Buffer.from('two'), {
        gzipped: false,
        nowMs: Date.now(),
      });
      await h.kv.remove('upload_chunks', `${m.sessionId}::0`);
      await expect(read(a, m.sessionId)).rejects.toMatchObject({
        status: 410,
        code: 'UPLOAD_INCOMPLETE',
      });
    });

    it('reports a missing session as null and as not found when opened', async () => {
      const id = sessionId();
      expect(await a.getSession(id)).toBeNull();
      await expect(a.openPayload(id)).rejects.toMatchObject({ status: 404 });
    });

    it('removes the session and every chunk', async () => {
      const m = meta();
      await a.createSession(m);
      await a.appendChunk(m, Buffer.from('abc'), {
        gzipped: false,
        nowMs: Date.now(),
      });
      await b.remove(m.sessionId);
      expect(await a.getSession(m.sessionId)).toBeNull();
      expect(
        await h.kv.getBinary('upload_chunks', `${m.sessionId}::0`),
      ).toBeNull();
    });

    it('collects job errors from both replicas, in order, with one header', async () => {
      const jobId = `j${newId()}`.toLowerCase().slice(0, 32);
      const small = { chunkMaxBytes: 16 };
      const ra = h.replica(small);
      const rb = h.replica(small);
      expect(await ra.readJobErrors(jobId)).toBeNull();
      await ra.appendJobErrors(jobId, 'line,message\n', '1,first error\n');
      await rb.appendJobErrors(
        jobId,
        'line,message\n',
        '2,second error that spans parts\n',
      );
      expect(await ra.readJobErrors(jobId)).toBe(
        'line,message\n1,first error\n2,second error that spans parts\n',
      );
    });
  });
}
