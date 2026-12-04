import { getHeatmapMode } from '@couchbase-traces/common-utils/dist/core/heatmap';
import {
  convertToCategoricalChartConfig,
  getFirstTimestampValueExpression,
  isTimeSeriesDisplayType,
  splitAndTrimWithBracket,
} from '@couchbase-traces/common-utils/dist/core/utils';
import { rewriteMapSubscripts } from '@couchbase-traces/common-utils/dist/couchbase/mapAccess';
import { quoteIdent } from '@couchbase-traces/common-utils/dist/couchbase/sqlpp';
import {
  getMetadata,
  queryLanguageForConnection,
} from '@couchbase-traces/common-utils/dist/dataLayer';
import { isBuilderSavedChartConfig } from '@couchbase-traces/common-utils/dist/guards';
import { UnknownVariableError } from '@couchbase-traces/common-utils/dist/macroErrors';
import { CodedQueryError } from '@couchbase-traces/common-utils/dist/query';
import type {
  ChartConfigWithDateRange,
  ChartVariable,
  MetricTable,
} from '@couchbase-traces/common-utils/dist/types';
import {
  DisplayType,
  SourceKind,
  UseTextIndex,
} from '@couchbase-traces/common-utils/dist/types';
import ms from 'ms';

import { getConnectionById } from '@/controllers/connection';
import { getSource } from '@/controllers/sources';
import type { McpErrorResult } from '@/mcp/utils/errors';
import {
  getErrorCategory,
  mcpServerError,
  mcpUserError,
} from '@/mcp/utils/errors';
import { assertMcpSliceForConnection } from '@/mcp/utils/mcpSlice';
import { MCP_TIMEOUT_GRACE_MS, MCP_TOOL_TIMEOUT_MS } from '@/mcp/utils/timeout';
import { newId } from '@/metadata/ids';
import { DataClient } from '@/query';
import {
  convertToInternalTileConfig,
  isConfigTile,
} from '@/routers/external-api/v2/utils/dashboards';
import { isQueryTimeoutError } from '@/tasks/checkAlerts/errors';
import {
  couchbaseConsumerMcpError,
  mcpSqlppDialectHint,
} from '@/utils/couchbaseConsumerErrors';
import { trimToolResponse } from '@/utils/trimToolResponse';
import type { ExternalDashboardTileWithId } from '@/utils/zod';
import { externalDashboardTileSchemaWithId } from '@/utils/zod';

import { runEventPatterns } from './runEventPatterns';
import {
  applyMetricSelectDefaults,
  type McpSelectItem,
  validateMetricSelectItems,
} from './schemas';
import { builderColumnsError, rawSqlColumnsError } from './unknownColumns';

// ─── Source body expression helpers ──────────────────────────────────────────

export interface SourceBodyFields {
  kind: string;
  spanNameExpression?: string;
  bodyExpression?: string;
  implicitColumnExpression?: string;
}

/**
 * Resolve the body column expression for pattern mining from a source.
 * Mirrors the web app's getEventBody() logic (packages/app/src/source.ts).
 */
export function resolveBodyExpression(
  source: SourceBodyFields,
): string | undefined {
  let expression: string | undefined;
  if (source.kind === SourceKind.Trace) {
    expression = source.spanNameExpression;
  } else if (source.kind === SourceKind.Log) {
    expression = source.bodyExpression ?? source.implicitColumnExpression;
  }
  if (!expression) return undefined;
  const multiExpr = splitAndTrimWithBracket(expression);
  return multiExpr.length === 1 ? expression : multiExpr[0];
}

/**
 * A bodyExpression made only of word characters, `.`, `'`, `:`, `[`, `]` and
 * `-`. No spaces, parentheses, commas or operators, so it cannot carry a
 * function call or a second condition.
 *
 * Accepts: `Body`, `SpanAttributes['http.url']`
 * Rejects: `Body) OR (1=1`, `lower(Body)`
 */
const SAFE_BODY_EXPR_CHARS = /^[\w.':[\]-]+$/;

/**
 * The column argument of JSONExtractString: an identifier (letters, digits,
 * `_`, `.`; not starting with a digit), optionally followed by one map key in
 * single quotes. The key may not contain `'` or `\`.
 *
 * Accepts: `Body`, `ResourceAttributes.service`, `LogAttributes['object']`
 * Rejects: `lower(Body)`, `Body'`, `LogAttributes['a'']`
 */
const COLUMN_OR_MAP_REF = /^[A-Za-z_][\w.]*$|^[A-Za-z_][\w.]*\['[^'\\]*'\]$/;

/**
 * One complete single-quoted SQL string. Inside the quotes, any character
 * other than `'` and `\`, a backslash escape (`\'`, `\\`), or a doubled
 * quote (`''`).
 *
 * Accepts: `'message'`, `'it\'s'`, `'it''s'`
 * Rejects: `message`, `'a' || 'b'`, `'m'' OR 1=1` (unterminated)
 */
const SQL_STRING_LITERAL = /^'([^'\\]|\\.|'')*'$/;

/**
 * A whole expression of the form `JSONExtractString(...)`. Captures the raw
 * argument list (which may span lines, hence the `s` flag) for
 * `normalizeBodyExpression` to split and validate argument by argument.
 */
const JSON_EXTRACT_STRING_CALL = /^JSONExtractString\((.*)\)$/s;

