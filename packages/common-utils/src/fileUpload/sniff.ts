import type { UploadFormat } from './types';

export class SpoofedOrBinaryFileError extends Error {
  readonly code: 'UNSUPPORTED_CONTENT';

  constructor(message: string) {
    super(message);
    this.code = 'UNSUPPORTED_CONTENT';
    this.name = 'SpoofedOrBinaryFileError';
  }
}

type MagicSignature = {
  bytes: readonly number[];
  label: string;
};

const FORBIDDEN_MAGIC: readonly MagicSignature[] = [
  { bytes: [0x25, 0x50, 0x44, 0x46, 0x2d], label: 'PDF document' },
  { bytes: [0x89, 0x50, 0x4e, 0x47], label: 'PNG image' },
  { bytes: [0xff, 0xd8, 0xff], label: 'JPEG image' },
  { bytes: [0x47, 0x49, 0x46, 0x38], label: 'GIF image' },
  { bytes: [0x50, 0x4b, 0x03, 0x04], label: 'ZIP/Office archive' },
  { bytes: [0x7f, 0x45, 0x4c, 0x46], label: 'ELF executable' },
  { bytes: [0x4d, 0x5a], label: 'PE/MZ executable' },
  { bytes: [0xca, 0xfe, 0xba, 0xbe], label: 'Mach-O/Java binary' },
  { bytes: [0xcf, 0xfa, 0xed, 0xfe], label: 'Mach-O 64-bit binary' },
  { bytes: [0x00, 0x61, 0x73, 0x6d], label: 'WebAssembly binary' },
  {
    bytes: [0x53, 0x51, 0x4c, 0x69, 0x74, 0x65],
    label: 'SQLite database',
  },
  { bytes: [0x50, 0x41, 0x52, 0x31], label: 'Parquet binary' },
];

export function isGzipBuffer(buf: Uint8Array): boolean {
  return buf.length >= 2 && buf.at(0) === 0x1f && buf.at(1) === 0x8b;
}

export function assertNotBinaryContent(buf: Uint8Array): {
  hasUtf8Bom: boolean;
} {
  if (buf.length === 0) {
    throw new SpoofedOrBinaryFileError('Uploaded file is empty');
  }
  const b0 = buf.at(0);
  const b1 = buf.at(1);
  if (
    buf.length >= 2 &&
    ((b0 === 0xff && b1 === 0xfe) || (b0 === 0xfe && b1 === 0xff))
  ) {
    throw new SpoofedOrBinaryFileError(
      'UTF-16 encoded files are not supported; convert to UTF-8 first',
    );
  }

  for (const sig of FORBIDDEN_MAGIC) {
    if (
      buf.length >= sig.bytes.length &&
      sig.bytes.every((b, idx) => buf.at(idx) === b)
    ) {
      throw new SpoofedOrBinaryFileError(
        `Unsupported binary file content detected (${sig.label})`,
      );
    }
  }

  const hasUtf8Bom =
    buf.length >= 3 && b0 === 0xef && b1 === 0xbb && buf.at(2) === 0xbf;
  const start = hasUtf8Bom ? 3 : 0;
  const checkLen = Math.min(buf.length, 8192);
  let controlCount = 0;

  for (let i = start; i < checkLen; i++) {
    const byte = buf.at(i) ?? 0;
    if (byte === 0x00) {
      throw new SpoofedOrBinaryFileError(
        'Binary file content detected (contains NUL bytes)',
      );
    }
    if (byte < 0x08 || (byte > 0x0d && byte < 0x20 && byte !== 0x1b)) {
      controlCount++;
    }
  }
  const inspected = checkLen - start;
  if (inspected > 32 && controlCount / inspected > 0.1) {
    throw new SpoofedOrBinaryFileError(
      'Binary or non-text file content detected',
    );
  }
  return { hasUtf8Bom };
}

function stripExt(fileName: string): string {
  const lower = fileName.trim().toLowerCase();
  return lower.endsWith('.gz') ? lower.slice(0, -3) : lower;
}

function looksLikeNdjson(nonEmptyLines: string[]): boolean {
  if (nonEmptyLines.length === 0) return false;
  const sample = nonEmptyLines.slice(0, 10);
  let validObjects = 0;
  for (const line of sample) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return false;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        validObjects++;
      } else {
        return false;
      }
    } catch {
      return false;
    }
  }
  return validObjects > 0;
}

function countUnquotedDelimiter(line: string, delim: string): number {
  let inQuotes = false;
  let count = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line.charAt(i);
    if (ch === '"') {
      if (inQuotes && line.charAt(i + 1) === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && ch === delim) {
      count++;
    }
  }
  return count;
}

function looksLikeDelimited(nonEmptyLines: string[]): boolean {
  if (nonEmptyLines.length < 2) return false;
  const sample = nonEmptyLines.slice(0, 15);
  for (const delim of [',', '\t', ';', '|']) {
    const counts = sample.map(l => countUnquotedDelimiter(l, delim));
    const first = counts.at(0) ?? 0;
    if (first >= 1 && counts.every(c => c === first)) {
      return true;
    }
  }
  return false;
}

export function detectUploadFormat(
  sampleText: string,
  fileName: string,
): UploadFormat {
  const baseName = stripExt(fileName);
  const trimmed = sampleText.trimStart();

  if (trimmed.startsWith('[')) {
    return 'json_array';
  }

  const lines = sampleText
    .split(/\r\n|\n|\r/)
    .map(l => l.trim())
    .filter(Boolean);

  if (looksLikeNdjson(lines)) {
    if (baseName.endsWith('.log') || baseName.endsWith('.txt')) {
      return 'log';
    }
    return 'ndjson';
  }

  if (baseName.endsWith('.ndjson') || baseName.endsWith('.jsonl')) {
    return 'ndjson';
  }
  if (baseName.endsWith('.json')) {
    return trimmed.startsWith('{') ? 'ndjson' : 'json_array';
  }
  if (baseName.endsWith('.log')) {
    return 'log';
  }
  if (baseName.endsWith('.csv') || baseName.endsWith('.tsv')) {
    return 'csv';
  }
  if (looksLikeDelimited(lines)) {
    return 'csv';
  }
  return 'log';
}
