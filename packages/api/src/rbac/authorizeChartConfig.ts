import { setChartSelectsAlias } from '@couchbase-traces/common-utils/dist/core/chartConfig';
import { renderChartConfig } from '@couchbase-traces/common-utils/dist/core/renderChartConfig';
import type { ColumnType } from '@couchbase-traces/common-utils/dist/couchbase/columnType';
import { CouchbaseQueryError } from '@couchbase-traces/common-utils/dist/couchbase/errors';
import { assertSafeRawStatement } from '@couchbase-traces/common-utils/dist/couchbase/explainKeyspaces';
import type { CouchbaseConnectionConfig } from '@couchbase-traces/common-utils/dist/couchbase/node';
import { couchbasePostprocessHints } from '@couchbase-traces/common-utils/dist/couchbase/render/postprocess';
import type { Metadata } from '@couchbase-traces/common-utils/dist/dataLayer';
import { isBuilderChartConfig } from '@couchbase-traces/common-utils/dist/guards';
import {
  type EffectivePrivileges,
  hasFeature,
  isRestrictedSecurityContext,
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
import { pinSourceTimestamps } from './sourceTimestamps';
import {
  describeInvalidFragment,
  findInvalidFragment,
} from './sqlFragmentPolicy';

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

/**
 * True when the config needs the `rawQuery` privilege and the `EXPLAIN`
 * keyspace check: it is not a builder config, a CTE is not a chart config, or
 * a SQL++ fragment fails the structural check (`sqlFragmentPolicy`). A config
 * whose fragments all validate does not need `rawQuery`.
 */
export function chartConfigNeedsRawExplain(
  config: ChartConfigWithOptDateRange,
): boolean {
  if (!isBuilderChartConfig(config)) return true;
  const hasOpaqueCte = (c: BuilderChartConfigWithOptDateRange): boolean =>
    Boolean(
      c.with?.some(
        cte =>
          !cte.chartConfig ||
          !isBuilderChartConfig(cte.chartConfig) ||
          hasOpaqueCte(cte.chartConfig),
      ),
    );
  return hasOpaqueCte(config) || findInvalidFragment(config) !== null;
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

/** True when the config, or any CTE chart config, reads a restricted source. */
async function anyRestricted(
  config: BuilderChartConfigWithOptDateRange,
  resolve: (c: BuilderChartConfigWithOptDateRange) => Promise<SecurityContext>,
): Promise<boolean> {
  if (isRestrictedSecurityContext(await resolve(config))) return true;
  for (const cte of config.with ?? []) {
    if (
      cte.chartConfig &&
      isBuilderChartConfig(cte.chartConfig) &&
      (await anyRestricted(cte.chartConfig, resolve))
    ) {
      return true;
    }
  }
  return false;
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
  hints: { columns?: string[]; columnTypes?: Record<string, ColumnType> };
  source?: SourceLike;
}> {
  const hydrated = rehydrateChartConfigDates(args.config);
  const normalizedIn = isBuilderChartConfig(hydrated)
    ? setChartSelectsAlias(hydrated)
    : hydrated;
  const authCtx = { ...args.authCtx, teamId: args.teamId };

  let matchedSource: SourceLike | undefined;
  if (isBuilderChartConfig(normalizedIn)) {
    const check = verifyBuilderSources({
      config: normalizedIn,
      eff: args.effectivePrivileges,
      teamSources: args.teamSources,
    });
    if (check.errorReason) {
      return denyQueryAccess({
        reason: check.errorReason,
        authCtx,
        targetType: 'source',
        targetId: normalizedIn.source ?? null,
      });
    }
    matchedSource = check.primarySource;
  } else if (normalizedIn.source) {
    matchedSource = args.teamSources.find(
      s => String(s.id ?? s._id) === String(normalizedIn.source),
    );
    if (
      !matchedSource ||
      !hasSourcePrivilege(args.effectivePrivileges, matchedSource, 'read')
    ) {
      return denyQueryAccess({
        reason: 'Access denied to requested source',
        authCtx,
        targetType: 'source',
        targetId: normalizedIn.source,
      });
    }
  }
  // Timestamp expressions are spliced into the statement, so they come from
  // the stored source and never from the request (v1.2.1 C2).
  const pinned = pinSourceTimestamps(
    normalizedIn,
    args.teamSources,
    matchedSource,
  );
  if (!pinned.ok) {
    return denyQueryAccess({
      reason: pinned.reason,
      authCtx,
      targetType: 'source',
      targetId: normalizedIn.source ?? null,
    });
  }
  const normalized = pinned.config;
  const needsExplain = chartConfigNeedsRawExplain(normalized);
  if (
    needsExplain &&
    !hasFeature(args.effectivePrivileges, 'rawQuery', 'read')
  ) {
    const bad = isBuilderChartConfig(normalized)
      ? findInvalidFragment(normalized)
      : null;
    return denyQueryAccess({
      reason: bad
        ? `Missing required privilege: rawQuery (read); SQL++ fragment failed validation (${describeInvalidFragment(bad)})`
        : 'Missing required privilege: rawQuery (read)',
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

    // A user restricted by a row filter or field grant gets no hand-written
    // SQL++ that fails the structural check, whatever else they hold.
    const builder = isBuilderChartConfig(normalized) ? normalized : undefined;
    const invalid = builder ? findInvalidFragment(builder) : null;
    if (
      builder &&
      invalid &&
      (await anyRestricted(builder, resolveCfgSecurity))
    ) {
      throw new CouchbaseQueryError(
        'PERMISSION_DENIED',
        `SQL++ fragments are not allowed on sources with row or field restrictions (${describeInvalidFragment(invalid)})`,
        '',
      );
    }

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
