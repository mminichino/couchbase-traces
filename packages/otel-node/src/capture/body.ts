import { redactForm, redactJson } from './redact';

export const MAX_BYTES = 8192;

export type BodyDirection = 'request' | 'response';

export type BodyMeta = {
  contentType: string | undefined;
  contentEncoding: string | undefined;
  /** The declared content-length header, if any. */
  contentLength: string | undefined;
  /** True when the body stream ended normally. */
  complete: boolean;
};

const BODYLESS_STATUS = new Set([204, 304]);

/** HEAD replies, 1xx, 204 and 304 never carry a body. */
export function responseHasNoBody(
  method: string | undefined,
  status: number | undefined,
): boolean {
  if (method?.toUpperCase() === 'HEAD') return true;
  if (status === undefined) return false;
  return (status >= 100 && status < 200) || BODYLESS_STATUS.has(status);
}

const TEXT_TYPE =
  /^(text\/[^;]*|[^;/]+\/json|[^;/]+\/[^;/]*\+json|[^;/]+\/xml|[^;/]+\/[^;/]*\+xml|[^;/]+\/yaml|[^;/]+\/[^;/]*\+yaml|application\/x-www-form-urlencoded)$/;

function mediaType(contentType: string): string {
  return contentType.split(';')[0].trim().toLowerCase();
}

function charsetIsUtf8(contentType: string): boolean {
  const match = /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(contentType);
  if (!match) return true;
  const charset = match[1].toLowerCase();
  return charset === 'utf-8' || charset === 'utf8';
}

function isReadableText(meta: BodyMeta): boolean {
  const encoding = meta.contentEncoding?.trim().toLowerCase();
  if (encoding && encoding !== 'identity') return false;
  if (!meta.contentType) return false;
  return (
    TEXT_TYPE.test(mediaType(meta.contentType)) &&
    charsetIsUtf8(meta.contentType)
  );
}

const SLICEABLE = new Set(['utf8', 'utf-8', 'latin1', 'binary', 'ascii']);

/** Drops a trailing partial UTF-8 sequence so a cut never splits a character. */
function trimToCharacter(bytes: Buffer): Buffer {
  let lead = bytes.length - 1;
  let continuation = 0;
  while (lead >= 0 && continuation < 3 && (bytes[lead] & 0xc0) === 0x80) {
    lead--;
    continuation++;
  }
  if (lead < 0) return bytes;
  const byte = bytes[lead];
  const needed = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
  return bytes.length - lead < needed ? bytes.subarray(0, lead) : bytes;
}

/** Keeps the first MAX_BYTES of a body and counts all of it. */
export class BodyCapture {
  seen = 0;
  #kept: Buffer[] = [];
  #keptBytes = 0;

  add(chunk: unknown, encoding?: unknown): void {
    let bytes: Uint8Array;
    if (typeof chunk === 'string') {
      const enc = Buffer.isEncoding(encoding as string)
        ? (encoding as BufferEncoding)
        : 'utf8';
      this.seen += Buffer.byteLength(chunk, enc);
      const room = MAX_BYTES - this.#keptBytes;
      if (room <= 0) return;
      // Converting a prefix is enough for encodings where one char is at most
      // four bytes; others (hex, base64, utf16) convert whole.
      const text = SLICEABLE.has(enc) ? chunk.slice(0, room) : chunk;
      bytes = Buffer.from(text, enc);
    } else if (chunk instanceof Uint8Array) {
      this.seen += chunk.byteLength;
      bytes = chunk;
    } else {
      return;
    }
    const room = MAX_BYTES - this.#keptBytes;
    if (room <= 0 || bytes.byteLength === 0) return;
    // Copy: the producer may reuse its buffer after the write returns.
    const piece = Buffer.from(bytes.subarray(0, room));
    this.#kept.push(piece);
    this.#keptBytes += piece.byteLength;
  }

  attributes(
    direction: BodyDirection,
    meta: BodyMeta,
  ): Record<string, string | number> {
    const prefix = `http.${direction}.body`;
    if (this.seen === 0) return {};
    const declared =
      meta.contentLength !== undefined && /^\d+$/.test(meta.contentLength)
        ? Number(meta.contentLength)
        : undefined;
    const out: Record<string, string | number> = {
      [`${prefix}.size`]:
        meta.complete && declared !== undefined ? declared : this.seen,
    };
    if (!isReadableText(meta)) return out;

    let bytes: Buffer = Buffer.concat(this.#kept);
    if (this.seen > bytes.length) bytes = trimToCharacter(bytes);
    let text = new TextDecoder('utf-8').decode(bytes);
    const type = mediaType(meta.contentType ?? '');
    if (type === 'application/x-www-form-urlencoded') {
      text = redactForm(text);
    } else if (type.includes('json')) {
      text = redactJson(text);
    }
    out[`${prefix}.content`] = text;
    return out;
  }
}
