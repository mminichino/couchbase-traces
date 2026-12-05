import { CouchbaseQueryError } from '@couchbase-traces/common-utils/dist/couchbase/errors';
import { containsSqlSubqueryOrKeyspaceKeyword } from '@couchbase-traces/common-utils/dist/couchbase/explainKeyspaces';
import { getMetadata } from '@couchbase-traces/common-utils/dist/dataLayer';
import { isRawSqlSavedChartConfig } from '@couchbase-traces/common-utils/dist/guards';
import { hasFeature } from '@couchbase-traces/common-utils/dist/rbac';
import {
  type ChartConfigWithOptDateRange,
  DisplayType,
  type MetricTable,
  type SavedChartConfig,
} from '@couchbase-traces/common-utils/dist/types';

import {
  getConnectionById,
  toCouchbaseConnectionConfig,
} from '@/controllers/connection';
import { DataClient } from '@/dataClient';
import { getMetadataStore } from '@/metadata';
import { AlertSource } from '@/metadata/schemas/alert';
import { Api403Error } from '@/utils/errors';

import {
  authorizeAndRenderChartConfig,
  chartConfigNeedsRawExplain,
} from './authorizeChartConfig';
import { getQueryAuthContext } from './queryAuthContext';
import {
  denyQueryAccess,
  hasSourcePrivilege,
  type SourceLike,
} from './sourceAccess';

async function verifySavedConfigForAlert(args: {
  teamId: string;
  config: SavedChartConfig;
  teamSources: readonly SourceLike[];
}): Promise<void> {
  const ctx = getQueryAuthContext();
  if (!ctx || ctx.internalMetadataBypass) return;
  const { teamId, config, teamSources } = args;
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
        const src = teamSources.find(
          s => String(s.id ?? s._id) === String(config.source),
        );
        if (!src || !hasSourcePrivilege(eff, src, 'read')) {
          await denyQueryAccess({
            reason: 'Missing read privilege for alert source',
            authCtx: ctx,
            targetType: 'source',
            targetId: config.source,
          });
        }
      }
      const conn = await getConnectionById(teamId, config.connection, true);
      if (conn) {
        const now = Date.now();
        const fullConfig: ChartConfigWithOptDateRange = {
          ...config,
          dateRange: [new Date(now - 300_000), new Date(now)],
          granularity: '1 minute',
        };
        await authorizeAndRenderChartConfig({
          teamId,
          effectivePrivileges: eff,
          config: fullConfig,
          metadata: getMetadata(new DataClient({})),
          conn: toCouchbaseConnectionConfig(conn),
          teamSources,
          authCtx: ctx,
        });
      }
      return;
    }

    const src = teamSources.find(
      s => String(s.id ?? s._id) === String(config.source),
    );
    if (!src || !hasSourcePrivilege(eff, src, 'read')) {
      return await denyQueryAccess({
        reason: `Missing read privilege for alert source${src ? ` "${src.name}"` : ''}`,
        authCtx: ctx,
        targetType: 'source',
        targetId: config.source ?? null,
      });
    }
    const now = Date.now();
    const metricTables: MetricTable | undefined =
      src.metricTables &&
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
      from: {
        databaseName: src.from.databaseName,
        tableName: src.from.tableName,
        ...(src.from.scopeName ? { scopeName: src.from.scopeName } : {}),
      },
      connection: String(src.connection),
      metricTables,
      timestampValueExpression: src.timestampValueExpression ?? 'TimestampTime',
      dateRange: [new Date(now - 300_000), new Date(now)],
      granularity: '1 minute',
    };
    if (chartConfigNeedsRawExplain(fullConfig)) {
      if (!hasFeature(eff, 'rawQuery', 'read')) {
        return await denyQueryAccess({
          reason: 'Missing required privilege: rawQuery (read)',
          authCtx: ctx,
          targetType: 'alert',
        });
      }
      const conn = await getConnectionById(
        teamId,
        String(src.connection),
        true,
      );
      if (conn) {
        await authorizeAndRenderChartConfig({
          teamId,
          effectivePrivileges: eff,
          config: fullConfig,
          metadata: getMetadata(new DataClient({})),
          conn: toCouchbaseConnectionConfig(conn),
          teamSources,
          authCtx: ctx,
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
        teamId: args.teamId,
        config: args.tileConfig,
        teamSources,
      });
    }
    return;
  }

  if (args.sourceKind === AlertSource.SAVED_SEARCH && args.savedSearch) {
    const ss = args.savedSearch;
    const src = teamSources.find(
      s => String(s.id ?? s._id) === String(ss.source),
    );
    try {
      if (!src || !hasSourcePrivilege(ctx.effectivePrivileges, src, 'read')) {
        await denyQueryAccess({
          reason: `Missing read privilege for saved search source${src ? ` "${src.name}"` : ''}`,
          authCtx: ctx,
          targetType: 'source',
          targetId: String(ss.source),
        });
      }
      if (
        ss.whereLanguage === 'sql' &&
        typeof ss.where === 'string' &&
        containsSqlSubqueryOrKeyspaceKeyword(ss.where)
      ) {
        await verifySavedConfigForAlert({
          teamId: args.teamId,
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
      teamId: args.teamId,
      config: args.chartConfig,
      teamSources,
    });
  }
}
