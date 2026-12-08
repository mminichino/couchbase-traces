import { type ColumnMeta, ColumnMetaSchema } from '@/couchbase/columnType';
import type { SerializerMetadata } from '@/couchbase/serializer';

export function couchbaseMetadataRef(metadata: unknown): SerializerMetadata {
  if (
    metadata != null &&
    typeof metadata === 'object' &&
    'getColumns' in metadata &&
    typeof metadata.getColumns === 'function'
  ) {
    const read = metadata.getColumns.bind(metadata);
    return {
      async getColumns(args) {
        const columns: unknown = await read(args);
        if (!Array.isArray(columns)) return [];
        const out: ColumnMeta[] = [];
        for (const column of columns) {
          const parsed = ColumnMetaSchema.safeParse(column);
          if (parsed.success) out.push(parsed.data);
        }
        return out;
      },
    };
  }
  return {
    async getColumns() {
      return [];
    },
  };
}
