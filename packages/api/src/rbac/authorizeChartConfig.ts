import { setChartSelectsAlias } from '@couchbase-traces/common-utils/dist/core/chartConfig';
import { renderChartConfig } from '@couchbase-traces/common-utils/dist/core/renderChartConfig';
import { CouchbaseQueryError } from '@couchbase-traces/common-utils/dist/couchbase/errors';
import {
  assertSafeRawStatement,
  containsSqlSubqueryOrKeyspaceKeyword,
} from '@couchbase-traces/common-utils/dist/couchbase/explainKeyspaces';
import type { CouchbaseConnectionConfig } from '@couchbase-traces/common-utils/dist/couchbase/node';
import { couchbasePostprocessHints } from '@couchbase-traces/common-utils/dist/couchbase/render/postprocess';
import type { Metadata } from '@couchbase-traces/common-utils/dist/dataLayer';
import { isBuilderChartConfig } from '@couchbase-traces/common-utils/dist/guards';
import {
  type EffectivePrivileges,
  hasFeature,
  type SecurityContext,
  UNRESTRICTED_SECURITY_CONTEXT,
} from '@couchbase-traces/common-utils/dist/rbac';
import type {
  BuilderChartConfigWithOptDateRange,
  ChartConfigWithOptDateRange,
  QuerySettings,
} from '@couchbase-traces/common-utils/dist/types';

import {
  authorizeRawSqlpp,
  runCachedExplain,
  verifyPlanKeyspaces,
} from './authorizeQuery';
import {
  type QueryAuthContext,
  withInternalMetadataBypass,
} from './queryAuthContext';
import {
  compileKeyspaceSecurityContext,
  compileSourceSecurityContext,
} from './securityContext';
import {
  denyQueryAccess,
  findSourcesMatchingKeyspace,
  getSourceKeyspaces,
  hasSourcePrivilege,
  isMetaBucketName,
  type SourceLike,
  toDateTuple,
} from './sourceAccess';

function isChartConfigLike(v: unknown): v is ChartConfigWithOptDateRange {
  return Boolean(v && typeof v === 'object');
}

export function rehydrateChartConfigDates<
  T extends ChartConfigWithOptDateRange,
>(config: T): T {
  const dr = toDateTuple(config.dateRange);
  const sldr =
    'seriesLimitDateRange' in config
      ? toDateTuple(config.seriesLimitDateRange)
      : undefined;
  const withArr =
    'with' in config && Array.isArray(config.with)
      ? config.with.map(cte =>
          cte?.chartConfig && isChartConfigLike(cte.chartConfig)
            ? {
                ...cte,
                chartConfig: rehydrateChartConfigDates(cte.chartConfig),
              }
            : cte,
        )
      : undefined;
  return {
    ...config,
    ...(dr ? { dateRange: dr } : {}),
    ...(sldr ? { seriesLimitDateRange: sldr } : {}),
    ...(withArr ? { with: withArr } : {}),
  };
}

export function chartConfigNeedsRawExplain(
  config: ChartConfigWithOptDateRange,
): boolean {
  if (!isBuilderChartConfig(config)) return true;
  const hasRawFragment = (v: unknown) =>
    typeof v === 'string' && containsSqlSubqueryOrKeyspaceKeyword(v);
  if (config.whereLanguage === 'sql' && hasRawFragment(config.where)) {
    return true;
  }
  if (
    config.filters?.some(f => f.type === 'sql' && hasRawFragment(f.condition))
  ) {
    return true;
  }
  if (typeof config.select === 'string') {
    if (hasRawFragment(config.select)) return true;
  } else if (Array.isArray(config.select)) {
    const hit = config.select.some(
      item =>
        hasRawFragment(item.valueExpression) ||
        (item.aggConditionLanguage === 'sql' &&
          hasRawFragment(item.aggCondition)),
    );
    if (hit) return true;
  }
  if (
    hasRawFragment(config.groupBy) ||
    hasRawFragment(config.having) ||
    hasRawFragment(config.orderBy)
  ) {
    return true;
  }
  return Boolean(
    config.with?.some(
      cte =>
        Boolean(cte.sql) ||
        !cte.chartConfig ||
        chartConfigNeedsRawExplain(cte.chartConfig),
    ),
  );
}

