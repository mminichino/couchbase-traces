import {
  arrayOf,
  BOOLEAN_TYPE,
  type ColumnType,
  DATETIME_TYPE,
  FLOAT_TYPE,
  INTEGER_TYPE,
  isMapColumn,
  MAP_TYPE,
  OBJECT_TYPE,
  STRING_TYPE,
} from '@/couchbase/columnType';
import { isIsoDateTime } from '@/couchbase/inferMeta';

export type InferredField = {
  path: string[];
  types: string[];
  samples: unknown[];
  percent: number;
};

type InferNode = {
  type?: string | string[];
  types?: string[];
  samples?: unknown[];
  '%docs'?: number;
  properties?: Record<string, InferNode>;
  items?: InferNode;
};

function samePrefix(
  path: readonly string[],
  prefix: readonly string[],
): boolean {
  return path.slice(0, prefix.length).join('\u0000') === prefix.join('\u0000');
}

/** Flattens an INFER result into one row per field path. */
export function parseInfer(result: unknown): InferredField[] {
  const roots = unwrap(result);
  const out: InferredField[] = [];
  for (const root of roots) walk(root, [], out);
  return mergePaths(out);
}

export function inferredToColumnType(
  field: InferredField,
  childFields: InferredField[],
): ColumnType {
  const concrete = field.types.filter(t => t !== 'missing' && t !== 'null');
  if (concrete.length === 0) return { type: 'null' };
  if (concrete.length > 1) return STRING_TYPE;
  return columnType(concrete[0], field, childFields);
}

function holdsObjects(t: ColumnType): boolean {
  return t.type === 'object' || (t.items != null && holdsObjects(t.items));
}

function columnType(
  type: string,
  field: InferredField,
  childFields: InferredField[],
): ColumnType {
  if (type === 'string') {
    const samples = field.samples.filter(
      (s): s is string => typeof s === 'string',
    );
    return samples.length > 0 && samples.every(isIsoDateTime)
      ? DATETIME_TYPE
      : STRING_TYPE;
  }
  if (type === 'number') {
    const nums = field.samples.filter(
      (s): s is number => typeof s === 'number',
    );
    return nums.length > 0 && nums.every(n => Number.isInteger(n))
      ? INTEGER_TYPE
      : FLOAT_TYPE;
  }
  if (type === 'boolean') return BOOLEAN_TYPE;
  if (type === 'object') {
    const children = childFields.filter(
      c =>
        c.path.length === field.path.length + 1 &&
        samePrefix(c.path, field.path),
    );
    const allStrings =
      children.length > 0 &&
      children.every(c => c.types.every(t => t === 'string' || t === 'null'));
    return allStrings ? MAP_TYPE : OBJECT_TYPE;
  }
  if (type === 'array') {
    const item = childFields.find(
      c =>
        c.path.length === field.path.length + 1 &&
        c.path.at(-1) === '[]' &&
        samePrefix(c.path, field.path),
    );
    if (!item) return arrayOf(OBJECT_TYPE);
    const inner = inferredToColumnType(
      item,
      childFields.filter(c => c.path[field.path.length] === '[]'),
    );
    if (holdsObjects(inner) || isMapColumn(inner)) {
      return arrayOf(OBJECT_TYPE);
    }
    return arrayOf(inner);
  }
  return STRING_TYPE;
}

function unwrap(result: unknown): InferNode[] {
  // INFER's one result row is itself an array of flavor schemas.
  if (Array.isArray(result)) {
    return result
      .flatMap(r => (Array.isArray(r) ? unwrap(r) : [r]))
      .filter(isNode);
  }
  if (isNode(result) && result.properties) return [result];
  if (isRecord(result) && Array.isArray(result.data)) {
    return unwrap(result.data);
  }
  if (isRecord(result) && isNode(result.results)) return unwrap(result.results);
  return [];
}

function walk(node: InferNode, path: string[], out: InferredField[]): void {
  if (node.properties) {
    for (const [name, child] of Object.entries(node.properties)) {
      // INFER's synthetic document-metadata entry, not a field.
      if (path.length === 0 && name === '~meta') continue;
      walk(child, [...path, name], out);
    }
    if (path.length > 0) out.push(toField(node, path));
    return;
  }
  if (node.items) {
    out.push(toField(node, path));
    walk(node.items, [...path, '[]'], out);
    return;
  }
  if (path.length > 0) out.push(toField(node, path));
}

function toField(node: InferNode, path: string[]): InferredField {
  const fromType = Array.isArray(node.type)
    ? node.type
    : node.type
      ? [node.type]
      : [];
  const types = [...new Set([...(node.types ?? []), ...fromType])];
  return {
    path,
    types: types.length > 0 ? types : ['string'],
    samples: node.samples ?? [],
    percent: typeof node['%docs'] === 'number' ? node['%docs'] : 100,
  };
}

function mergePaths(fields: InferredField[]): InferredField[] {
  const byPath = new Map<string, InferredField>();
  for (const field of fields) {
    const key = field.path.join('\0');
    const prev = byPath.get(key);
    if (!prev) {
      byPath.set(key, field);
      continue;
    }
    prev.types = [...new Set([...prev.types, ...field.types])];
    prev.samples = [...prev.samples, ...field.samples].slice(0, 8);
    prev.percent = Math.max(prev.percent, field.percent);
  }
  return [...byPath.values()];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v != null && typeof v === 'object' && !Array.isArray(v);
}

function isNode(v: unknown): v is InferNode {
  return isRecord(v);
}