/**
 * Return a caller-supplied bodyExpression as SQL++ that is safe to embed, or
 * null when it is not allowed. Accepts a column or map reference, or
 * JSONExtractString(<column or map reference>, '<key>', ...), the form agents
 * and saved app configs use for JSON fields. That form is rebuilt from its
 * validated arguments as `TOSTRING(DECODE_JSON(col).`key`...)`, so nothing
 * else reaches the SQL and SQL++ never sees the ClickHouse function.
 */
export function normalizeBodyExpression(expression: string): string | null {
  const trimmed = expression.trim();
  if (SAFE_BODY_EXPR_CHARS.test(trimmed)) return mapRefToSqlpp(trimmed);
  const call = JSON_EXTRACT_STRING_CALL.exec(trimmed);
  if (!call) return null;
  const [column, ...keys] = splitAndTrimWithBracket(call[1]);
  if (
    column == null ||
    keys.length === 0 ||
    !COLUMN_OR_MAP_REF.test(column) ||
    !keys.every(k => SQL_STRING_LITERAL.test(k))
  ) {
    return null;
  }
  const names = keys.map(unquoteSqlString);
  if (names.some(n => n.includes('`'))) return null;
  const columnSql = mapRefToSqlpp(column);
  if (columnSql == null) return null;
  return `TOSTRING(${names.reduce(
    (expr, name) => `${expr}.${quoteIdent(name)}`,
    `DECODE_JSON(${columnSql})`,
  )})`;
}

/**
 * A SQL where that filters on the same bodyExpression it mines, with each
 * verbatim copy of that expression replaced by its SQL++ form. Agents are
 * told to repeat the expression (`LogAttributes['k'] != ''`,
 * `JSONExtractString(Body, 'k') != ''`), and SQL++ would read the bracket
 * form as NULL and reject the function. Only the exact text the caller gave
 * as bodyExpression is replaced; every other part of the where is untouched.
 */
export function whereWithBodyExpression(
  where: string | undefined,
  whereLanguage: 'lucene' | 'sql' | undefined,
  bodyExpression: string | undefined,
  bodyColumn: string,
): string | undefined {
  const original = bodyExpression?.trim();
  if (!where || whereLanguage !== 'sql' || !original) return where;
  if (original === bodyColumn) return where;
  return where.split(original).join(bodyColumn);
}

/**
 * SQL++ reads `m['k']` as an array subscript, which is NULL on an object, so
 * a ClickHouse map reference becomes field access `m.`k``. Other accepted
 * forms (a bare or dotted column) are already SQL++.
 */
function mapRefToSqlpp(ref: string): string | null {
  try {
    return rewriteMapSubscripts(ref);
  } catch {
    return null;
  }
}

/** The value of a literal accepted by SQL_STRING_LITERAL. */
function unquoteSqlString(literal: string): string {
  return literal
    .slice(1, -1)
    .replace(/''|\\(.)/g, (m, ch: string) => ch ?? "'");
}

// ─── Safety limits ───────────────────────────────────────────────────────────

export const MCP_QUERY_SCAN_CONSISTENCY = 'request_plus' as const;

/**
 * HTTP request timeout for MCP query-tool legacy store clients. Set above
 * max_execution_time so legacy store returns a clean timeout before the HTTP
 * connection is aborted.
 */
export const MCP_REQUEST_TIMEOUT = MCP_TOOL_TIMEOUT_MS + MCP_TIMEOUT_GRACE_MS;

/**
 * Options for every MCP DataClient. `queryTimeoutMs` is upstream's
 * `max_execution_time: 30` on each MCP query: the Query service stops the
 * statement at 30 s, before the HTTP request timeout aborts it.
 */
export const MCP_DATA_CLIENT_OPTIONS = {
  requestTimeout: MCP_REQUEST_TIMEOUT,
  queryTimeoutMs: MCP_TOOL_TIMEOUT_MS,
} as const;

// ─── Increase top-N cap hint ────────────────────────────────────────────────

/**
 * Group limit applied by the metric renderer when `aggFn:"increase"` is
 * combined with `groupBy`. Mirrors `INCREASE_MAX_NUM_GROUPS` in
 * `packages/common-utils/src/core/renderChartConfig.ts`. Surfaced to MCP
 * callers as a hint so they can reason about why high-cardinality groupBys
 * may be truncated.
 */
export const INCREASE_TOP_N_CAP = 20;

/**
 * Append a hint message onto a parsed tool response body. All hint
 * writers share `hints: string[]` so multiple advisories can coexist
 * (e.g. the increase top-N cap and the single-bucket collapse hint can
 * legitimately both apply to the same result).
 */
export function appendHint(parsed: Record<string, unknown>, hint: string) {
  const existing = Array.isArray(parsed.hints) ? parsed.hints : [];
  parsed.hints = [...existing, hint];
}

/**
 * Count the distinct groupBy combinations present in a result set.
 * Resolves each comma-separated groupBy segment against the row keys
 * (the renderer aliases group columns by their literal expression).
 * Returns null when no segment matches any row key — the caller should
 * treat that as "count unknown".
 */
function countDistinctGroups(
  data: Array<Record<string, unknown>>,
  groupBy: string,
): number | null {
  const segments = splitAndTrimWithBracket(groupBy);
  const sample = data[0];
  if (!sample || typeof sample !== 'object') return null;
  const resolvable = segments.filter(seg => seg in sample);
  if (resolvable.length === 0) return null;
  const seen = new Set<string>();
  for (const row of data) {
    const cols = new Map(Object.entries(row));
    seen.add(JSON.stringify(resolvable.map(seg => cols.get(seg))));
  }
  return seen.size;
}

