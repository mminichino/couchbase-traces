export type ParsedRecordItem = {
  line: number;
  record: Record<string, unknown>;
};

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

export function stripLeadingBomOnce(
  chunk: string,
  alreadySeen: boolean,
): { text: string; seen: boolean } {
  return {
    text: !alreadySeen && chunk.startsWith('\uFEFF') ? chunk.slice(1) : chunk,
    // An empty first chunk must not consume the one chance to strip a BOM.
    seen: alreadySeen || chunk.length > 0,
  };
}
