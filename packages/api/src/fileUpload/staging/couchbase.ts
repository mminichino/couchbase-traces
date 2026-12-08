import { CasConflictError, NotFoundError } from '@/metadata/errors';
import type { MetaKv } from '@/metadata/types';

import {
  assertSafeId,
  type SweepResult,
  type UploadSessionMeta,
  UploadSessionMetaSchema,
  type UploadStaging,
  UploadStorageError,
} from './types';

const C = 'upload_chunks' as const;
/** An append that has not committed after this long is treated as crashed. */
const PENDING_STALE_MS = 30_000;

const metaKey = (sessionId: string) => `${sessionId}::meta`;
const chunkKey = (sessionId: string, n: number) => `${sessionId}::${n}`;
const errSeqKey = (jobId: string) => `job::${jobId}::seq`;
const errChunkKey = (jobId: string, n: number) => `job::${jobId}::${n}`;

/**
 * Staging in the `upload_chunks` collection, shared by every replica. Session
 * meta lives at `<sessionId>::meta` and chunk n at `<sessionId>::<n>`. Every
 * write carries an expiry, so abandoned sessions disappear on their own and
 * there is nothing to sweep.
 *
 * An append claims chunk n by CAS-replacing the meta with a `pending` marker
 * first. Two replicas appending at the same offset race on that one CAS: the
 * loser gets 409 before it writes any chunk, so a duplicate leaves no orphan.
 * A replica that dies after the claim is taken over once the marker is stale.
 */
export class CouchbaseUploadStaging implements UploadStaging {
  constructor(
    private readonly kv: () => MetaKv,
    private readonly o: {
      abandonedTtlMs: number;
      chunkMaxBytes: number;
      now?: () => number;
    },
  ) {}

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  private expiry(): Date {
    return new Date(this.now() + this.o.abandonedTtlMs);
  }

  async createSession(meta: UploadSessionMeta): Promise<void> {
    await this.kv().insert(C, metaKey(meta.sessionId), meta, {
      expiry: this.expiry(),
    });
  }

  async getSession(sessionId: string): Promise<UploadSessionMeta | null> {
    assertSafeId(sessionId, 'session');
    const doc = await this.kv().get<unknown>(C, metaKey(sessionId));
    if (!doc) return null;
    const parsed = UploadSessionMetaSchema.safeParse(doc.value);
    return parsed.success ? parsed.data : null;
  }

  async appendChunk(
    prev: UploadSessionMeta,
    data: Uint8Array,
    update: { gzipped: boolean; nowMs: number },
  ): Promise<UploadSessionMeta> {
    const kv = this.kv();
    const key = metaKey(prev.sessionId);
    const mismatch = (why: string) =>
      new UploadStorageError(409, 'OFFSET_MISMATCH', why);

    const cur = await kv.get<unknown>(C, key);
    const parsed = UploadSessionMetaSchema.safeParse(cur?.value);
    if (!cur || !parsed.success) {
      throw new UploadStorageError(
        404,
        'SESSION_NOT_FOUND',
        'Upload session not found',
      );
    }
    const meta = parsed.data;
    if (meta.bytesReceived !== prev.bytesReceived) {
      throw mismatch(
        `Expected chunk offset ${meta.bytesReceived}, got ${prev.bytesReceived}`,
      );
    }
    if (
      meta.pending &&
      this.now() - meta.pending.at < PENDING_STALE_MS &&
      data.byteLength > 0
    ) {
      throw mismatch('Another chunk for this upload is being stored');
    }

    const bytesReceived = meta.bytesReceived + data.byteLength;
    const n = meta.chunkCount;
    const committed: UploadSessionMeta = {
      ...meta,
      bytesReceived,
      gzipped: update.gzipped,
      updatedAtMs: update.nowMs,
      chunkCount: data.byteLength > 0 ? n + 1 : n,
      pending: undefined,
    };

    if (data.byteLength === 0) {
      await this.replaceMeta(key, committed, cur.cas);
      return committed;
    }

    // Claim chunk n. Only one of any set of concurrent appenders wins this.
    const claimed = await this.replaceMeta(
      key,
      { ...meta, pending: { n, at: this.now() } },
      cur.cas,
    );
    await kv.upsertBinary(C, chunkKey(meta.sessionId, n), Buffer.from(data), {
      expiry: this.expiry(),
    });
    // A conflict here means our claim went stale and someone took chunk n
    // over; the chunk now belongs to them, so it is not removed.
    await this.replaceMeta(key, committed, claimed);
    return committed;
  }

