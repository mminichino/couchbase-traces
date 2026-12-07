import { timestampExpressionError } from '@couchbase-traces/common-utils/dist/couchbase/timestampExpr';

import { findSourcesMatchingKeyspace, type SourceLike } from './sourceAccess';

type Loose = Record<string, unknown>;

const isObj = (v: unknown): v is Loose =>
  v != null && typeof v === 'object' && !Array.isArray(v);

export type PinnedTimestamps<T> =
  | { ok: true; config: T }
  | { ok: false; reason: string };

function sourceOf(
  c: Loose,
  teamSources: readonly SourceLike[],
  fallback: SourceLike | undefined,
): SourceLike | undefined {
  if (c.source) {
    return teamSources.find(s => String(s.id ?? s._id) === String(c.source));
  }
  const from = isObj(c.from) ? c.from : {};
  const bucket = typeof from.databaseName === 'string' ? from.databaseName : '';
  const collection = typeof from.tableName === 'string' ? from.tableName : '';
  if (bucket && collection && c.connection) {
    const scope =
      typeof from.scopeName === 'string' && from.scopeName
        ? from.scopeName
        : 'default';
    const hit = findSourcesMatchingKeyspace(teamSources, String(c.connection), {
      bucket,
      scope,
      collection,
    })[0];
    if (hit) return hit;
  }
  return fallback;
}

/** True when the config's `from` names one of the CTEs defined above it. */
function readsFromCte(c: Loose, cteNames: ReadonlySet<string>): boolean {
  if (!isObj(c.from)) return false;
  const table = c.from.tableName;
  return typeof table === 'string' && cteNames.has(table);
}

/**
 * The timestamp expression is spliced into the statement, so a chart config
 * never supplies its own: `timestampValueExpression` is replaced by the stored
 * source's value (validated structurally) and `bucketTimestampValueExpression`
 * is dropped so the renderer derives it from that value. Applies to the config
 * and to every CTE chart config, each resolved against its own source.
 */
export function pinSourceTimestamps<T>(
  config: T,
  teamSources: readonly SourceLike[],
  fallback?: SourceLike,
  cteNames?: ReadonlySet<string>,
): PinnedTimestamps<T>;
export function pinSourceTimestamps(
  config: unknown,
  teamSources: readonly SourceLike[],
  fallback?: SourceLike,
  inheritedCtes: ReadonlySet<string> = new Set(),
): PinnedTimestamps<unknown> {
  if (!isObj(config)) return { ok: true, config };
  const cteNames = new Set(inheritedCtes);
  if (Array.isArray(config.with)) {
    for (const cte of config.with) {
      if (isObj(cte) && typeof cte.name === 'string') cteNames.add(cte.name);
    }
  }
  const src = sourceOf(config, teamSources, fallback);
  const out: Loose = { ...config };
  delete out.bucketTimestampValueExpression;

  const clientTs = config.timestampValueExpression;
  if (typeof clientTs === 'string' && clientTs.trim()) {
    const stored = src?.timestampValueExpression?.trim();
    if (readsFromCte(config, cteNames)) {
      // A column of the CTE (e.g. its time bucket), not of the source: there
      // is no stored value to pin to, so the expression must simply be one.
      const err = timestampExpressionError(clientTs);
      if (err) return { ok: false, reason: `Timestamp expression: ${err}` };
    } else if (stored) {
      const err = timestampExpressionError(stored);
      if (err) return { ok: false, reason: `Source timestamp: ${err}` };
      out.timestampValueExpression = stored;
    } else {
      delete out.timestampValueExpression;
    }
  }

  if (Array.isArray(config.with)) {
    const withList: unknown[] = [];
    for (const cte of config.with) {
      if (!isObj(cte) || !isObj(cte.chartConfig)) {
        withList.push(cte);
        continue;
      }
      const inner = pinSourceTimestamps(
        cte.chartConfig,
        teamSources,
        src,
        cteNames,
      );
      if (!inner.ok) return inner;
      withList.push({ ...cte, chartConfig: inner.config });
    }
    out.with = withList;
  }
  // `out` is `config` with a few string fields replaced.
  return { ok: true, config: out };
}

/**
 * The expression a metadata or chart call may use for `keyspace`: the matching
 * source's stored value, else (no source maps the keyspace, e.g. the source
 * wizard) the client's value only when it is a structurally valid expression.
 */
export function resolveTimestampExpression(args: {
  clientValue: unknown;
  fallback: string | undefined;
  source?: SourceLike;
}): string | undefined {
  const stored = args.source?.timestampValueExpression?.trim();
  if (stored) {
    return timestampExpressionError(stored) ? args.fallback : stored;
  }
  const client = args.clientValue;
  if (typeof client === 'string' && !timestampExpressionError(client)) {
    return client;
  }
  return args.fallback;
}