/**
 * Mutates a successful tool result envelope in place to add a neutral
 * informational hint when the renderer's increase+groupBy top-N cap
 * likely applied. Safe to call unconditionally — does nothing for empty
 * results, error results, queries that don't combine `aggFn:"increase"`
 * with a non-empty `groupBy`, or results whose distinct group count is
 * below the cap (no truncation possible).
 */
export function annotateIncreaseTopNHint(
  result: { content?: { type: string; text?: string }[]; isError?: boolean },
  selectItems: ReadonlyArray<{ aggFn?: string }>,
  groupBy: string | undefined,
): void {
  if (result.isError) return;
  const first = result.content?.[0];
  if (first?.type !== 'text' || typeof first.text !== 'string') return;
  if (!groupBy || groupBy.trim() === '') return;
  if (!selectItems.some(s => s.aggFn === 'increase')) return;
  try {
    const parsed = JSON.parse(first.text);
    const data = parsed?.result?.data;
    if (!Array.isArray(data) || data.length === 0) return;
    // Only warn when the result actually carries enough distinct groups
    // to have hit the renderer cap. When the group column cannot be
    // resolved from the rows, skip the hint rather than crying wolf.
    const distinctGroups = countDistinctGroups(data, groupBy);
    if (distinctGroups === null || distinctGroups < INCREASE_TOP_N_CAP) return;
    appendHint(
      parsed,
      `aggFn:"increase" combined with groupBy is capped at the top ${INCREASE_TOP_N_CAP} ` +
        `groups by max bucket sum at the renderer layer. ` +
        `Results may not include every group present in the underlying data.`,
    );
    first.text = JSON.stringify(parsed, null, 2);
  } catch {
    // leave result unmodified on parse failure
  }
}

// ─── Where merging ───────────────────────────────────────────────────────────

export interface MergeWhereResult<T> {
  items: T[];
  /** Non-empty when items were skipped due to language mismatch. */
  warnings: string[];
}

/**
 * Merge a top-level `where` filter into each select item so it becomes part
 * of the per-item aggCondition. Table/line/number/pie display types don't have
 * a chart-level where — filtering is per-select-item.
 *
 * When the top-level and item-level languages differ, the item's own filter
 * takes precedence (we can't easily merge Lucene + SQL). A warning is returned
 * so callers can surface it in the response.
 */
export function mergeWhereIntoSelectItems<
  T extends {
    where?: string;
    whereLanguage?: 'lucene' | 'sql';
  },
>(
  items: T[],
  topWhere: string,
  topLang: 'lucene' | 'sql',
): MergeWhereResult<T> {
  if (!topWhere) return { items, warnings: [] };

  const warnings: string[] = [];

  const merged = items.map((item, idx) => {
    const itemWhere = item.where || '';
    const itemLang = item.whereLanguage || 'lucene';

    // If both languages match, combine with AND
    if (itemWhere && itemLang === topLang) {
      const combined = `(${topWhere}) AND (${itemWhere})`;
      return { ...item, where: combined, whereLanguage: topLang };
    }

    // If the item has no where, just use the top-level
    if (!itemWhere) {
      return { ...item, where: topWhere, whereLanguage: topLang };
    }

    // Languages differ — keep item's where unchanged (can't easily merge
    // Lucene + SQL). The item's own filter takes precedence.
    warnings.push(
      `select[${idx}]: top-level where (${topLang}) was NOT applied because this item uses whereLanguage:"${itemLang}". ` +
        `Set the item's whereLanguage to "${topLang}" or rewrite the top-level where in ${itemLang} to apply both filters.`,
    );
    return item;
  });

  return { items: merged, warnings };
}

// ─── Tile construction ───────────────────────────────────────────────────────

/**
 * Build a validated tile envelope for MCP tool execution.
 * Eliminates the repeated id/name/x/y/w/h boilerplate across tool handlers.
 */
export function buildTile(
  name: string,
  w: number,
  h: number,
  config: Record<string, unknown>,
): ExternalDashboardTileWithId {
  return externalDashboardTileSchemaWithId.parse({
    id: newId(),
    name,
    x: 0,
    y: 0,
    w,
    h,
    config,
  });
}

// ─── Time range ──────────────────────────────────────────────────────────────

export function parseTimeRange(
  startTime?: string,
  endTime?: string,
  defaultLookbackMs: number = ms('15m'),
): { error: string } | { startDate: Date; endDate: Date } {
  const endDate = endTime ? new Date(endTime) : new Date();
  const startDate = startTime
    ? new Date(startTime)
    : new Date(endDate.getTime() - defaultLookbackMs);
  if (isNaN(endDate.getTime()) || isNaN(startDate.getTime())) {
    return {
      error: 'Invalid startTime or endTime: must be valid ISO 8601 strings',
    };
  }
  if (startDate >= endDate) {
    return { error: 'endTime must be greater than startTime' };
  }
  return { startDate, endDate };
}

export function prepareMcpBuilderQuery(input: {
  startTime?: string;
  endTime?: string;
  select: unknown;
  where: string;
  whereLanguage: 'lucene' | 'sql';
}):
  | McpErrorResult
  | {
      startDate: Date;
      endDate: Date;
      select: McpSelectItem[];
      selectItems: McpSelectItem[];
      mergeWarnings: string[];
    } {
  const timeRange = parseTimeRange(input.startTime, input.endTime);
  if ('error' in timeRange) {
    return mcpUserError(timeRange.error);
  }
  const { startDate, endDate } = timeRange;

  const rawSelect = input.select as McpSelectItem[];
  const validation = validateMetricSelectItems(rawSelect);
  if (validation) return validation;

  const select = applyMetricSelectDefaults(rawSelect);
  const { items: selectItems, warnings: mergeWarnings } =
    mergeWhereIntoSelectItems(select, input.where, input.whereLanguage);

  return { startDate, endDate, select, selectItems, mergeWarnings };
}