  private async replaceMeta(
    key: string,
    meta: UploadSessionMeta,
    cas: object,
  ): Promise<object> {
    try {
      return await this.kv().replace(C, key, meta, {
        cas,
        expiry: this.expiry(),
      });
    } catch (err) {
      if (err instanceof CasConflictError || err instanceof NotFoundError) {
        throw new UploadStorageError(
          409,
          'OFFSET_MISMATCH',
          'The upload changed while this chunk was stored; re-read the offset',
        );
      }
      throw err;
    }
  }

  async openPayload(sessionId: string): Promise<AsyncIterable<Uint8Array>> {
    const meta = await this.getSession(sessionId);
    if (!meta) {
      throw new UploadStorageError(
        404,
        'SESSION_NOT_FOUND',
        'Upload payload is missing or expired',
      );
    }
    const kv = this.kv();
    return (async function* () {
      for (let n = 0; n < meta.chunkCount; n++) {
        const buf = await kv.getBinary(C, chunkKey(sessionId, n));
        if (!buf) {
          throw new UploadStorageError(
            410,
            'UPLOAD_INCOMPLETE',
            `Upload chunk ${n} of ${meta.chunkCount} is missing or expired; upload the file again`,
          );
        }
        yield buf;
      }
    })();
  }

  async remove(sessionId: string): Promise<void> {
    const meta = await this.getSession(sessionId);
    if (!meta) return;
    // Meta last, so a partial removal can be repeated.
    const upper = meta.chunkCount + (meta.pending ? 1 : 0);
    for (let n = 0; n < upper; n++) {
      await this.kv().remove(C, chunkKey(sessionId, n));
    }
    await this.kv().remove(C, metaKey(sessionId));
  }

  async appendJobErrors(
    jobId: string,
    header: string,
    body: string,
  ): Promise<void> {
    assertSafeId(jobId, 'job');
    const bytes = Buffer.from(body, 'utf8');
    const step = Math.max(1, this.o.chunkMaxBytes);
    for (let at = 0; at < bytes.length; at += step) {
      // The counter hands out one number per part, in order, across replicas.
      const n = await this.kv().increment(C, errSeqKey(jobId), { initial: 0 });
      let part = bytes.subarray(at, at + step);
      if (n === 0) part = Buffer.concat([Buffer.from(header, 'utf8'), part]);
      await this.kv().upsertBinary(C, errChunkKey(jobId, n), part, {
        expiry: new Date(this.now() + SEVEN_DAYS_MS),
      });
    }
  }

  async readJobErrors(jobId: string): Promise<string | null> {
    assertSafeId(jobId, 'job');
    const seq = await this.kv().getBinary(C, errSeqKey(jobId));
    if (!seq) return null;
    const last = Number(seq.toString('utf8'));
    if (!Number.isInteger(last) || last < 0) return null;
    const parts: Buffer[] = [];
    for (let n = 0; n <= last; n++) {
      const part = await this.kv().getBinary(C, errChunkKey(jobId, n));
      if (part) parts.push(part);
    }
    return parts.length > 0 ? Buffer.concat(parts).toString('utf8') : null;
  }

  async sweepAbandoned(_o: {
    nowMs: number;
    abandonedTtlMs: number;
    activeSessionIds?: ReadonlySet<string>;
  }): Promise<SweepResult> {
    // Expiry removes abandoned sessions and old error files; nothing to scan.
    return { removedSessions: 0, removedJobs: 0 };
  }
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
