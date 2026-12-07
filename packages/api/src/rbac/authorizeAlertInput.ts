import { CouchbaseQueryError } from '@couchbase-traces/common-utils/dist/couchbase/errors';
import { checkSqlFragment } from '@couchbase-traces/common-utils/dist/couchbase/sqlFragment';
import { skipComment } from '@couchbase-traces/common-utils/dist/couchbase/statement';
import { isRawSqlSavedChartConfig } from '@couchbase-traces/common-utils/dist/guards';
import {
  type EffectivePrivileges,
  hasFeature,
} from '@couchbase-traces/common-utils/dist/rbac';
import {
  type ChartConfigWithOptDateRange,
  DisplayType,
  type MetricTable,
  type SavedChartConfig,
} from '@couchbase-traces/common-utils/dist/types';

import { getMetadataStore } from '@/metadata';
import { AlertSource } from '@/metadata/schemas/alert';
import { Api403Error } from '@/utils/errors';

import { chartConfigNeedsRawExplain } from './authorizeChartConfig';
import { CLUSTER_MONITOR_SYSTEM_KEYSPACES } from './authorizeQuery';
import { getQueryAuthContext, type QueryAuthContext } from './queryAuthContext';
import {
  denyQueryAccess,
  findSourcesMatchingKeyspace,
  getSourceKeyspaces,
  hasSourcePrivilege,
  isMetaBucketName,
  type SourceLike,
} from './sourceAccess';
import { pinSourceTimestamps } from './sourceTimestamps';
import {
  describeInvalidFragment,
  findInvalidFragment,
} from './sqlFragmentPolicy';

function makeSyntheticSource(sourceId: string): SourceLike {
  return {
    id: sourceId,
    name: sourceId,
    kind: 'log',
    connection: '',
    from: { databaseName: '__unmapped__', tableName: '__unmapped__' },
  };
}