export function finalizeMcpBuilderQueryResult(
  result: { content?: { type: string; text?: string }[]; isError?: boolean },
  mergeWarnings: string[],
  select: ReadonlyArray<{ aggFn?: string }>,
  groupBy: string | undefined,
): void {
  if (mergeWarnings.length > 0 && result.content?.[0]?.type === 'text') {
    try {
      const parsed = JSON.parse(result.content[0].text ?? '{}');
      parsed.warnings = mergeWarnings;
      result.content[0].text = JSON.stringify(parsed, null, 2);
    } catch {
      // leave result unmodified
    }
  }

  annotateIncreaseTopNHint(result, select, groupBy);
}

// ─── Result helpers ──────────────────────────────────────────────────────────

function isEmptyResult(result: unknown): boolean {
  if (result == null) return true;
  if (Array.isArray(result)) return result.length === 0;
  if (typeof result === 'object' && result !== null) {
    const obj = result as Record<string, unknown>;
    if (Array.isArray(obj.data) && obj.data.length === 0) return true;
    if (obj.rows != null && Number(obj.rows) === 0) return true;
  }
  return false;
}

function formatQueryResult(result: unknown, maxResponseChars?: number) {
  // Trimmed under its response key, so note paths read `result.data…`.
  const {
    data: { result: trimmedResult },
    isTrimmed,
    notes: trimNotes,
  } = trimToolResponse({ result }, maxResponseChars);
  const empty = isEmptyResult(result);
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(
          {
            result: trimmedResult,
            ...(isTrimmed
              ? {
                  note: 'Result was trimmed for context size. Narrow the time range or add filters to reduce data.',
                  trimNotes,
                }
              : {}),
            ...(empty
              ? {
                  hints: [
                    'No data found in the queried time range. Try setting startTime to a wider window (e.g. 24 hours ago) or check that filters match existing data.',
                  ],
                }
              : {}),
          },
          null,
          2,
        ),
      },
    ],
  };
}

// ─── Source-kind / select-shape guardrail ────────────────────────────────────

type SelectItemForKindCheck = { metricType?: unknown };

/**
 * Reject builder-config queries where the select items' metric annotations
 * don't match the source kind:
 *   - Non-metric source with any select item carrying `metricType` would
 *     fall through to SQL generation that references the metric `Value`
 *     column and fail with a cryptic query error.
 *   - Metric source with no select item carrying `metricType` would also
 *     reach the renderer in a broken state.
 *
 * Catching both up-front gives the agent a clear next action that mirrors
 * the wording on `clickstack_list_metrics` / `clickstack_describe_metric`.
 *
 * Returns an error envelope on mismatch, or `null` when the select shape
 * is consistent with the source kind (or the select is a raw string that
 * the caller already parsed by hand).
 */
export function assertSourceKindMatchesSelect(
  source: { kind: string },
  select: unknown,
): McpErrorResult | null {
  // Raw-string select (rare on the builder path) — the renderer handles
  // it; no metric annotations to inspect.
  if (typeof select === 'string') return null;
  if (!Array.isArray(select)) return null;

  const metricItemCount = (select as SelectItemForKindCheck[]).filter(
    item =>
      typeof item === 'object' &&
      item !== null &&
      typeof item.metricType === 'string' &&
      item.metricType.length > 0,
  ).length;

  const isMetricSource = source.kind === SourceKind.Metric;

  if (isMetricSource && metricItemCount === 0) {
    return mcpUserError(
      'Source kind is "metric", but no select item specifies metricType + metricName. ' +
        'Each select item on a metric source must set metricType ("gauge" | "sum" | "histogram" | "exponential histogram") ' +
        'and metricName (e.g. metricName:"system.cpu.utilization"). Call ' +
        'cbt_describe_source or cbt_list_metrics to discover available metric names.',
    );
  }

  if (!isMetricSource && metricItemCount > 0) {
    return mcpUserError(
      `Source kind is "${source.kind}", not metric — but ${metricItemCount} select item(s) ` +
        'set metricType. metricType + metricName only work on metric sources. ' +
        'Drop the metric fields to query this source, or call cbt_list_sources to find a ' +
        'source whose kind is "metric".',
    );
  }

  return null;
}

// ─── Tile execution ──────────────────────────────────────────────────────────

export async function mcpQueryErrorResult(
  e: unknown,
  context?:
    | string
    | {
        prefix?: string;
        suffix?: string;
        rawSql?: boolean;
        connectionId?: string;
      },
): Promise<McpErrorResult> {
  const mapped = couchbaseConsumerMcpError(e);
  if (mapped) {
    // The Couchbase mapping keeps only the first message line; the raw SQL
    // table hint still applies (a missing keyspace names the caller's FROM).
    const rawSql = typeof context === 'object' && context?.rawSql;
    const hint =
      rawSql && e instanceof Error
        ? errorHint(e.message, e, { rawSql: true })
        : null;
    if (!hint) return mapped;
    const text = `${mapped.content[0].text}\n\nHINT: ${hint}`;
    return getErrorCategory(mapped) === 'server'
      ? mcpServerError(text)
      : mcpUserError(text);
  }

  const connId =
    typeof context === 'object' && context?.connectionId
      ? context.connectionId
      : undefined;
  let suffix = typeof context === 'object' ? context.suffix : undefined;
  if (connId) {
    const lang = await queryLanguageForConnection(connId);
    const dialectHint = mcpSqlppDialectHint(e, lang);
    if (dialectHint) {
      suffix = suffix ? `${suffix} ${dialectHint}` : dialectHint;
    }
  }

  return queryErrorResult(e, {
    ...(typeof context === 'string' ? { prefix: context } : context),
    suffix,
  });
}

