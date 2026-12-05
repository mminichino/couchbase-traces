import {
  convertDateRangeToGranularityString,
  Granularity,
} from '@couchbase-traces/common-utils/dist/core/utils';
import { getMetadata } from '@couchbase-traces/common-utils/dist/dataLayer';
import { mapGranularityToInternalFormat } from '@couchbase-traces/common-utils/dist/externalSource';
import {
  isBuilderSavedChartConfig,
  isPromqlSavedChartConfig,
  isRawSqlSavedChartConfig,
} from '@couchbase-traces/common-utils/dist/guards';
import type { EffectivePrivileges } from '@couchbase-traces/common-utils/dist/rbac';
import type {
  DashboardTileReportSource,
  ReportFilterItem,
  SearchReportSource,
} from '@couchbase-traces/common-utils/dist/reporting/types';
import {
  type ChartConfigWithOptDateRange,
  DisplayType,
  MetricsDataType,
  pickSampleWeightExpressionProps,
  type SavedChartConfig,
  SavedChartConfigSchema,
  SourceKind,
} from '@couchbase-traces/common-utils/dist/types';
import pick from 'lodash/pick';

import { getDashboard } from '@/controllers/dashboard';
import { getSource } from '@/controllers/sources';
import type { SourceDocument } from '@/metadata/schemas/source';
import { DataClient } from '@/query';
import { withQueryAuthContext } from '@/rbac';

import { ReportAccessError } from './privileges';

export type CustomReportRowFetcher = (args: {
  teamId: string;
  actorId: string;
  effectivePrivileges: EffectivePrivileges;
  config: ChartConfigWithOptDateRange;
}) => Promise<Record<string, unknown>[]>;

let customFetcherForTests: CustomReportRowFetcher | null = null;

export function setReportRowFetcherForTests(
  fn: CustomReportRowFetcher | null,
): void {
  customFetcherForTests = fn;
}

const SEARCH_PAGE_BATCH_SIZE = 2000;

function parseDateTuple(raw: [string, string]): [Date, Date] {
  const start = new Date(raw[0]);
  const end = new Date(raw[1]);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    throw new ReportAccessError('Invalid export dateRange', 400);
  }
  return [start, end];
}

const VALID_GRANULARITIES = new Set<string>(Object.values(Granularity));

function toValidGranularity(
  value: string | undefined,
): Granularity | undefined {
  if (!value || value === 'auto') {
    return undefined;
  }
  if (VALID_GRANULARITIES.has(value)) {
    return Object.values(Granularity).find(g => g === value);
  }
  try {
    const mapped = mapGranularityToInternalFormat(value);
    return Object.values(Granularity).find(g => g === mapped);
  } catch {
    return undefined;
  }
}

function pickSourceColumnProps(source: SourceDocument) {
  return {
    implicitColumnExpression:
      source.kind === SourceKind.Log || source.kind === SourceKind.Trace
        ? source.implicitColumnExpression
        : undefined,
    useTextIndexForImplicitColumn:
      source.kind === SourceKind.Log || source.kind === SourceKind.Trace
        ? source.useTextIndexForImplicitColumn
        : undefined,
    ...(source.kind === SourceKind.Log && source.bodyExpression
      ? { bodyExpression: source.bodyExpression }
      : {}),
    ...pickSampleWeightExpressionProps(source),
  };
}

function resolveMetricTableName(
  source: SourceDocument,
  savedConfig: SavedChartConfig,
): string {
  if (source.kind !== SourceKind.Metric) {
    return source.from.tableName;
  }
  if (
    isBuilderSavedChartConfig(savedConfig) &&
    Array.isArray(savedConfig.select)
  ) {
    const first = savedConfig.select[0];
    const metricType =
      typeof first === 'object' && first !== null && 'metricType' in first
        ? first.metricType
        : MetricsDataType.Gauge;
    const tables = source.metricTables;
    if (tables && metricType) {
      const candidate = Reflect.get(tables, metricType);
      if (typeof candidate === 'string' && candidate) return candidate;
    }
  }
  return source.from.tableName || '';
}

function stripInternalColumns(
  row: Record<string, unknown>,
  allowedCols?: readonly string[],
): Record<string, unknown> {
  const allowSet =
    allowedCols && allowedCols.length > 0 ? new Set(allowedCols) : null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (k.startsWith('__cbt_')) continue;
    if (allowSet && !allowSet.has(k)) continue;
    Reflect.set(out, k, v);
  }
  return out;
}