function stripSqlStringsAndComments(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const afterComment = skipComment(sql, i);
    if (afterComment !== i) {
      out += ' ';
      i = afterComment;
      continue;
    }
    const ch = sql.charAt(i);
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += ' ';
      i++;
      while (i < sql.length) {
        if (sql.charAt(i) === '\\') {
          i += 2;
          continue;
        }
        if (sql.charAt(i) === quote) {
          if (sql.charAt(i + 1) === quote) {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

async function verifyStaticSqlKeyspaces(args: {
  sql: string;
  connectionId?: string;
  eff: EffectivePrivileges;
  authCtx: QueryAuthContext;
  teamSources: readonly SourceLike[];
}): Promise<void> {
  const { sql, connectionId, eff, authCtx, teamSources } = args;
  const cleaned = stripSqlStringsAndComments(sql);

  const sysRe = /(?:#?system|`#?system`)\s*:\s*`?([A-Za-z0-9_]+)`?/gi;
  let sysMatch: RegExpExecArray | null;
  while ((sysMatch = sysRe.exec(cleaned)) !== null) {
    const sysName = `#system:${sysMatch[1].toLowerCase()}`;
    const allowedByMonitor =
      hasFeature(eff, 'clusterMonitor', 'read') &&
      CLUSTER_MONITOR_SYSTEM_KEYSPACES.has(sysName);
    if (!eff.systemKeyspaces && !allowedByMonitor) {
      await denyQueryAccess({
        reason: `System keyspace access denied (${sysName})`,
        statement: sql,
        authCtx,
        targetType: 'alert',
      });
    }
  }

  const threePartRe = /`([^`]+)`\s*\.\s*`([^`]+)`\s*\.\s*`([^`]+)`/g;
  let m: RegExpExecArray | null;
  while ((m = threePartRe.exec(cleaned)) !== null) {
    const ks = { bucket: m[1], scope: m[2], collection: m[3] };
    if (isMetaBucketName(ks.bucket)) {
      await denyQueryAccess({
        reason: `Access to internal metadata bucket "${ks.bucket}" is forbidden`,
        statement: sql,
        authCtx,
        targetType: 'alert',
      });
    }
    const matching = connectionId
      ? findSourcesMatchingKeyspace(teamSources, connectionId, ks)
      : teamSources.filter(s =>
          getSourceKeyspaces(s).some(
            sk =>
              sk.bucket === ks.bucket &&
              sk.scope === ks.scope &&
              sk.collection === ks.collection,
          ),
        );
    if (matching.length > 0) {
      if (!matching.some(s => hasSourcePrivilege(eff, s, 'read'))) {
        await denyQueryAccess({
          reason: `Missing read privilege for keyspace ${ks.bucket}.${ks.scope}.${ks.collection}`,
          statement: sql,
          authCtx,
          targetType: 'source',
        });
      }
    } else if (
      !hasSourcePrivilege(eff, makeSyntheticSource('__unmapped__'), 'read')
    ) {
      await denyQueryAccess({
        reason: `Unmapped keyspace ${ks.bucket}.${ks.scope}.${ks.collection} is not authorized`,
        statement: sql,
        authCtx,
        targetType: 'alert',
      });
    }
  }
}

async function verifySourceIdReadable(args: {
  sourceId: string | undefined;
  eff: EffectivePrivileges;
  authCtx: QueryAuthContext;
  teamSources: readonly SourceLike[];
  label: string;
}): Promise<SourceLike | undefined> {
  const { sourceId, eff, authCtx, teamSources, label } = args;
  const sid = String(sourceId ?? '');
  const src = teamSources.find(s => String(s.id ?? s._id) === sid);
  const target = src ?? makeSyntheticSource(sid);
  if (!hasSourcePrivilege(eff, target, 'read')) {
    await denyQueryAccess({
      reason: `Missing read privilege for ${label}${src ? ` "${src.name}"` : ''}`,
      authCtx,
      targetType: 'source',
      targetId: sid || null,
    });
  }
  return src;
}

function extractSqlFragments(config: ChartConfigWithOptDateRange): string[] {
  const out: string[] = [];
  if (
    'whereLanguage' in config &&
    config.whereLanguage === 'sql' &&
    'where' in config &&
    typeof config.where === 'string'
  ) {
    out.push(config.where);
  }
  if ('filters' in config && Array.isArray(config.filters)) {
    for (const f of config.filters) {
      if (f.type === 'sql' && typeof f.condition === 'string') {
        out.push(f.condition);
      }
    }
  }
  return out;
}

async function verifySavedConfigForAlert(args: {
  config: SavedChartConfig;
  teamSources: readonly SourceLike[];
}): Promise<void> {
  const ctx = getQueryAuthContext();
  if (!ctx || ctx.internalMetadataBypass) return;
  const { config, teamSources } = args;
  const eff = ctx.effectivePrivileges;

  try {
    if (isRawSqlSavedChartConfig(config)) {
      if (!hasFeature(eff, 'rawQuery', 'read')) {
        await denyQueryAccess({
          reason: 'Missing required privilege: rawQuery (read)',
          authCtx: ctx,
          targetType: 'alert',
        });
      }
      if (config.source) {
        await verifySourceIdReadable({
          sourceId: config.source,
          eff,
          authCtx: ctx,
          teamSources,
          label: 'alert source',
        });
      }
      await verifyStaticSqlKeyspaces({
        sql: config.sqlTemplate,
        connectionId: config.connection,
        eff,
        authCtx: ctx,
        teamSources,
      });
      return;
    }

    const src = await verifySourceIdReadable({
      sourceId: config.source,
      eff,
      authCtx: ctx,
      teamSources,
      label: 'alert source',
    });

    const now = Date.now();
    const metricTables: MetricTable | undefined =
      src?.metricTables &&
      src.metricTables.gauge != null &&
      src.metricTables.histogram != null &&
      src.metricTables.sum != null &&
      src.metricTables.summary != null &&
      src.metricTables['exponential histogram'] != null
        ? {
            gauge: src.metricTables.gauge,
            histogram: src.metricTables.histogram,
            sum: src.metricTables.sum,
            summary: src.metricTables.summary,
            'exponential histogram': src.metricTables['exponential histogram'],
          }
        : undefined;
    const fullConfig: ChartConfigWithOptDateRange = {
      ...config,
      from: src
        ? {
            databaseName: src.from.databaseName,
            tableName: src.from.tableName,
            ...(src.from.scopeName ? { scopeName: src.from.scopeName } : {}),
          }
        : { databaseName: 'default', tableName: 'default' },
      connection: src ? String(src.connection) : '',
      metricTables,
      timestampValueExpression:
        src?.timestampValueExpression ?? 'TimestampTime',
      dateRange: [new Date(now - 300_000), new Date(now)],
      granularity: '1 minute',
    };
    // Timestamp expressions come from the stored source only (v1.2.1 C2).
    const pinned = pinSourceTimestamps(fullConfig, teamSources, src);
    if (!pinned.ok) {
      return await denyQueryAccess({
        reason: pinned.reason,
        authCtx: ctx,
        targetType: 'alert',
      });
    }
    if (chartConfigNeedsRawExplain(pinned.config)) {
      if (!hasFeature(eff, 'rawQuery', 'read')) {
        const bad = findInvalidFragment(pinned.config);
        return await denyQueryAccess({
          reason: bad
            ? `Missing required privilege: rawQuery (read); SQL++ fragment failed validation (${describeInvalidFragment(bad)})`
            : 'Missing required privilege: rawQuery (read)',
          authCtx: ctx,
          targetType: 'alert',
        });
      }
      for (const frag of extractSqlFragments(fullConfig)) {
        await verifyStaticSqlKeyspaces({
          sql: frag,
          connectionId: src ? String(src.connection) : undefined,
          eff,
          authCtx: ctx,
          teamSources,
        });
      }
    }
  } catch (err) {
    if (
      err instanceof CouchbaseQueryError &&
      err.code === 'PERMISSION_DENIED'
    ) {
      throw new Api403Error(err.message);
    }
    throw err;
  }
}

export async function assertAlertInputAuthorized(args: {
  teamId: string;
  sourceKind: AlertSource;
  tileConfig?: SavedChartConfig | null;
  savedSearch?: {
    source: string;
    where?: string;
    whereLanguage?: 'lucene' | 'sql';
  } | null;
  chartConfig?: SavedChartConfig | null;
}): Promise<void> {
  const ctx = getQueryAuthContext();
  if (!ctx || ctx.internalMetadataBypass) return;

  const teamSources = await getMetadataStore().sources.list(args.teamId);

  if (args.sourceKind === AlertSource.TILE) {
    if (args.tileConfig) {
      await verifySavedConfigForAlert({
        config: args.tileConfig,
        teamSources,
      });
    }
    return;
  }

  if (args.sourceKind === AlertSource.SAVED_SEARCH && args.savedSearch) {
    const ss = args.savedSearch;
    try {
      await verifySourceIdReadable({
        sourceId: String(ss.source),
        eff: ctx.effectivePrivileges,
        authCtx: ctx,
        teamSources,
        label: 'saved search source',
      });
      if (
        ss.whereLanguage === 'sql' &&
        typeof ss.where === 'string' &&
        !checkSqlFragment(ss.where, 'boolean').ok
      ) {
        await verifySavedConfigForAlert({
          config: {
            displayType: DisplayType.Line,
            source: String(ss.source),
            select: [{ aggFn: 'count', valueExpression: '', aggCondition: '' }],
            where: ss.where,
            whereLanguage: 'sql',
          },
          teamSources,
        });
      }
    } catch (err) {
      if (
        err instanceof CouchbaseQueryError &&
        err.code === 'PERMISSION_DENIED'
      ) {
        throw new Api403Error(err.message);
      }
      throw err;
    }
    return;
  }

  if (args.sourceKind === AlertSource.INLINE && args.chartConfig) {
    await verifySavedConfigForAlert({
      config: args.chartConfig,
      teamSources,
    });
  }
}