export async function runConfigTile(
  teamId: string,
  tile: ExternalDashboardTileWithId,
  startDate: Date,
  endDate: Date,
  options?: {
    maxResults?: number;
    granularity?: string;
    abortSignal?: AbortSignal;
    /** Dashboard variables and their selected values. Omitted when not in a dashboard context. */
    variables?: ChartVariable[];
    /** Serialized size the result is trimmed to. Defaults to trimToolResponse's limit. */
    maxResponseChars?: number;
    /** Post-aggregation SQL HAVING condition for builder tiles (MCP table tool). */
    having?: string;
    /** SQL LIMIT for builder tiles that aren't searches (MCP table tool). */
    limit?: number;
    /** Source lookup for raw SQL tiles, so a batch can share one per-call cache. */
    lookupSource?: (sourceId: string) => ReturnType<typeof getSource>;
  },
) {
  if (!isConfigTile(tile)) {
    return mcpUserError('Invalid tile: config field missing');
  }

  const internalTile = convertToInternalTileConfig(tile);
  const savedConfig = internalTile.config;

  if (isBuilderSavedChartConfig(savedConfig)) {
    const builderConfig = savedConfig;

    if (
      !builderConfig.source ||
      builderConfig.displayType === DisplayType.Markdown
    ) {
      return {
        content: [
          {
            type: 'text' as const,
            text: 'Markdown tile: no query to execute.',
          },
        ],
      };
    }

    // Event-patterns tiles need the Drain pattern-mining pipeline, not the
    // generic chart-config SQL renderer. Delegate to the same function the
    // standalone clickstack_event_patterns tool uses.
    if (builderConfig.displayType === DisplayType.EventPatterns) {
      const selectStr =
        typeof builderConfig.select === 'string' ? builderConfig.select : '';
      return runEventPatterns(
        teamId,
        builderConfig.source,
        startDate,
        endDate,
        {
          where: builderConfig.where ?? '',
          whereLanguage:
            (builderConfig.whereLanguage as 'lucene' | 'sql') ?? 'lucene',
          bodyExpression: selectStr || undefined,
          variables: options?.variables,
          // Forward the batch deadline's abort signal so an event-patterns
          // tile that overruns is cancelled server-side alongside the generic
          // chart-config path, rather than escaping cancellation and letting
          // later tiles exceed the concurrency limit.
          abortSignal: options?.abortSignal,
        },
      );
    }

    const source = await getSource(teamId, builderConfig.source);
    if (!source) {
      return mcpUserError(
        `Source not found: ${builderConfig.source}. Call cbt_list_sources to discover available source IDs.`,
      );
    }

    // Reject metric-style select against a non-metric source (and vice
    // versa) before the renderer composes SQL against the wrong table.
    const kindMismatch = assertSourceKindMatchesSelect(
      source,
      builderConfig.select,
    );
    if (kindMismatch) return kindMismatch;

    const connection = await getConnectionById(
      teamId,
      source.connection.toString(),
      true,
    );
    if (!connection) {
      return mcpUserError(
        `Connection not found for source: ${builderConfig.source}`,
      );
    }

    const sliceErr = await assertMcpSliceForConnection(
      source.connection.toString(),
    );
    if (sliceErr) return sliceErr;

    const dataClient = new DataClient(MCP_DATA_CLIENT_OPTIONS);

    const isSearch = builderConfig.displayType === DisplayType.Search;
    const isMetricSource = source.kind === SourceKind.Metric;
    const defaultTableSelect =
      'defaultTableSelectExpression' in source
        ? source.defaultTableSelectExpression
        : undefined;
    const implicitColumn =
      'implicitColumnExpression' in source
        ? source.implicitColumnExpression
        : undefined;
    const useTextIndexForImplicitColumn =
      'useTextIndexForImplicitColumn' in source
        ? source.useTextIndexForImplicitColumn
        : undefined;
    const searchOverrides = isSearch
      ? {
          select: builderConfig.select || defaultTableSelect || '*',
          groupBy: undefined,
          granularity: undefined,
          orderBy: [
            {
              ordering: 'DESC' as const,
              valueExpression: getFirstTimestampValueExpression(
                source.timestampValueExpression,
              ),
            },
          ],
          limit: { limit: options?.maxResults ?? 50, offset: 0 },
        }
      : {};

    // Metric sources need three adjustments before the renderer can
    // translate the query:
    //   1. `from.tableName` is blank — the renderer picks the correct
    //      per-kind source table from `metricTables` at render time.
    //   2. `metricTables` must be threaded onto the chart config (mirrors
    //      packages/api/src/routers/external-api/v2/charts.ts:261-267).
    //   3. Each select item's `valueExpression` defaults to "Value" (the
    //      metric value column) when missing — agents normally omit it.
    const metricSelectOverrides =
      isMetricSource && Array.isArray(builderConfig.select)
        ? {
            select: builderConfig.select.map(item =>
              typeof item === 'string'
                ? item
                : {
                    ...item,
                    valueExpression: item.valueExpression ?? 'Value',
                  },
            ),
          }
        : {};

    // Re-inject granularity for time charts. The MCP tool input carries
    // it, but buildTile parses through externalDashboardTileSchemaWithId,
    // whose line/stacked_bar schemas don't declare `granularity`, so Zod
    // strips it. Without this the renderer's `granularity != null` guard
    // fails and no __cbt_time_bucket is emitted — every timeseries call
    // collapses to one row per group. Default to "auto" so the renderer
    // picks a bucket, mirroring the REST charts path
    // (packages/api/src/routers/external-api/v2/charts.ts:289).
    // Series heatmaps bucket by time like line charts; distribution heatmaps
    // compute their own buckets. Search tiles intentionally have no
    // granularity (handled above).
    const isSeriesHeatmap =
      builderConfig.displayType === DisplayType.Heatmap &&
      getHeatmapMode(builderConfig) === 'series';
    const granularityOverride =
      !isSearch &&
      (isTimeSeriesDisplayType(builderConfig.displayType) || isSeriesHeatmap)
        ? { granularity: options?.granularity ?? 'auto' }
        : {};

    // having/limit come from the MCP table tool's own inputs, not from the
    // tile, so dashboard tiles and the app keep their current behaviour.
    const tableToolOverrides = isSearch
      ? {}
      : {
          ...(options?.having
            ? { having: options.having, havingLanguage: 'sql' as const }
            : {}),
          ...(options?.limit
            ? { limit: { limit: options.limit, offset: 0 } }
            : {}),
        };

    const chartConfig = {
      ...builderConfig,
      ...searchOverrides,
      ...tableToolOverrides,
      ...metricSelectOverrides,
      ...granularityOverride,
      from: {
        databaseName: source.from.databaseName,
        ...(source.from.scopeName != null
          ? { scopeName: source.from.scopeName }
          : {}),
        tableName: isMetricSource ? '' : source.from.tableName,
      },
      ...(isMetricSource && {
        metricTables: source.metricTables,
      }),
      connection: source.connection.toString(),
      timestampValueExpression: source.timestampValueExpression,
      implicitColumnExpression: implicitColumn,
      useTextIndexForImplicitColumn,
      dateRange: [startDate, endDate] as [Date, Date],
      variables: options?.variables,
    } satisfies ChartConfigWithDateRange;

    // Apply seriesLimit as LIMIT to categorical charts (pie/bar)
    const isCategorical =
      builderConfig.displayType === DisplayType.Pie ||
      builderConfig.displayType === DisplayType.Bar;
    const renderConfig = isCategorical
      ? convertToCategoricalChartConfig(chartConfig)
      : chartConfig;

    const metadata = getMetadata(dataClient);
    if (!isMetricSource) {
      const columnsErr = await builderColumnsError(
        metadata,
        {
          connectionId: source.connection.toString(),
          databaseName: source.from.databaseName,
          scopeName: source.from.scopeName,
          tableName: source.from.tableName,
        },
        builderConfig,
      );
      if (columnsErr) return queryErrorResult(columnsErr);
    }
    try {
      const result = await dataClient.queryChartConfig({
        config: renderConfig,
        metadata,
        querySettings: source.querySettings,
        opts: {
          abort_signal: options?.abortSignal,
        },
      });
      return formatQueryResult(result, options?.maxResponseChars);
    } catch (e) {
      return mcpQueryErrorResult(e, {
        connectionId: source.connection.toString(),
      });
    }
  }

  // Raw SQL tile — hydrate source fields for macro support ($__sourceTable, $__filters)
  let sourceFields: {
    from?: { databaseName: string; scopeName?: string; tableName: string };
    implicitColumnExpression?: string;
    useTextIndexForImplicitColumn?: UseTextIndex;
    metricTables?: MetricTable;
  } = {};
  if (savedConfig.source) {
    const source = await (options?.lookupSource
      ? options.lookupSource(savedConfig.source)
      : getSource(teamId, savedConfig.source));
    if (source) {
      sourceFields = {
        from: source.from,
        implicitColumnExpression:
          'implicitColumnExpression' in source
            ? source.implicitColumnExpression
            : undefined,
        useTextIndexForImplicitColumn:
          'useTextIndexForImplicitColumn' in source
            ? source.useTextIndexForImplicitColumn
            : undefined,
        metricTables:
          source.kind === SourceKind.Metric ? source.metricTables : undefined,
      };
    }
  }

  const connection = await getConnectionById(
    teamId,
    savedConfig.connection,
    true,
  );
  if (!connection) {
    return mcpUserError(
      `Connection not found: ${savedConfig.connection}. Call cbt_list_sources to discover available connection IDs.`,
    );
  }

  const sliceErr = await assertMcpSliceForConnection(savedConfig.connection);
  if (sliceErr) return sliceErr;

  const dataClient = new DataClient(MCP_DATA_CLIENT_OPTIONS);

  const chartConfig = {
    ...savedConfig,
    ...sourceFields,
    dateRange: [startDate, endDate] as [Date, Date],
    variables: options?.variables,
  } satisfies ChartConfigWithDateRange;

  const metadata = getMetadata(dataClient);
  const columnsErr = await rawSqlColumnsError(
    metadata,
    savedConfig.sqlTemplate,
    savedConfig.connection,
    sourceFields.from,
  );
  if (columnsErr) return queryErrorResult(columnsErr, { rawSql: true });
  try {
    const result = await dataClient.queryChartConfig({
      config: chartConfig,
      metadata,
      querySettings: undefined,
      opts: {
        abort_signal: options?.abortSignal,
      },
    });
    return formatQueryResult(result, options?.maxResponseChars);
  } catch (e) {
    return mcpQueryErrorResult(e, {
      rawSql: true,
      connectionId: savedConfig.connection,
    });
  }
}

