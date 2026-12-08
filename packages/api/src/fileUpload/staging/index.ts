import { getUploadConfig, type UploadConfig } from '@/fileUpload/config';
import { getMetadataStore } from '@/metadata';

import { CouchbaseUploadStaging } from './couchbase';
import { LocalUploadStaging } from './local';
import type { UploadStaging } from './types';

export { type UploadStaging, UploadStorageError } from './types';

/** Chosen by `CBT_UPLOAD_STAGING`; a stateless view, safe to build per call. */
export function getUploadStaging(
  cfg: UploadConfig = getUploadConfig(),
): UploadStaging {
  if (cfg.staging === 'local') return new LocalUploadStaging(cfg.tempDir);
  return new CouchbaseUploadStaging(() => getMetadataStore().kv, {
    abandonedTtlMs: cfg.abandonedTtlMs,
    chunkMaxBytes: cfg.chunkMaxBytes,
  });
}

/** Local staging's payload file, for tests that write a payload directly. */
export function localPayloadPath(
  sessionId: string,
  cfg: UploadConfig = getUploadConfig(),
): string {
  return new LocalUploadStaging(cfg.tempDir).payloadPath(sessionId);
}