export function verifyBuilderSources(args: {
  config: BuilderChartConfigWithOptDateRange;
  eff: EffectivePrivileges;
  teamSources: readonly SourceLike[];
}): { primarySource?: SourceLike; errorReason?: string } {
  const { config, eff, teamSources } = args;
  let primarySource: SourceLike | undefined;

  if (config.source) {
    primarySource = teamSources.find(
      s => String(s.id ?? s._id) === String(config.source),
    );
    if (!primarySource)
      return { errorReason: 'Source not found in active team' };
    if (String(primarySource.connection) !== String(config.connection)) {
      return {
        errorReason: 'Chart connection does not match source connection',
      };
    }
    if (!hasSourcePrivilege(eff, primarySource, 'read')) {
      return {
        errorReason: `Missing read privilege for source "${primarySource.name}"`,
      };
    }
  }

  const cteNames = new Set((config.with ?? []).map(w => w.name));
  const checkFrom = (
    c: BuilderChartConfigWithOptDateRange,
  ): string | undefined => {
    const { databaseName = '', scopeName, tableName = '' } = c.from ?? {};
    if (!databaseName) {
      return tableName && !cteNames.has(tableName)
        ? `Unknown CTE reference "${tableName}"`
        : undefined;
    }
    if (isMetaBucketName(databaseName)) {
      return 'Access to metadata bucket is forbidden';
    }
    const candidates = c.source
      ? teamSources.filter(s => String(s.id ?? s._id) === String(c.source))
      : teamSources.filter(s => String(s.connection) === String(c.connection));
    if (tableName) {
      const ks = {
        bucket: databaseName,
        scope: scopeName || 'default',
        collection: tableName,
      };
      const readable = findSourcesMatchingKeyspace(
        candidates,
        c.connection,
        ks,
      ).find(s => hasSourcePrivilege(eff, s, 'read'));
      if (!readable) {
        return `Access denied to keyspace ${ks.bucket}.${ks.scope}.${ks.collection}`;
      }
      primarySource ??= readable;
      return undefined;
    }
    if (c.metricTables) {
      const matched = candidates.find(s => {
        if (!hasSourcePrivilege(eff, s, 'read')) return false;
        const allowed = new Set(
          getSourceKeyspaces(s).map(
            k => `${k.bucket}\0${k.scope}\0${k.collection}`,
          ),
        );
        return Object.values(c.metricTables ?? {}).every(
          t =>
            !t ||
            allowed.has(`${databaseName}\0${scopeName || 'default'}\0${t}`),
        );
      });
      if (!matched) return 'Access denied to metric source tables';
      primarySource ??= matched;
      return undefined;
    }
    return 'Query target collection is missing';
  };

  const outerErr = checkFrom(config);
  if (outerErr) return { errorReason: outerErr };

  for (const cte of config.with ?? []) {
    if (cte.chartConfig && isBuilderChartConfig(cte.chartConfig)) {
      const innerErr = checkFrom({
        ...cte.chartConfig,
        connection: cte.chartConfig.connection || config.connection,
      });
      if (innerErr) return { errorReason: innerErr };
    }
  }

  return { primarySource };
}