// ─── Error hints ─────────────────────────────────────────────────────────────

/**
 * query server-side error types that indicate an infrastructure problem
 * rather than a user query issue. These appear in `QueryError.type` when
 * the query server itself reports a connection/network failure (e.g. to
 * a replica or Zookeeper).
 */
const SERVER_CH_ERROR_TYPES = new Set([
  'NETWORK_ERROR',
  'SOCKET_TIMEOUT',
  'POCO_EXCEPTION',
  'ALL_CONNECTION_TRIES_FAILED',
  // A query hitting max_execution_time is a resource failure, not a user
  // mistake; the `user` default hid these in error views.
  'TIMEOUT_EXCEEDED',
]);

/**
 * Node.js system error codes that indicate a TCP-level connection failure.
 * These appear on plain `Error` objects thrown by the query HTTP client
 * when the server is unreachable — the client never gets an HTTP response,
 * so no `QueryError` is constructed.
 */
const SERVER_NODE_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'ETIMEDOUT',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
]);

/**
 * Check whether an error is a QueryError, using both `instanceof`
 * and a constructor-name fallback. The fallback handles the case where
 * multiple copies of `the previous client-common package` are installed (e.g.
 * the root workspace uses one version while `common-utils` bundles
 * another). In that scenario, `instanceof` fails because the class
 * identities are different even though the shapes are identical.
 */