function normalizeTimeSeriesRows(
  rawRows: readonly Record<string, unknown>[],
  savedConfig: SavedChartConfig,
): Record<string, unknown>[] {
  const aliasLabels = new Map<string, string>();
  const groupCols = new Set<string>(['group']);
  if (isBuilderSavedChartConfig(savedConfig)) {
    if (Array.isArray(savedConfig.select)) {
      savedConfig.select.forEach((sel, idx) => {
        const defaultKey = `series_${idx}`;
        if (typeof sel === 'object' && sel !== null) {
          const expr = sel.valueExpression || sel.metricName || '';
          const fnKey = `${sel.aggFn}(${expr})`;
          const label = sel.alias || fnKey;
          aliasLabels.set(defaultKey, label);
          aliasLabels.set(fnKey, label);
          if (sel.alias) aliasLabels.set(sel.alias, sel.alias);
        }
      });
    }
    if (typeof savedConfig.groupBy === 'string' && savedConfig.groupBy.trim()) {
      for (const part of savedConfig.groupBy.split(',')) {
        const cleaned = part.trim().replace(/^`+|`+$/g, '');
        if (cleaned) groupCols.add(cleaned);
      }
    } else if (Array.isArray(savedConfig.groupBy)) {
      for (const item of savedConfig.groupBy) {
        if (
          typeof item === 'object' &&
          item !== null &&
          'valueExpression' in item
        ) {
          const cleaned = String(item.valueExpression)
            .trim()
            .replace(/^`+|`+$/g, '');
          if (cleaned) groupCols.add(cleaned);
        }
      }
    }
  }

  const normalized: Record<string, unknown>[] = [];
  for (const row of rawRows) {
    const bucketVal =
      Reflect.get(row, '__cbt_time_bucket') ??
      Reflect.get(row, '__cbt_time_bucket2') ??
      Reflect.get(row, 'ts_bucket') ??
      Reflect.get(row, 'timestamp');
    const hasTimeBucket =
      '__cbt_time_bucket' in row ||
      '__cbt_time_bucket2' in row ||
      'ts_bucket' in row;
    const dimensionEntries: [string, unknown][] = [];
    const seriesEntries: [string, unknown][] = [];

    for (const [key, val] of Object.entries(row)) {
      if (
        key === '__cbt_time_bucket' ||
        key === '__cbt_time_bucket2' ||
        key === 'ts_bucket'
      ) {
        continue;
      }
      if (
        key.startsWith('series_') ||
        aliasLabels.has(key) ||
        (hasTimeBucket &&
          !groupCols.has(key) &&
          (typeof val === 'number' || val === null))
      ) {
        seriesEntries.push([aliasLabels.get(key) ?? key, val]);
      } else {
        dimensionEntries.push([key, val]);
      }
    }

    if (seriesEntries.length === 0) {
      normalized.push(stripInternalColumns(row));
      continue;
    }

    for (const [seriesName, value] of seriesEntries) {
      const item: Record<string, unknown> = {
        timestamp: bucketVal ?? null,
        series: seriesName,
      };
      for (const [dimKey, dimVal] of dimensionEntries) {
        Reflect.set(item, dimKey, dimVal);
      }
      Reflect.set(item, 'value', value);
      normalized.push(item);
    }
  }
  return normalized;
}

async function runAuthorizedQuery(args: {
  teamId: string;
  actorId: string;
  actorEmail?: string;
  effectivePrivileges: EffectivePrivileges;
  config: ChartConfigWithOptDateRange;
  source?: SourceDocument | null;
}): Promise<Record<string, unknown>[]> {
  if (customFetcherForTests) {
    return customFetcherForTests({
      teamId: args.teamId,
      actorId: args.actorId,
      effectivePrivileges: args.effectivePrivileges,
      config: args.config,
    });
  }

  return withQueryAuthContext(
    {
      teamId: args.teamId,
      actorId: args.actorId,
      actorEmail: args.actorEmail,
      effectivePrivileges: args.effectivePrivileges,
    },
    async () => {
      const client = new DataClient({});
      const metadata = getMetadata(client);
      const res = await client.queryChartConfig({
        config: args.config,
        metadata,
        opts: {},
        querySettings: args.source?.querySettings,
      });
      if (
        res != null &&
        typeof res === 'object' &&
        'data' in res &&
        Array.isArray(res.data)
      ) {
        return res.data.map(row => ({ ...row }));
      }
      return [];
    },
  );
}