export async function authorizeAndRenderChartConfig(args: {
  teamId: string;
  effectivePrivileges: EffectivePrivileges;
  config: ChartConfigWithOptDateRange;
  querySettings?: QuerySettings;
  metadata: Metadata;
  conn: CouchbaseConnectionConfig;
  teamSources: readonly SourceLike[];
  authCtx?: Partial<QueryAuthContext>;
}): Promise<{
  rendered: { sql: string; params: Record<string, unknown> };
  hints: { columns?: string[]; columnTypes?: Record<string, string> };
  source?: SourceLike;
}> {
  const hydrated = rehydrateChartConfigDates(args.config);
  const normalized = isBuilderChartConfig(hydrated)
    ? setChartSelectsAlias(hydrated)
    : hydrated;
  const authCtx = { ...args.authCtx, teamId: args.teamId };

  let matchedSource: SourceLike | undefined;
  if (isBuilderChartConfig(normalized)) {
    const check = verifyBuilderSources({
      config: normalized,
      eff: args.effectivePrivileges,
      teamSources: args.teamSources,
    });
    if (check.errorReason) {
      return denyQueryAccess({
        reason: check.errorReason,
        authCtx,
        targetType: 'source',
        targetId: normalized.source ?? null,
      });
    }
    matchedSource = check.primarySource;
  } else if (normalized.source) {
    matchedSource = args.teamSources.find(
      s => String(s.id ?? s._id) === String(normalized.source),
    );
    if (
      !matchedSource ||
      !hasSourcePrivilege(args.effectivePrivileges, matchedSource, 'read')
    ) {
      return denyQueryAccess({
        reason: 'Access denied to requested source',
        authCtx,
        targetType: 'source',
        targetId: normalized.source,
      });
    }
  }
  const needsExplain = chartConfigNeedsRawExplain(normalized);
  if (
    needsExplain &&
    !hasFeature(args.effectivePrivileges, 'rawQuery', 'read')
  ) {
    return denyQueryAccess({
      reason: 'Missing required privilege: rawQuery (read)',
      authCtx,
      targetType: 'source',
      targetId: normalized.source ?? null,
    });
  }
  const resolveCfgSecurity = async (
    c: BuilderChartConfigWithOptDateRange,
  ): Promise<SecurityContext> => {
    const connId = c.connection || normalized.connection;
    if (c.source) {
      const src = args.teamSources.find(
        s => String(s.id ?? s._id) === String(c.source),
      );
      if (src) {
        return compileSourceSecurityContext({
          eff: args.effectivePrivileges,
          source: src,
          unrestrictedMetadata: args.metadata,
          tableNameOverride: c.from?.tableName || undefined,
        });
      }
    }
    if (c.from?.databaseName && c.from?.tableName) {
      return compileKeyspaceSecurityContext({
        eff: args.effectivePrivileges,
        teamSources: args.teamSources,
        connectionId: connId,
        databaseName: c.from.databaseName,
        scopeName: c.from.scopeName || undefined,
        tableName: c.from.tableName,
        unrestrictedMetadata: args.metadata,
      });
    }
    if (matchedSource) {
      return compileSourceSecurityContext({
        eff: args.effectivePrivileges,
        source: matchedSource,
        unrestrictedMetadata: args.metadata,
      });
    }
    return UNRESTRICTED_SECURITY_CONTEXT;
  };

  let rendered: { sql: string; params: Record<string, unknown> };
  try {
    const outerSec = isBuilderChartConfig(normalized)
      ? await resolveCfgSecurity(normalized)
      : matchedSource
        ? await compileSourceSecurityContext({
            eff: args.effectivePrivileges,
            source: matchedSource,
            unrestrictedMetadata: args.metadata,
          })
        : UNRESTRICTED_SECURITY_CONTEXT;

    rendered = await withInternalMetadataBypass(() =>
      renderChartConfig(
        normalized,
        args.metadata,
        args.querySettings ?? matchedSource?.querySettings ?? undefined,
        {
          securityContext: outerSec,
          resolveSecurityContext: resolveCfgSecurity,
        },
      ),
    );
  } catch (err) {
    if (
      err instanceof CouchbaseQueryError &&
      err.code === 'PERMISSION_DENIED'
    ) {
      return denyQueryAccess({
        reason: err.message,
        statement: err.query,
        authCtx,
        targetType: 'source',
        targetId:
          String(
            matchedSource?.id ?? matchedSource?._id ?? normalized.source ?? '',
          ) || null,
      });
    }
    throw err;
  }
  const { explainTarget, leading } = assertSafeRawStatement(rendered.sql);
  if (needsExplain) {
    await authorizeRawSqlpp({
      teamId: args.teamId,
      effectivePrivileges: args.effectivePrivileges,
      connectionId: normalized.connection,
      conn: args.conn,
      teamSources: args.teamSources,
      statement: rendered.sql,
      parameters: rendered.params,
      authCtx,
    });
  } else if (
    isBuilderChartConfig(normalized) &&
    ((normalized.whereLanguage === 'sql' &&
      Boolean(normalized.where?.trim())) ||
      Boolean(normalized.filters?.some(f => f.type === 'sql')))
  ) {
    const plan = await runCachedExplain({
      conn: args.conn,
      statement: rendered.sql,
      explainTarget,
      leading,
      parameters: rendered.params,
    });
    await verifyPlanKeyspaces({
      plan,
      eff: args.effectivePrivileges,
      connectionId: normalized.connection,
      teamSources: args.teamSources,
      requireUnrestricted: false,
      statement: rendered.sql,
      authCtx,
    });
  }
  return {
    rendered,
    hints: isBuilderChartConfig(normalized)
      ? couchbasePostprocessHints(normalized)
      : {},
    source: matchedSource,
  };
}
