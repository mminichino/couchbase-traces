import zlib from 'node:zlib';

import {
  DataApiError,
  parseBulkNdjsonBuffer,
  parseBulkNdjsonStream,
  type ParsedBulkOperation,
} from '@couchbase-traces/common-utils/dist/dataApi';
import type { Request } from 'express';

export async function readBulkOperations(
  req: Request,
  parseOpts: {
    defaultIndex?: string;
    maxRequestBytes: number;
    maxDocBytes: number;
  },
): Promise<ParsedBulkOperation[]> {
  const encoding = String(req.headers['content-encoding'] ?? '')
    .trim()
    .toLowerCase();

  if (typeof req.body === 'string' || Buffer.isBuffer(req.body)) {
    let rawBuf = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(req.body, 'utf8');
    if (encoding === 'gzip' || encoding === 'x-gzip') {
      try {
        rawBuf = zlib.gunzipSync(rawBuf, {
          maxOutputLength: parseOpts.maxRequestBytes + 1,
        });
      } catch (err) {
        throw mapDecompressionError(err, parseOpts.maxRequestBytes);
      }
    } else if (encoding === 'deflate') {
      try {
        rawBuf = zlib.inflateSync(rawBuf, {
          maxOutputLength: parseOpts.maxRequestBytes + 1,
        });
      } catch (err) {
        throw mapDecompressionError(err, parseOpts.maxRequestBytes);
      }
    }
    return parseBulkNdjsonBuffer(rawBuf, parseOpts);
  }

  if (!encoding || encoding === 'identity') {
    return parseBulkNdjsonStream(req, parseOpts);
  }
  if (encoding === 'gzip' || encoding === 'x-gzip' || encoding === 'deflate') {
    const decompressor =
      encoding === 'deflate' ? zlib.createInflate() : zlib.createGunzip();
    req.pipe(decompressor);
    try {
      return await parseBulkNdjsonStream(decompressor, parseOpts);
    } catch (err) {
      throw mapDecompressionError(err, parseOpts.maxRequestBytes);
    }
  }
  throw new DataApiError({
    status: 415,
    type: 'illegal_argument_exception',
    reason: `Unsupported Content-Encoding [${encoding}]`,
  });
}

function mapDecompressionError(err: unknown, maxBytes: number): DataApiError {
  if (err instanceof DataApiError) return err;
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  if (code === 'ERR_BUFFER_TOO_LARGE') {
    return new DataApiError({
      status: 413,
      type: 'payload_too_large_exception',
      reason: `Decompressed bulk request exceeds maximum of ${maxBytes} bytes`,
    });
  }
  return new DataApiError({
    status: 400,
    type: 'illegal_argument_exception',
    reason: `Failed to decompress bulk payload: ${err instanceof Error ? err.message : 'invalid compressed stream'}`,
  });
}