export async function streamSearchExportBatches(args: {
  teamId: string;
  actorId: string;
  actorEmail?: string;
  effectivePrivileges: EffectivePrivileges;
  search: SearchReportSource;
  maxRows: number;
  onBatch: (rows: Record<string, unknown>[]) => Promise<boolean>; // return false to stop early (byte limit)
}): Promise<{ rowCount: number; truncated: boolean }> {
  const source = await getSource(args.teamId, args.search.sourceId);
  if (!source) {
    throw new ReportAccessError('Source not found', 404);
  }
  const dateRange = parseDateTuple(args.search.dateRange);
  const resolvedSelect =
    args.search.select ||
    ((source.kind === SourceKind.Log || source.kind === SourceKind.Trace) &&
      source.defaultTableSelectExpression) ||
    '';

  let offset = 0;
  let totalEmitted = 0;
  let truncated = false;

  while (totalEmitted < args.maxRows) {
    const remaining = args.maxRows - totalEmitted;
    // Request 1 extra probe row so we know whether more rows exist past maxRows
    const pageLimit = Math.min(SEARCH_PAGE_BATCH_SIZE, remaining + 1);
    const chartConfig: ChartConfigWithOptDateRange = {
      connection: source.connection,
      displayType: DisplayType.Search,
      from: {
        databaseName: source.from.databaseName,
        ...(source.from.scopeName != null
          ? { scopeName: source.from.scopeName }
          : {}),
        tableName: source.from.tableName,
      },
      timestampValueExpression: source.timestampValueExpression,
      ...pickSourceColumnProps(source),
      select: resolvedSelect,
      where: args.search.where,
      whereLanguage: args.search.whereLanguage,
      ...(args.search.orderBy ? { orderBy: args.search.orderBy } : {}),
      filters: args.search.filters,
      dateRange,
      limit: { limit: pageLimit, offset },
    };

    const rawBatch = await runAuthorizedQuery({
      teamId: args.teamId,
      actorId: args.actorId,
      actorEmail: args.actorEmail,
      effectivePrivileges: args.effectivePrivileges,
      config: chartConfig,
      source,
    });

    if (rawBatch.length === 0) {
      break;
    }

    const sliceCount = Math.min(rawBatch.length, remaining);
    if (rawBatch.length > remaining) {
      truncated = true;
    }

    const cleaned = rawBatch
      .slice(0, sliceCount)
      .map(r => stripInternalColumns(r, args.search.columns));

    const keepGoing = await args.onBatch(cleaned);
    totalEmitted += cleaned.length;
    offset += cleaned.length;

    if (!keepGoing) {
      truncated = true;
      break;
    }
    if (rawBatch.length < pageLimit) {
      break;
    }
  }

  return { rowCount: totalEmitted, truncated };
}

export function isSavedTileExportable(savedConfig: SavedChartConfig): {
  exportable: boolean;
  reason?: string;
} {
  if (savedConfig.displayType === DisplayType.Markdown) {
    return {
      exportable: false,
      reason: 'Markdown tiles do not contain tabular data.',
    };
  }
  if (isPromqlSavedChartConfig(savedConfig)) {
    return {
      exportable: false,
      reason: 'PromQL tiles are not supported for data export.',
    };
  }
  return { exportable: true };
}

