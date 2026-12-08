import {
  FIND_LIMIT_MAX,
  type FindSpec,
  type Found,
  KEY_FIELD,
  type MetaCollection,
  type MetaFind,
} from '@/metadata/types';

type PageSpec = Omit<FindSpec, 'orderBy' | 'offset' | 'limit' | 'keyset'>;

/**
 * Pages a collection in key order, one `FIND_LIMIT_MAX` read at a time, with a
 * keyset cursor on the document key. A bare `find.find` is silently capped at
 * 1,000 rows, so any code that must see every document goes through this.
 *
 * Key order is stable under in-place upserts, and the cost of a page does not
 * grow with its number. Callers must not change a field that `spec` filters on
 * while paging, or rows can shift between pages.
 */
export async function* pageCollection<T>(
  find: MetaFind,
  collection: MetaCollection,
  spec: PageSpec = {},
): AsyncGenerator<Found<T>[]> {
  let after: { value: string; key: string } | undefined;
  for (;;) {
    const rows = await find.find<T>(collection, {
      ...spec,
      orderBy: [{ field: KEY_FIELD, dir: 'asc' }],
      limit: FIND_LIMIT_MAX,
      keyset: { after },
    });
    if (rows.length > 0) yield rows;
    if (rows.length < FIND_LIMIT_MAX) return;
    const last = rows[rows.length - 1]!.key;
    after = { value: last, key: last };
  }
}

/** Every matching row, read in pages. */
export async function findAllPaged<T>(
  find: MetaFind,
  collection: MetaCollection,
  spec: PageSpec = {},
): Promise<Found<T>[]> {
  const out: Found<T>[] = [];
  for await (const page of pageCollection<T>(find, collection, spec)) {
    out.push(...page);
  }
  return out;
}
