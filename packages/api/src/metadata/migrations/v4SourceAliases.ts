import {
  slugifySourceAlias,
  SOURCE_ALIAS_REGEX,
} from '@couchbase-traces/common-utils/dist/types';

import { findAllPaged } from '@/metadata/migrations/paging';
import { iso } from '@/metadata/schemas/common';
import { SourceDocSchema } from '@/metadata/schemas/source';
import type { MetadataStore } from '@/metadata/types';
import { claimUnique } from '@/metadata/unique';

/**
 * Schema v3 -> v4 migration (Phase A5: Source aliases & Data API target resolution).
 *
 * Idempotently backfills a deterministic URL-safe `alias` per source within each
 * team and claims `uniq::source_alias::<hash([team, alias])>` in `unique_keys`.
 */
export async function migrateV3ToV4SourceAliases(
  store: MetadataStore,
  now: () => Date = () => new Date(),
): Promise<{ sourcesBackfilled: number }> {
  const { kv, find } = store;
  const at = iso(now());

  const rows = await findAllPaged<unknown>(find, 'sources', {
    present: ['team'],
  });

  // Sort deterministically by (team, createdAt, _id) so deduplication suffixes
  // are 100% reproducible across retries.
  const parsedRows = rows
    .flatMap(row => {
      const parsed = SourceDocSchema.safeParse(row.value);
      if (!parsed.success) return [];
      return [{ id: row.key, doc: parsed.data }];
    })
    .sort((a, b) => {
      if (a.doc.team !== b.doc.team) {
        return a.doc.team < b.doc.team ? -1 : 1;
      }
      if (a.doc.createdAt !== b.doc.createdAt) {
        return a.doc.createdAt < b.doc.createdAt ? -1 : 1;
      }
      return a.id < b.id ? -1 : 1;
    });

  const usedByTeam = new Map<string, Set<string>>();
  // First pass: reserve any already-valid explicit aliases
  for (const { id, doc } of parsedRows) {
    const existingAlias =
      typeof doc.alias === 'string' && SOURCE_ALIAS_REGEX.test(doc.alias)
        ? doc.alias
        : null;
    if (!existingAlias) continue;
    let teamSet = usedByTeam.get(doc.team);
    if (!teamSet) {
      teamSet = new Set();
      usedByTeam.set(doc.team, teamSet);
    }
    teamSet.add(existingAlias);
    await claimUnique(kv, 'source_alias', [doc.team, existingAlias], id, {
      now,
      ownerExists: async owner => (await kv.get('sources', owner)) !== null,
    });
  }

  let sourcesBackfilled = 0;
  for (const { id, doc } of parsedRows) {
    if (typeof doc.alias === 'string' && SOURCE_ALIAS_REGEX.test(doc.alias)) {
      continue;
    }
    let teamSet = usedByTeam.get(doc.team);
    if (!teamSet) {
      teamSet = new Set();
      usedByTeam.set(doc.team, teamSet);
    }

    const base = slugifySourceAlias(
      typeof doc.name === 'string' ? doc.name : id,
    );
    let candidate = base;
    let n = 2;
    while (teamSet.has(candidate)) {
      const suffix = `-${n++}`;
      candidate = `${base.slice(0, 128 - suffix.length)}${suffix}`;
    }
    teamSet.add(candidate);

    await claimUnique(kv, 'source_alias', [doc.team, candidate], id, {
      now,
      ownerExists: async owner => (await kv.get('sources', owner)) !== null,
    });

    await kv.upsert('sources', id, {
      ...doc,
      alias: candidate,
      updatedAt: at,
    });
    sourcesBackfilled += 1;
  }

  return { sourcesBackfilled };
}