function isQueryError(err: unknown): err is CodedQueryError {
  if (err instanceof CodedQueryError) return true;
  if (
    err instanceof Error &&
    err.constructor?.name === 'CodedQueryError' &&
    'type' in err &&
    typeof (err as Record<string, unknown>).type === 'string'
  ) {
    return true;
  }
  return false;
}

/**
 * Extract the query error `type` from an error, walking `.cause` to
 * find the original `QueryError` from `the previous client-common package`.
 *
 * Uses `instanceof` with a constructor-name fallback to handle duplicate
 * package installations across the monorepo (see `isQueryError`).
 *
 * @internal Exported for testing only.
 */
export function getQueryErrorType(e: unknown): string | undefined {
  if (!(e instanceof Error)) return undefined;
  // QueryError wraps the original QueryError as .cause
  if (isQueryError(e.cause)) {
    return e.cause.type;
  }
  // Direct QueryError (has .type on itself)
  if (isQueryError(e)) {
    return e.type;
  }
  return undefined;
}

/**
 * Check whether an error represents a system-level infrastructure failure
 * rather than a user query issue. Covers both query server-side error
 * types (e.g. NETWORK_ERROR) and Node.js TCP-level errors (e.g. ECONNREFUSED)
 * which the client throws as plain `Error` objects.
 *
 * @internal Exported for testing only.
 */
export function isServerError(e: unknown): boolean {
  // Walk the full cause chain checking for both query server-side
  // error types and Node.js TCP-level errors at every depth. This
  // ensures a QueryError with NETWORK_ERROR nested at arbitrary
  // depth is caught, not just at depth 0-1.
  let current: unknown = e;
  const seen = new Set<unknown>(); // guard against circular .cause
  while (current instanceof Error) {
    if (seen.has(current)) break;
    seen.add(current);

    // query server-side error type at this level
    if (isQueryError(current)) {
      if (current.type && SERVER_CH_ERROR_TYPES.has(current.type)) return true;
    }
    // Also check .cause for a direct QueryError (the common
    // QueryError -> QueryError pattern)
    if (isQueryError(current.cause)) {
      if (current.cause.type && SERVER_CH_ERROR_TYPES.has(current.cause.type))
        return true;
    }

    // Node.js TCP/socket-level error
    if (hasNodeErrorCode(current, SERVER_NODE_ERROR_CODES)) return true;
    // AggregateError.errors may hold the real TCP error
    if (
      current instanceof AggregateError &&
      current.errors.some(inner =>
        hasNodeErrorCode(inner, SERVER_NODE_ERROR_CODES),
      )
    ) {
      return true;
    }
    current = current.cause;
  }

  return false;
}

/** Type-safe check for a Node.js system error code on an unknown value. */
function hasNodeErrorCode(val: unknown, codes: ReadonlySet<string>): boolean {
  if (!(val instanceof Error)) return false;
  const code =
    'code' in val && typeof val.code === 'string' ? val.code : undefined;
  return code != null && codes.has(code);
}

/**
 * Decorate raw query error messages with actionable guidance before
 * they reach the agent. Some legacy store errors are unhelpful in isolation —
 * e.g. "Cannot convert string '...Z' to type DateTime64(9)" leaves the agent
 * guessing about the right format. Catch common patterns and append a hint.
 *
 * SQL query errors are classified as user errors by default since the
 * user/agent wrote the query that failed. Only infrastructure-level errors
 * (network, socket, connection failures) are classified as server errors.
 *
 * @param e        The caught error.
 * @param context  Optional message context. `prefix` is prepended (e.g.
 *                 "Failed to sample rows") and `suffix` is appended (e.g.
 *                 guidance about valid input). The categorization is derived
 *                 from the underlying query error type regardless of the
 *                 surrounding context.
 */
