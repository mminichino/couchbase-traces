import { CouchbaseUploadStaging } from '@/fileUpload/staging/couchbase';
import { describeUploadStaging } from '@/fileUpload/testing/stagingContract';
import { MemoryKv } from '@/metadata/testing/memoryKv';

const DAY = 24 * 60 * 60 * 1000;

describeUploadStaging('memory', async () => {
  const kv = new MemoryKv();
  return {
    kv,
    replica: o =>
      new CouchbaseUploadStaging(() => kv, {
        abandonedTtlMs: DAY,
        chunkMaxBytes: o?.chunkMaxBytes ?? 8 * 1024 * 1024,
      }),
  };
});

describe('upload staging expiry', () => {
  it('drops a session and its chunks once the abandoned TTL has passed', async () => {
    let now = 1_000_000;
    const kv = new MemoryKv(() => new Date(now));
    const staging = new CouchbaseUploadStaging(() => kv, {
      abandonedTtlMs: 60_000,
      chunkMaxBytes: 1024,
      now: () => now,
    });
    const id = 'abandoned00000000';
    await staging.createSession({
      sessionId: id,
      teamId: 't',
      userId: 'u',
      fileName: 'a.csv',
      totalBytes: 10,
      bytesReceived: 0,
      gzipped: false,
      createdAtMs: now,
      updatedAtMs: now,
      chunkCount: 0,
    });
    const meta = (await staging.getSession(id))!;
    await staging.appendChunk(meta, Buffer.from('abc'), {
      gzipped: false,
      nowMs: now,
    });
    now += 59_000;
    expect(await staging.getSession(id)).not.toBeNull();
    now += 2_000;
    expect(await staging.getSession(id)).toBeNull();
    expect(await kv.getBinary('upload_chunks', `${id}::0`)).toBeNull();
    expect(
      await staging.sweepAbandoned({ nowMs: now, abandonedTtlMs: 60_000 }),
    ).toEqual({ removedSessions: 0, removedJobs: 0 });
  });
});