export async function fetchTileExportRows(args: {
  teamId: string;
  actorId: string;
  actorEmail?: string;
  effectivePrivileges: EffectivePrivileges;
  savedConfig: SavedChartConfig;
  dateRange: [string, string];
  filters: ReportFilterItem[];
  granularity?: string;
  maxRows: number;
}): Promise<{ rows: Record<string, unknown>[]; truncated: boolean }> {
  const check = isSavedTileExportable(args.savedConfig);
  if (!check.exportable) {
    throw new ReportAccessError(check.reason ?? 'Tile is not exportable', 400);
  }

  const parsedRange = parseDateTuple(args.dateRange);
  let source: SourceDocument | null = null;
  if (args.savedConfig.source) {
    source = (await getSource(args.teamId, args.savedConfig.source)) ?? null;
    if (!source) {
      throw new ReportAccessError('Tile data source not found', 404);
    }
  }

  const isTimeSeries =
    args.savedConfig.displayType === DisplayType.Line ||
    args.savedConfig.displayType === DisplayType.StackedBar;

  let execConfig: ChartConfigWithOptDateRange;
  if (isRawSqlSavedChartConfig(args.savedConfig)) {
    execConfig = {
      ...args.savedConfig,
      ...(source
        ? {
            ...pick(source, [
              'implicitColumnExpression',
              'useTextIndexForImplicitColumn',
              'from',
              'metricTables',
            ]),
            ...(source.kind === SourceKind.Log && source.bodyExpression
              ? { bodyExpression: source.bodyExpression }
              : {}),
            ...pickSampleWeightExpressionProps(source),
          }
        : {}),
      dateRange: parsedRange,
      filters: args.filters,
      ...(isTimeSeries && args.granularity
        ? {
            granularity:
              toValidGranularity(args.granularity) ??
              convertDateRangeToGranularityString(parsedRange),
          }
        : {}),
    };
  } else if (isBuilderSavedChartConfig(args.savedConfig)) {
    if (!source) {
      throw new ReportAccessError('Tile requires a configured source', 400);
    }
    const tableName = resolveMetricTableName(source, args.savedConfig);
    const resolvedGranularity: Granularity =
      toValidGranularity(args.granularity) ??
      toValidGranularity(args.savedConfig.granularity) ??
      convertDateRangeToGranularityString(parsedRange);
    execConfig = {
      ...args.savedConfig,
      connection: source.connection,
      timestampValueExpression: source.timestampValueExpression,
      from: {
        databaseName: source.from.databaseName,
        ...(source.from.scopeName != null
          ? { scopeName: source.from.scopeName }
          : {}),
        tableName,
      },
      ...pickSourceColumnProps(source),
      ...(source.kind === SourceKind.Metric
        ? { metricTables: source.metricTables }
        : {}),
      dateRange: parsedRange,
      filters: args.filters,
      granularity: isTimeSeries ? resolvedGranularity : undefined,
      ...(args.savedConfig.displayType === DisplayType.Search ||
      args.savedConfig.displayType === DisplayType.Table
        ? { limit: { limit: args.maxRows + 1, offset: 0 } }
        : {}),
    };
  } else {
    throw new ReportAccessError('Unsupported tile configuration', 400);
  }

  const rawRows = await runAuthorizedQuery({
    teamId: args.teamId,
    actorId: args.actorId,
    actorEmail: args.actorEmail,
    effectivePrivileges: args.effectivePrivileges,
    config: execConfig,
    source,
  });

  const formatted = isTimeSeries
    ? normalizeTimeSeriesRows(rawRows, args.savedConfig)
    : args.savedConfig.displayType === DisplayType.Number
      ? rawRows.slice(0, 1).map(r => stripInternalColumns(r))
      : rawRows.map(r => stripInternalColumns(r));

  if (formatted.length > args.maxRows) {
    return {
      rows: formatted.slice(0, args.maxRows),
      truncated: true,
    };
  }
  return { rows: formatted, truncated: false };
}

export async function resolveDashboardTileConfig(
  teamId: string,
  tileSource: DashboardTileReportSource,
): Promise<{
  tileName: string;
  dashboardName: string;
  savedConfig: SavedChartConfig;
}> {
  const dashboard = await getDashboard(tileSource.dashboardId, teamId);
  const foundTile = dashboard?.tiles?.find(t => t.id === tileSource.tileId);
  if (foundTile) {
    const { alert: _alert, ...savedConfig } = foundTile.config;
    return {
      tileName: foundTile.config.name || tileSource.tileName || foundTile.id,
      dashboardName: dashboard?.name || tileSource.dashboardName || 'dashboard',
      savedConfig,
    };
  }
  if (tileSource.tileConfig) {
    const parsed = SavedChartConfigSchema.safeParse(tileSource.tileConfig);
    if (!parsed.success) {
      throw new ReportAccessError('Invalid tileConfig payload', 400);
    }
    return {
      tileName: parsed.data.name || tileSource.tileName || tileSource.tileId,
      dashboardName: tileSource.dashboardName || 'dashboard',
      savedConfig: parsed.data,
    };
  }
  throw new ReportAccessError('Dashboard or tile not found', 404);
}
