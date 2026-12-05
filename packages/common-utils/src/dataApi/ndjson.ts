import { isRecord } from '@/couchbase/cluster';

import { DataApiError } from './errors';
import { parseBulkActionLine } from './ndjsonMeta';

export type BulkActionKind = 'index' | 'create' | 'update' | 'delete';

export type BulkActionMeta = {
  _index?: string;
  _id?: string;
  if_seq_no?: number;
  if_primary_term?: number;
  version?: number;
  retry_on_conflict?: number;
  routing?: string;
  require_alias?: boolean;
};

export type ParsedBulkOperation =
  | {
      action: 'index' | 'create';
      meta: BulkActionMeta;
      doc?: Record<string, unknown>;
      docBytes: number;
      error?: { status: number; type: string; reason: string };
    }
  | {
      action: 'update';
      meta: BulkActionMeta;
      payload?: Record<string, unknown>;
      docBytes: number;
      error?: { status: number; type: string; reason: string };
    }
  | {
      action: 'delete';
      meta: BulkActionMeta;
      error?: { status: number; type: string; reason: string };
    };

export type ParseBulkOptions = {
  defaultIndex?: string;
  maxRequestBytes?: number;
  maxDocBytes?: number;
};

const DEFAULT_MAX_REQUEST_BYTES = 100 * 1024 * 1024;
const DEFAULT_MAX_DOC_BYTES = 20 * 1024 * 1024;

function stripCr(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

/**
 * Streaming NDJSON parser for `_bulk` payloads. Enforces total request byte
 * caps and per-document byte caps incrementally without materializing an
 * oversized request into an array of strings first.
 */
export async function parseBulkNdjsonStream(
  chunks: AsyncIterable<Buffer | string> | Iterable<Buffer | string>,
  options: ParseBulkOptions = {},
): Promise<ParsedBulkOperation[]> {
  const maxRequestBytes = options.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES;
  const maxDocBytes = options.maxDocBytes ?? DEFAULT_MAX_DOC_BYTES;

  const ops: ParsedBulkOperation[] = [];
  let totalBytes = 0;
  let pendingBuf: Buffer = Buffer.alloc(0);
  let awaitingPayloadFor: {
    action: 'index' | 'create' | 'update';
    meta: BulkActionMeta;
  } | null = null;
  let sawAnyBytes = false;
  let endedWithNewline = false;

  const processLine = (lineBuf: Buffer) => {
    const lineStr = stripCr(lineBuf.toString('utf8'));
    if (awaitingPayloadFor === null) {
      if (lineStr.trim() === '') return;
      const parsedAction = parseBulkActionLine(lineStr, options.defaultIndex);
      if (parsedAction.action === 'delete') {
        ops.push({ action: 'delete', meta: parsedAction.meta });
      } else {
        awaitingPayloadFor = {
          action: parsedAction.action,
          meta: parsedAction.meta,
        };
      }
      return;
    }

    const current = awaitingPayloadFor;
    awaitingPayloadFor = null;
    const docBytes = lineBuf.byteLength;
    if (docBytes > maxDocBytes) {
      ops.push({
        action: current.action,
        meta: current.meta,
        docBytes,
        error: {
          status: 413,
          type: 'payload_too_large_exception',
          reason: `Document payload size [${docBytes}] exceeds maximum [${maxDocBytes}] bytes`,
        },
      });
      return;
    }

    let payloadObj: unknown;
    try {
      payloadObj = JSON.parse(lineStr);
    } catch (err) {
      ops.push({
        action: current.action,
        meta: current.meta,
        docBytes,
        error: {
          status: 400,
          type: 'mapper_parsing_exception',
          reason: `failed to parse payload JSON: ${err instanceof Error ? err.message : 'invalid JSON'}`,
        },
      });
      return;
    }

    if (!isRecord(payloadObj)) {
      ops.push({
        action: current.action,
        meta: current.meta,
        docBytes,
        error: {
          status: 400,
          type: 'mapper_parsing_exception',
          reason: 'Document payload must be a JSON object',
        },
      });
      return;
    }

    if (current.action === 'update') {
      ops.push({
        action: 'update',
        meta: current.meta,
        payload: payloadObj,
        docBytes,
      });
    } else {
      ops.push({
        action: current.action,
        meta: current.meta,
        doc: payloadObj,
        docBytes,
      });
    }
  };

  for await (const rawChunk of chunks) {
    const buf =
      typeof rawChunk === 'string' ? Buffer.from(rawChunk, 'utf8') : rawChunk;
    if (buf.length === 0) continue;
    sawAnyBytes = true;
    totalBytes += buf.byteLength;
    if (totalBytes > maxRequestBytes) {
      throw new DataApiError({
        status: 413,
        type: 'payload_too_large_exception',
        reason: `Bulk request size exceeds maximum of ${maxRequestBytes} bytes`,
      });
    }
    endedWithNewline = buf[buf.length - 1] === 0x0a;
    pendingBuf =
      pendingBuf.length === 0 ? buf : Buffer.concat([pendingBuf, buf]);

    let nlIdx = pendingBuf.indexOf(0x0a);
    while (nlIdx !== -1) {
      const lineBuf = pendingBuf.subarray(0, nlIdx);
      pendingBuf = pendingBuf.subarray(nlIdx + 1);
      processLine(lineBuf);
      nlIdx = pendingBuf.indexOf(0x0a);
    }
  }

  if (!sawAnyBytes) {
    throw new DataApiError({
      status: 400,
      type: 'action_request_validation_exception',
      reason: 'Validation Failed: 1: no requests added;',
    });
  }

  if (pendingBuf.length > 0) {
    const trailing = stripCr(pendingBuf.toString('utf8'));
    if (trailing.trim() !== '' && !endedWithNewline) {
      throw new DataApiError({
        status: 400,
        type: 'illegal_argument_exception',
        reason: 'The bulk request must be terminated by a newline [\\n]',
      });
    }
    if (trailing.trim() !== '') {
      processLine(pendingBuf);
    }
  }

  const dangling = awaitingPayloadFor as {
    action: 'index' | 'create' | 'update';
    meta: BulkActionMeta;
  } | null;
  if (dangling !== null) {
    throw new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason: `Malformed action/metadata line for [${dangling.action}], expected a subsequent source/payload line before end of stream`,
    });
  }

  if (ops.length === 0) {
    throw new DataApiError({
      status: 400,
      type: 'action_request_validation_exception',
      reason: 'Validation Failed: 1: no requests added;',
    });
  }

  return ops;
}

export async function parseBulkNdjsonBuffer(
  input: Buffer | string,
  options: ParseBulkOptions = {},
): Promise<ParsedBulkOperation[]> {
  return parseBulkNdjsonStream([input], options);
}