export function queryErrorResult(
  e: unknown,
  context?: string | { prefix?: string; suffix?: string; rawSql?: boolean },
): McpErrorResult {
  const { prefix, suffix, rawSql } =
    typeof context === 'string'
      ? { prefix: context, suffix: undefined, rawSql: undefined }
      : (context ?? {});

  // Prefer .message, but fall back to .cause.message when the wrapper
  // (e.g. QueryError from common-utils) has an empty message
  // and the real error details are in the cause chain.
  const raw =
    e instanceof Error
      ? e.message ||
        (e.cause instanceof Error ? e.cause.message : '') ||
        String(e)
      : String(e);
  const hint = errorHint(raw, e, { rawSql });
  const base = hint ? `${raw}\n\nHINT: ${hint}` : raw;
  const text = `${prefix ? `${prefix}: ` : ''}${base}${suffix ? ` ${suffix}` : ''}`;

  // Default to a user error — the user wrote the query that failed.
  // Only promote to a server error for known infrastructure error types
  // (query server-side errors or TCP-level connection failures).
  return isServerError(e) ? mcpServerError(text) : mcpUserError(text);
}

/** Walk the cause chain looking for an error of the given class. */
function findCause<T>(
  error: unknown,
  is: (e: unknown) => e is T,
  depth = 5,
): T | undefined {
  let current = error;
  for (let i = 0; i <= depth; i++) {
    if (is(current)) return current;
    if (!(current instanceof Error)) return undefined;
    current = current.cause;
  }
  return undefined;
}

const SOCKET_TIMEOUT_CODES: ReadonlySet<string> = new Set(['ETIMEDOUT']);

/**
 * True when a query ran out of time: legacy store's max_execution_time or the
 * client request timeout. A socket ETIMEDOUT is excluded because legacy store
 * was unreachable, so narrowing the query won't help.
 */
export function isQueryOutOfTime(e: unknown): boolean {
  const socketTimeout = findCause(e, (c): c is Error =>
    hasNodeErrorCode(c, SOCKET_TIMEOUT_CODES),
  );
  return !socketTimeout && isQueryTimeoutError(e);
}

/** @internal Exported for testing only. */
export function errorHint(
  msg: string,
  error?: unknown,
  options?: { rawSql?: boolean },
): string | null {
  const unknownVariableError = findCause(
    error,
    (e): e is UnknownVariableError => e instanceof UnknownVariableError,
  );
  if (unknownVariableError) {
    return (
      "A variable exists only when one of the dashboard's filters sets " +
      'isVariableEnabled. Call cbt_get_dashboard to see the declared ' +
      'filters and the names they can be referenced by.'
    );
  }
  if (
    /Cannot (convert|parse) string .* (to|as) (type )?DateTime64/i.test(msg)
  ) {
    return (
      "Wrap ISO timestamps with `parseDateTime64BestEffort('YYYY-MM-DDTHH:MM:SSZ')` — " +
      'this works for both DateTime and DateTime64 columns. For the sql tool, prefer ' +
      '`$__timeFilter(Timestamp)` which handles casting automatically. ' +
      'Bare ISO 8601 strings will NOT auto-cast to DateTime/DateTime64.'
    );
  }
  if (/Syntax error.*\bAS\b/.test(msg)) {
    return (
      'Quote the alias if it contains reserved words or special chars: ' +
      '`expr AS "alias"`. The MCP builder tools accept `alias` as a ' +
      'separate field on each select entry — use that to avoid SQL-quoting ' +
      'headaches.'
    );
  }
  if (
    /response length exceeds the maximum allowed size of V8 String/i.test(msg)
  ) {
    return (
      'Add a LIMIT, narrow the time range, or use a smaller granularity. ' +
      'The result row count is too large to serialize back to the agent.'
    );
  }
  // Match only real timeouts. A bare `max_execution_time` substring would also
  // hijack SETTING_CONSTRAINT_VIOLATION / readonly errors ("Setting
  // max_execution_time shouldn't be greater than…"), which need a different fix.
  if (
    /TIMEOUT_EXCEEDED|Timeout exceeded/i.test(msg) ||
    isQueryOutOfTime(error)
  ) {
    return (
      'The query exceeded its execution-time limit. Narrow the time range so ' +
      'the query scans fewer documents, add filters to reduce the rows scanned, ' +
      'or lower the requested LIMIT.'
    );
  }
  if (/TOO_MANY_ROWS_OR_BYTES|RESULT_IS_TOO_LARGE/i.test(msg)) {
    return (
      'The query returned too many rows. ' +
      'Add a LIMIT, narrow the time range, or add filters to reduce the result set.'
    );
  }
  // Checked before unknown identifiers: "Unknown table expression identifier"
  // names a table, so describe_source's column list would not help. Only raw
  // SQL names its own table; source-based tools would be sent back to the
  // same source table that just failed.
  if (
    options?.rawSql &&
    /Unknown table expression identifier|(Table|Database) \S+ does not exist|UNKNOWN_(TABLE|DATABASE)|Keyspace not found|No bucket named|Ambiguous reference to field/.test(
      msg,
    )
  ) {
    return (
      'Use the `table` of a source from cbt_list_sources. In SQL++ a ' +
      '`table` of db.name is the keyspace `db`.`default`.`name` (bucket, ' +
      'scope, collection); a bare name is read as a bucket, and db.name as ' +
      'a field path.'
    );
  }
  if (
    /Unknown (expression|identifier)|UNKNOWN_IDENTIFIER|Missing columns/i.test(
      msg,
    )
  ) {
    return (
      'Call cbt_describe_source to discover available columns and ' +
      'map attribute keys before retrying.'
    );
  }
  if (/SETTING_CONSTRAINT_VIOLATION|shouldn't be greater than/i.test(msg)) {
    return (
      'This connection has a profile that restricts one or more ' +
      'settings to a value lower than requested. This is a server-side ' +
      'constraint — the query cannot override it. Try running the query ' +
      'without the constrained setting, or contact the connection administrator.'
    );
  }
  return null;
}
