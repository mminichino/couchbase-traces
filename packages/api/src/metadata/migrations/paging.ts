import {
  FIND_LIMIT_MAX,
  type FindSpec,
  type Found,
  KEY_FIELD,
  type MetaCollection,
  type MetaFind,
} from '@/metadata/types';

/**
 * Pages a collection in key order, one `FIND_LIMIT_MAX` read at a time. A bare
 * `find.find` is silently capped at 1,000 rows, so any migration that must see
 * every document goes through this instead.
 *
 * Key order is stable under in-place upserts. Callers must not change a field
 * that `spec` filters on while paging, or rows can shift between pages.
 */
export async function* pageCollection<T>(
  find: MetaFind,
  collection: MetaCollection,
  spec: Omit<FindSpec, 'orderBy' | 'offset' | 'limit'> = {},
): AsyncGenerator<Found<T>[]> {
  for (let offset = 0; ; offset += FIND_LIMIT_MAX) {
    const rows = await find.find<T>(collection, {
      ...spec,
      orderBy: [{ field: KEY_FIELD, dir: 'asc' }],
      limit: FIND_LIMIT_MAX,
      offset,
    });
    if (rows.length > 0) yield rows;
    if (rows.length < FIND_LIMIT_MAX) return;
  }
}

/** Every matching row, read in pages. */
export async function findAllPaged<T>(
  find: MetaFind,
  collection: MetaCollection,
  spec: Omit<FindSpec, 'orderBy' | 'offset' | 'limit'> = {},
): Promise<Found<T>[]> {
  const out: Found<T>[] = [];
  for await (const page of pageCollection<T>(find, collection, spec)) {
    out.push(...page);
  }
  return out;
}
