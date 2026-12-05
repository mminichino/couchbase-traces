import { isNonEmptyWhereExpr } from '@/core/chartConfig';
import {
  COLUMNS_CACHE_TTL_MS,
  defaultFieldMetadataDateRange,
  type Field,
  type KeyValues,
  MetadataCache,
  type MetricNames,
  type TableMetadata,
} from '@/core/metadata';
import { parseServerVersion, type ServerVersion } from '@/core/serverVersion';
import { unwrapRawRow } from '@/couchbase/rawRow';
import { type FilterState, filterStateToPredicate } from '@/filters';
import { columnTypeToJSType, JSDataType } from '@/query/columnTypes';
import type { ColumnMeta } from '@/query/types';
import {
  applyFieldPolicyToDocument,
  type FieldPolicy,
  getMapAccessMode,
  grantAllowsLeafField,
  isFieldQueryAllowed,
} from '@/rbac/fieldPolicy';
import {
  isRestrictedSecurityContext,
  type SecurityContext,
} from '@/rbac/securityContext';
import { assertSqlExpressionFieldsAllowed } from '@/rbac/sqlClausePolicy';
import type { Filter, UseTextIndex } from '@/types';

import {
  CouchbaseQueryError,
  isAccessDeniedError,
  isEmptyInferError,
} from './errors';
import { facetKeyValuePath } from './facetKey';
import { type InferredField, inferredToColumnType, parseInfer } from './infer';
import { rewriteSqlFragment } from './mapAccess';
import {
  inferStatement,
  keyspaceList,
  mapKeys,
  metricNames,
  sampledValues,
  validateStatement,
  versionStatement,
} from './metadataSql';
import { declaredColumns } from './otelSchema';
import { renderWhereCouchbase } from './render/where';
import { type SqlPP, sqlpp } from './sqlpp';
import type { TimeFormat } from './time';
import type { DataClient, Keyspace, RemoteMetadataClient } from './types';

function hasRemoteMetadata(
  client: DataClient,
): client is DataClient &
  RemoteMetadataClient & { shouldUseRemoteMetadata?: () => boolean } {
  return (
    'metadataRequest' in client && typeof client.metadataRequest === 'function'
  );
}

function asRemoteMetadataClient(
  client: DataClient,
): RemoteMetadataClient | null {
  if (
    hasRemoteMetadata(client) &&
    client.shouldUseRemoteMetadata?.() !== false
  ) {
    return client;
  }
  return null;
}

function hasMetadataCacheScope(
  client: DataClient,
): client is DataClient & { metadataCacheScope: () => string } {
  return (
    'metadataCacheScope' in client &&
    typeof client.metadataCacheScope === 'function'
  );
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

function toStringArray(val: unknown): string[] {
  return Array.isArray(val) ? val.map(String) : [];
}

function toKeyValuesArray(val: unknown): KeyValues[] {
  if (!Array.isArray(val)) return [];
  const out: KeyValues[] = [];
  for (const item of val) {
    if (!isRecord(item) || typeof item.key !== 'string') continue;
    const rawArr = Array.isArray(item.value) ? item.value : [];
    if (rawArr.every((v): v is number => typeof v === 'number')) {
      out.push({ key: item.key, value: rawArr });
    } else {
      out.push({ key: item.key, value: rawArr.map(String) });
    }
  }
  return out;
}

function toInferredFields(val: unknown): InferredField[] {
  if (!Array.isArray(val)) return [];
  const out: InferredField[] = [];
  for (const item of val) {
    if (!isRecord(item)) continue;
    out.push({
      path: toStringArray(item.path),
      types: toStringArray(item.types),
      samples: Array.isArray(item.samples) ? item.samples : [],
      percent: typeof item.percent === 'number' ? item.percent : 0,
    });
  }
  return out;
}

/** How long an empty column list (empty or unreadable collection) is cached. */
export const EMPTY_COLUMNS_CACHE_TTL_MS = 10_000;

const EMPTY_COLUMN = {
  codec_expression: '',
  comment: '',
  default_expression: '',
  default_type: '',
  ttl_expression: '',
};

type Tc = {
  connectionId: string;
  databaseName: string;
  tableName: string;
  scopeName?: string;
};

function declaredColumnTypes(collection: string): Map<string, string> {
  return new Map(
    (declaredColumns(collection) ?? []).map(c => [c.name, c.type]),
  );
}

/**
 * INFER sees only "string". Upstream's OTel tables declare some string
 * columns LowCardinality, and the search sidebar lists those (SeverityText,
 * ServiceName, ...) without "More filters", so a declared LowCardinality type
 * replaces an inferred plain String. Other inferred types are kept.
 */
function withDeclaredStringType(
  inferred: string,
  declared: string | undefined,
): string {
  if (declared !== 'LowCardinality(String)') return inferred;
  if (inferred === 'String') return declared;
  if (inferred === 'Nullable(String)')
    return 'LowCardinality(Nullable(String))';
  return inferred;
}

function filterInferredFields(
  fields: InferredField[],
  sec: SecurityContext | undefined,
): InferredField[] {
  if (!sec || (sec.unrestrictedRows && sec.unrestrictedFields)) {
    return fields;
  }
  const policy: FieldPolicy = sec.fieldPolicy;
  return fields
    .filter(f => {
      if (policy.unrestricted) return true;
      const cleanPath = f.path.filter(seg => seg !== '[]');
      if (cleanPath.length === 0) return false;
      if (cleanPath.length === 1) {
        const root = cleanPath[0]!;
        return (
          policy.alwaysAllowed.has(root) ||
          isFieldQueryAllowed(policy, root) ||
          getMapAccessMode(policy, root) !== 'none'
        );
      }
      const joined = cleanPath.join('.');
      return (
        policy.alwaysAllowed.has(joined) ||
        policy.grants.some(g => grantAllowsLeafField(g, joined))
      );
    })
    .map(f => (sec.unrestrictedRows ? f : { ...f, samples: [] }));
}

export type MetadataSecurityResolver =
  | SecurityContext
  | ((
      tc: Tc,
    ) => Promise<SecurityContext | undefined> | SecurityContext | undefined);

export class Metadata {
  private readonly resolvingSecurityKeys = new Set<string>();

  constructor(
    private readonly client: DataClient,
    private readonly cache: MetadataCache,
    private readonly opts?: {
      sampleSize?: number;
      defaultLookback?: [Date, Date];
      securityContext?: MetadataSecurityResolver;
    },
  ) {}

  private async securityOf(args: Tc): Promise<SecurityContext | undefined> {
    const resolver = this.opts?.securityContext;
    if (!resolver) return undefined;
    if (typeof resolver !== 'function') return resolver;
    const guardKey = `${args.connectionId}:${args.databaseName}:${args.scopeName ?? 'default'}:${args.tableName}`;
    if (this.resolvingSecurityKeys.has(guardKey)) {
      return undefined;
    }
    this.resolvingSecurityKeys.add(guardKey);
    try {
      return await resolver(args);
    } finally {
      this.resolvingSecurityKeys.delete(guardKey);
    }
  }

  getQuerySettings(): Record<string, unknown> {
    return this.cache.get('cb:settings') ?? {};
  }

  setQuerySettings(settings: Record<string, unknown>): void {
    const current = this.getQuerySettings();
    this.cache.set('cb:settings', { ...current, ...settings });
  }

  async getColumns(args: Tc): Promise<ColumnMeta[]> {
    const sec = await this.securityOf(args);
    const key = this.key(args, 'columns', sec);
    let fetched = false;
    const columns = await this.cache.getOrFetch(
      key,
      async () => {
        fetched = true;
        const fields = await this.inferFields(args, sec);
        const declared = declaredColumnTypes(args.tableName);
        return fields
          .filter(f => f.path.length === 1)
          .map(f => ({
            ...EMPTY_COLUMN,
            name: f.path[0],
            type: withDeclaredStringType(
              inferredToColumnType(f, fields),
              declared.get(f.path[0]),
            ),
          }));
      },
      { ttlMs: COLUMNS_CACHE_TTL_MS },
    );
    // An empty collection may be filling up; keep "no columns" briefly so its
    // first documents show up without waiting out the full column TTL.
    if (fetched && columns.length === 0) {
      this.cache.set(key, columns, EMPTY_COLUMNS_CACHE_TTL_MS);
    }
    return columns;
  }

  async getColumn(args: Tc & { column: string; matchLowercase?: boolean }) {
    const columns = await this.getColumns(args);
    return columns.find(c =>
      args.matchLowercase
        ? c.name.toLowerCase() === args.column.toLowerCase()
        : c.name === args.column,
    );
  }

  async getMapKeys(
    args: Tc & {
      column: string;
      maxKeys?: number;
      dateRange?: [Date, Date];
      timestampValueExpression?: string;
    },
  ) {
    const remote = asRemoteMetadataClient(this.client);
    if (remote) {
      return toStringArray(await remote.metadataRequest('mapKeys', args));
    }
    const sec = await this.securityOf(args);
    if (sec && !sec.fieldPolicy.unrestricted) {
      if (getMapAccessMode(sec.fieldPolicy, args.column) === 'none') {
        return [];
      }
    }
    const max = args.maxKeys ?? 1000;
    const { from, to, ts, format } = await this.time(args);
    const q = mapKeys(
      keyspaceOf(args),
      args.column,
      ts,
      format,
      from,
      to,
      this.rowSample(),
      max,
      sec?.rowPredicate ?? undefined,
    );
    const rows = await this.rows(args, q);
    const discovered = rows.map(row => String(raw(row))).filter(Boolean);
    if (sec && !sec.fieldPolicy.unrestricted) {
      return discovered.filter(key => {
        const subPath = `${args.column}.${key}`;
        return (
          sec.fieldPolicy.alwaysAllowed.has(subPath) ||
          sec.fieldPolicy.grants.some(g => grantAllowsLeafField(g, subPath))
        );
      });
    }
    return discovered;
  }

  async getMapValues(
    args: Tc & {
      column: string;
      key?: string;
      maxValues?: number;
      dateRange?: [Date, Date];
      timestampValueExpression?: string;
    },
  ): Promise<string[]> {
    const remote = asRemoteMetadataClient(this.client);
    if (remote) {
      return toStringArray(await remote.metadataRequest('mapValues', args));
    }
    const sec = await this.securityOf(args);
    if (sec && !sec.fieldPolicy.unrestricted) {
      const targetPath = args.key ? `${args.column}.${args.key}` : args.column;
      if (!isFieldQueryAllowed(sec.fieldPolicy, targetPath)) {
        throw new CouchbaseQueryError(
          'PERMISSION_DENIED',
          `Access denied to field "${targetPath}"`,
          targetPath,
        );
      }
    }
    const values = await this.valueCounts(
      args,
      mapValueExpr(args.column, args.key),
      args.maxValues ?? 20,
      sec?.rowPredicate ?? undefined,
    );
    return values.map(v => v.value);
  }

  async getJSONKeys(
    args: Tc & { column: string; maxKeys?: number },
  ): Promise<{ key: string; chType: string }[]> {
    const fields = await this.inferFields(args);
    return fields
      .filter(
        f =>
          f.path[0] === args.column &&
          f.path.length === 2 &&
          f.path[1] !== '[]',
      )
      .slice(0, args.maxKeys ?? 1000)
      .map(f => ({
        key: f.path[1],
        chType: inferredToColumnType(f, fields),
      }));
  }

  async getAllFields(
    args: Tc & { dateRange?: [Date, Date]; timestampValueExpression?: string },
  ): Promise<Field[]> {
    const columns = await this.getColumns(args);
    const fields: Field[] = columns
      .filter(c => c.type !== 'JSON')
      .map(c => ({
        path: [c.name],
        type: c.type,
        jsType: columnTypeToJSType(c.type),
      }));
    for (const column of columns) {
      const js = columnTypeToJSType(column.type);
      if (js === 'json') {
        const paths = await this.getJSONKeys({ ...args, column: column.name });
        for (const path of paths) {
          fields.push({
            path: [column.name, path.key],
            type: path.chType,
            jsType: columnTypeToJSType(path.chType),
          });
        }
      } else if (js === 'map') {
        const keys = await this.getMapKeys({ ...args, column: column.name });
        for (const key of keys) {
          fields.push({
            path: [column.name, key],
            type: 'String',
            jsType: JSDataType.String,
          });
        }
      }
    }
    return fields;
  }

  async getKeyValues(args: {
    chartConfig: {
      connection: string;
      from: {
        databaseName: string;
        tableName: string;
        scopeName?: string;
      };
      dateRange: [Date, Date];
      timestampValueExpression?: string;
      where?: string;
      whereLanguage?: 'sql' | 'lucene';
      filters?: Filter[];
      filtersLogicalOperator?: 'AND' | 'OR';
      implicitColumnExpression?: string;
      bodyExpression?: string;
      useTextIndexForImplicitColumn?: UseTextIndex;
    };
    keys: string[];
    /** Per-key faceted constraints; see upstream Metadata.getKeyValues. */
    keyConditions?: (FilterState | undefined)[];
    limit?: number;
    /** When true, skip the recent-row sample cap and scan the full range. */
    disableRowLimit?: boolean;
    signal?: AbortSignal;
    source?: unknown;
  }): Promise<KeyValues[]> {
    const remote = asRemoteMetadataClient(this.client);
    if (remote) {
      const serializedConditions = args.keyConditions?.map(cond =>
        cond
          ? Object.fromEntries(
              Object.entries(cond).map(([fieldKey, entry]) => [
                fieldKey,
                {
                  included: [...entry.included],
                  excluded: [...entry.excluded],
                  ...(entry.range ? { range: entry.range } : {}),
                },
              ]),
            )
          : null,
      );
      return toKeyValuesArray(
        await remote.metadataRequest(
          'keyValues',
          {
            chartConfig: args.chartConfig,
            keys: args.keys,
            keyConditions: serializedConditions,
            limit: args.limit,
            disableRowLimit: args.disableRowLimit,
          },
          args.signal,
        ),
      );
    }
    const tc = tcFrom(args.chartConfig);
    const sec = await this.securityOf(tc);
    if (sec && !sec.fieldPolicy.unrestricted) {
      for (const key of args.keys) {
        assertSqlExpressionFieldsAllowed(key, sec.fieldPolicy);
      }
      for (const cond of args.keyConditions ?? []) {
        if (!cond) continue;
        for (const condKey of Object.keys(cond)) {
          assertSqlExpressionFieldsAllowed(condKey, sec.fieldPolicy);
        }
      }
    }
    const baseWhere = await this.userWhere(args.chartConfig, sec);
    const out: KeyValues[] = [];
    for (const [i, key] of args.keys.entries()) {
      const path = facetKeyValuePath(key);
      const valuePath = path ?? rewriteSqlFragment(key);
      const facet = args.keyConditions?.at(i);
      const facetPred =
        facet != null
          ? filterStateToPredicate(facet, k => qualifyValue(k))
          : undefined;
      let extraWhere = baseWhere;
      if (sec?.rowPredicate) {
        extraWhere =
          extraWhere != null
            ? sqlpp`(${extraWhere}) AND (${sec.rowPredicate})`
            : sec.rowPredicate;
      }
      if (facetPred) {
        const facetSql = sqlpp`${{ Raw: facetPred }}`;
        extraWhere =
          extraWhere != null
            ? sqlpp`(${extraWhere}) AND (${facetSql})`
            : facetSql;
      }
      let values: { value: string; count: number }[];
      try {
        values = await this.valueCounts(
          {
            ...tc,
            dateRange: args.chartConfig.dateRange,
            timestampValueExpression: args.chartConfig.timestampValueExpression,
          },
          valuePath,
          args.limit ?? 20,
          extraWhere,
          args.disableRowLimit === true,
        );
      } catch (err) {
        if (
          err instanceof CouchbaseQueryError &&
          err.code === 'PERMISSION_DENIED'
        ) {
          throw err;
        }
        if (path != null) throw err;
        values = [];
      }
      out.push({ key, value: values.map(v => v.value) });
    }
    return out;
  }

  async getAllKeyValues(args: {
    connectionId: string;
    databaseName: string;
    tableName: string;
    scopeName?: string;
    keyExpressions: string[];
    maxValuesPerKey?: number;
    dateRange: [Date, Date];
    timestampValueExpression: string;
  }): Promise<KeyValues[]> {
    return this.getKeyValues({
      chartConfig: {
        connection: args.connectionId,
        from: args,
        dateRange: args.dateRange,
        timestampValueExpression: args.timestampValueExpression,
      },
      keys: args.keyExpressions,
      limit: args.maxValuesPerKey,
    });
  }

  async getValuesDistribution(args: {
    chartConfig: {
      connection: string;
      from: {
        databaseName: string;
        tableName: string;
        scopeName?: string;
      };
      dateRange: [Date, Date];
      timestampValueExpression?: string;
    };
    key: string;
    limit?: number;
  }): Promise<Map<string, number>> {
    const remote = asRemoteMetadataClient(this.client);
    if (remote) {
      const rawEntries = await remote.metadataRequest(
        'valuesDistribution',
        args,
      );
      const entries: [string, number][] = Array.isArray(rawEntries)
        ? rawEntries.filter(
            (e): e is [string, number] =>
              Array.isArray(e) &&
              typeof e[0] === 'string' &&
              typeof e[1] === 'number',
          )
        : [];
      return new Map(entries);
    }
    const tc = tcFrom(args.chartConfig);
    const sec = await this.securityOf(tc);
    if (sec && !sec.fieldPolicy.unrestricted) {
      assertSqlExpressionFieldsAllowed(args.key, sec.fieldPolicy);
    }
    const values = await this.valueCounts(
      {
        ...tc,
        dateRange: args.chartConfig.dateRange,
        timestampValueExpression: args.chartConfig.timestampValueExpression,
      },
      qualifyValue(args.key),
      args.limit ?? 100,
      sec?.rowPredicate ?? undefined,
    );
    const total = values.reduce((sum, row) => sum + row.count, 0) || 1;
    return new Map(values.map(row => [row.value, (row.count / total) * 100]));
  }

  async getKeyValuesWithMVs(
    args: Parameters<Metadata['getKeyValues']>[0],
  ): Promise<KeyValues[]> {
    return this.getKeyValues(args);
  }

  async getMetricNames(
    args: Tc & {
      dateRange: [Date, Date];
      timestampValueExpression: string;
      namePattern?: string;
      limit?: number;
    },
  ): Promise<MetricNames> {
    const remote = asRemoteMetadataClient(this.client);
    if (remote) {
      const res = await remote.metadataRequest('metricNames', args);
      if (isRecord(res)) {
        return {
          names: toStringArray(res.names),
          truncated: Boolean(res.truncated),
        };
      }
      return { names: [], truncated: false };
    }
    const sec = await this.securityOf(args);
    if (
      sec &&
      !sec.fieldPolicy.unrestricted &&
      !isFieldQueryAllowed(sec.fieldPolicy, 'MetricName')
    ) {
      throw new CouchbaseQueryError(
        'PERMISSION_DENIED',
        'Access denied to field "MetricName"',
        'MetricName',
      );
    }
    const limit = args.limit ?? 500;
    const q = metricNames(
      keyspaceOf(args),
      `m.${quoteTimestamp(args.timestampValueExpression)}`,
      'iso8601',
      args.dateRange[0],
      args.dateRange[1],
      limit + 1,
      args.namePattern,
      sec?.rowPredicate ?? undefined,
    );
    const names = (await this.rows(args, q))
      .map(row => String(raw(row)))
      .filter(Boolean);
    return { names: names.slice(0, limit), truncated: names.length > limit };
  }

  async getTableMetadata(args: Tc): Promise<TableMetadata> {
    return emptyTable(args);
  }

  async getAllTableMetadata(args: {
    databaseName: string;
    connectionId: string;
  }): Promise<TableMetadata[]> {
    const spaces = await this.listKeyspaces({
      connectionId: args.connectionId,
    });
    return spaces
      .filter(ks => ks.bucket === args.databaseName)
      .map(ks =>
        emptyTable({
          databaseName: args.databaseName,
          tableName: ks.collection,
        }),
      );
  }

  async getServerVersion(args: {
    connectionId: string;
  }): Promise<ServerVersion | undefined> {
    const remote = asRemoteMetadataClient(this.client);
    if (remote) {
      const res = await remote.metadataRequest('serverVersion', args);
      const version =
        isRecord(res) && typeof res.version === 'string' ? res.version : '';
      return parseServerVersion(version);
    }
    const rows = await this.rows(args, versionStatement());
    const version = rows.length > 0 ? String(raw(rows[0])) : '';
    return parseServerVersion(version);
  }

  async getOtelTables(args: { connectionId: string }) {
    const names = new Set([
      'otel_logs',
      'otel_traces',
      'otel_sessions',
      'otel_metrics_gauge',
      'otel_metrics_sum',
      'otel_metrics_summary',
      'otel_metrics_histogram',
      'otel_metrics_exp_histogram',
      'otel_metrics_exponential_histogram',
    ]);
    const spaces = (await this.listKeyspaces(args)).filter(ks =>
      names.has(ks.collection),
    );
    if (spaces.length === 0) return null;
    const bucket = spaces[0].bucket;
    const scopeName = spaces[0].scope;
    const inBucket = spaces.filter(
      ks => ks.bucket === bucket && ks.scope === scopeName,
    );
    const has = (name: string) => inBucket.some(ks => ks.collection === name);
    return {
      database: bucket,
      databaseName: bucket,
      scopeName,
      tables: {
        logs: has('otel_logs') ? 'otel_logs' : undefined,
        traces: has('otel_traces') ? 'otel_traces' : undefined,
        sessions: has('otel_sessions') ? 'otel_sessions' : undefined,
        metrics: {
          gauge: has('otel_metrics_gauge') ? 'otel_metrics_gauge' : undefined,
          sum: has('otel_metrics_sum') ? 'otel_metrics_sum' : undefined,
          summary: has('otel_metrics_summary')
            ? 'otel_metrics_summary'
            : undefined,
          histogram: has('otel_metrics_histogram')
            ? 'otel_metrics_histogram'
            : undefined,
          expHistogram: has('otel_metrics_exponential_histogram')
            ? 'otel_metrics_exponential_histogram'
            : has('otel_metrics_exp_histogram')
              ? 'otel_metrics_exp_histogram'
              : undefined,
        },
      },
    };
  }

  async listKeyspaces(args: { connectionId: string }): Promise<Keyspace[]> {
    const remote = asRemoteMetadataClient(this.client);
    if (remote) {
      const res = await remote.metadataRequest('listKeyspaces', args);
      if (!Array.isArray(res)) return [];
      return res.filter(
        (k): k is Keyspace =>
          isRecord(k) &&
          typeof k.bucket === 'string' &&
          typeof k.scope === 'string' &&
          typeof k.collection === 'string',
      );
    }
    const rows = await this.rows(args, keyspaceList());
    return rows
      .map(row => {
        const value = raw(row);
        if (Array.isArray(value)) {
          return {
            bucket: String(value[0]),
            scope: String(value[1]),
            collection: String(value[2]),
          };
        }
        return { bucket: '', scope: '', collection: '' };
      })
      .filter(ks => ks.bucket && ks.scope !== '_system');
  }

  async validateExpression(
    args: Tc & { expression: string },
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const remote = asRemoteMetadataClient(this.client);
    if (remote) {
      const res = await remote.metadataRequest('validateExpression', args);
      if (isRecord(res) && res.ok === true) return { ok: true };
      const errMsg =
        isRecord(res) && typeof res.error === 'string'
          ? res.error
          : 'Invalid expression';
      return { ok: false, error: errMsg };
    }
    const sec = await this.securityOf(args);
    if (sec && !sec.fieldPolicy.unrestricted) {
      try {
        assertSqlExpressionFieldsAllowed(args.expression, sec.fieldPolicy);
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
    try {
      await this.rows(
        args,
        validateStatement(keyspaceOf(args), args.expression),
      );
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private inferSample(): number {
    return Math.min(this.opts?.sampleSize ?? 1000, 10_000);
  }

  private rowSample(): number {
    return Math.min(this.opts?.sampleSize ?? 10_000, 10_000);
  }

  async inferFieldsForServer(args: Tc): Promise<InferredField[]> {
    const sec = await this.securityOf(args);
    return this.inferFields(args, sec);
  }

  private async inferFields(
    args: Tc,
    secArg?: SecurityContext,
  ): Promise<InferredField[]> {
    const remote = asRemoteMetadataClient(this.client);
    if (remote) {
      return toInferredFields(
        await remote.metadataRequest('inferFields', args),
      );
    }
    const sec = secArg ?? (await this.securityOf(args));
    try {
      const rows = await this.rows(
        args,
        inferStatement(keyspaceOf(args), this.inferSample()),
      );
      const fields = parseInfer(rows.map(raw));
      if (fields.length > 0) return filterInferredFields(fields, sec);
    } catch (err) {
      // An empty collection (7014) has no schema yet: not an error, as with
      // upstream DESCRIBE TABLE on an empty table.
      if (!isEmptyInferError(err)) {
        if (!isAccessDeniedError(err)) throw err;
        console.warn('INFER failed for permissions', err);
      }
    }
    // INFER can return nothing (empty collection, denied, or documents written
    // after it sampled). Fall back to field names from a few real documents so
    // ad hoc key pickers still work; an empty collection yields no fields.
    const fallback = await this.inferFieldsFromSample(args, sec);
    return filterInferredFields(fallback, sec);
  }

  private async inferFieldsFromSample(
    args: Tc,
    sec?: SecurityContext,
  ): Promise<InferredField[]> {
    const ks = keyspaceOf(args);
    const q = sec?.rowPredicate
      ? sqlpp`SELECT d FROM ${{ Keyspace: ks }} AS d WHERE (${sec.rowPredicate}) LIMIT ${{ Param: 5 }}`
      : sqlpp`SELECT d FROM ${{ Keyspace: ks }} AS d LIMIT ${{ Param: 5 }}`;
    try {
      const rows = await this.rows(args, q);
      const props = new Map<string, { type: string; samples: unknown[] }>();
      for (const row of rows) {
        const rawDoc = sampleDoc(row);
        if (rawDoc == null) continue;
        const doc = sec
          ? applyFieldPolicyToDocument(rawDoc, sec.fieldPolicy)
          : rawDoc;
        for (const [name, value] of Object.entries(doc)) {
          if (name.startsWith('_')) continue;
          const type =
            typeof value === 'number'
              ? 'number'
              : typeof value === 'boolean'
                ? 'boolean'
                : Array.isArray(value)
                  ? 'array'
                  : value != null && typeof value === 'object'
                    ? 'object'
                    : 'string';
          const existing = props.get(name);
          if (existing == null) {
            props.set(name, { type, samples: [value] });
          } else if (existing.samples.length < 3) {
            existing.samples.push(value);
          }
        }
      }
      if (props.size === 0) return [];
      return parseInfer([{ properties: Object.fromEntries(props.entries()) }]);
    } catch (err) {
      if (isAccessDeniedError(err)) {
        console.warn('Sample infer failed for permissions', err);
        return [];
      }
      throw err;
    }
  }

  private async time(
    args: Tc & { dateRange?: [Date, Date]; timestampValueExpression?: string },
  ): Promise<{ from: Date; to: Date; ts: string; format: TimeFormat }> {
    const [from, to] =
      args.dateRange ??
      this.opts?.defaultLookback ??
      defaultFieldMetadataDateRange();
    const columns = await this.getColumns(args);
    const ts =
      args.timestampValueExpression ||
      columns.find(c => c.name === 'Timestamp')?.name ||
      columns.find(c => c.name === 'TimeUnix')?.name ||
      columns.find(c => c.type.startsWith('DateTime64'))?.name ||
      'Timestamp';
    const column = columns.find(c => c.name === ts);
    const format: TimeFormat =
      column && columnTypeToJSType(column.type) === 'number'
        ? 'epoch_millis'
        : 'iso8601';
    return { from, to, ts, format };
  }

  /**
   * Compile chartConfig.where / filters without the time range (sampledValues
   * already applies the date window). Used so filter-variable and ad hoc
   * suggestion queries honor `$__filter` / Lucene / SQL dropdown clauses.
   */
  private async userWhere(
    chartConfig: {
      connection: string;
      from: {
        databaseName: string;
        tableName: string;
        scopeName?: string;
      };
      timestampValueExpression?: string;
      where?: string;
      whereLanguage?: 'sql' | 'lucene';
      filters?: Filter[];
      filtersLogicalOperator?: 'AND' | 'OR';
      implicitColumnExpression?: string;
      bodyExpression?: string;
      useTextIndexForImplicitColumn?: UseTextIndex;
    },
    sec?: SecurityContext,
  ): Promise<SqlPP | undefined> {
    const hasWhere = isNonEmptyWhereExpr(chartConfig.where);
    const hasFilters = (chartConfig.filters?.length ?? 0) > 0;
    if (!hasWhere && !hasFilters) return undefined;
    const whereText = chartConfig.where ?? '';
    // Unexpanded macros cannot be applied as SQL++ predicates.
    if (
      hasWhere &&
      /\$__(?:filter|conditionalAll|filters|sourceTable)\b/.test(whereText)
    ) {
      return undefined;
    }
    // Lucene empty-variable rendering (`ServiceName:("")`) is a match-all; the
    // SQL++ search builder would otherwise return no rows for dropdown lists.
    if (
      hasWhere &&
      chartConfig.whereLanguage === 'lucene' &&
      /:\(\s*""\s*\)/.test(whereText)
    ) {
      return undefined;
    }
    // Omit dateRange so renderWhereCouchbase does not duplicate the time
    // predicate already applied inside sampledValues.
    const rendered = await renderWhereCouchbase(
      {
        connection: chartConfig.connection,
        from: chartConfig.from,
        select: '',
        where: chartConfig.where ?? '',
        whereLanguage: chartConfig.whereLanguage,
        filters: chartConfig.filters,
        filtersLogicalOperator: chartConfig.filtersLogicalOperator,
        timestampValueExpression:
          chartConfig.timestampValueExpression ?? 'Timestamp',
        implicitColumnExpression: chartConfig.implicitColumnExpression,
        bodyExpression: chartConfig.bodyExpression,
        useTextIndexForImplicitColumn:
          chartConfig.useTextIndexForImplicitColumn,
      },
      {
        metadata: this,
        securityContext: sec
          ? {
              ...sec,
              // rowPredicate is attached separately by getKeyValues so we don't duplicate it
              rowPredicate: null,
            }
          : undefined,
        forbidUserSqlWhere: isRestrictedSecurityContext(sec),
      },
    );
    if (rendered == null) return undefined;
    // Empty $__filter expansions become `(1=1 /** … */)`; treat as no-op so
    // unconstrained dropdowns still list every value.
    const normalized = rendered.statement
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\s+/g, '');
    if (normalized === '' || /^\(+1=1\)+$/.test(normalized)) {
      return undefined;
    }
    return rendered;
  }

  private async valueCounts(
    args: Tc & { dateRange?: [Date, Date]; timestampValueExpression?: string },
    valueExpr: string,
    max: number,
    extraWhere?: SqlPP,
    disableRowLimit = false,
  ): Promise<{ value: string; count: number }[]> {
    const { from, to, ts, format } = await this.time(args);
    const q = sampledValues(
      keyspaceOf(args),
      valueExpr,
      ts,
      format,
      from,
      to,
      disableRowLimit ? 0 : this.rowSample(),
      max,
      extraWhere,
    );
    const rows = await this.rows(args, q);
    return rows.map(rowCount);
  }

  private async rows(
    args: { connectionId: string; databaseName?: string; scopeName?: string },
    query: SqlPP,
  ): Promise<unknown[]> {
    const result = await this.client.query({
      query: query.statement,
      query_params: query.parameters,
      connectionId: args.connectionId,
      format: 'JSON',
      queryContext:
        args.databaseName != null
          ? { bucket: args.databaseName, scope: args.scopeName || 'default' }
          : undefined,
    });
    const json = await result.json<Record<string, unknown>>();
    return json.data;
  }

  private key(args: Tc, suffix: string, sec?: SecurityContext): string {
    const ks = keyspaceOf(args);
    const remoteScope = hasMetadataCacheScope(this.client)
      ? this.client.metadataCacheScope()
      : '';
    const scopePart = remoteScope ? `:${remoteScope}` : '';
    const secPart =
      sec && isRestrictedSecurityContext(sec) ? `:${sec.cacheKeyHash}` : '';
    return `cb:${args.connectionId}:${ks.bucket}.${ks.scope}.${ks.collection}:${suffix}${scopePart}${secPart}`;
  }
}

function keyspaceOf(args: {
  databaseName: string;
  scopeName?: string;
  tableName: string;
}): Keyspace {
  return {
    bucket: args.databaseName,
    scope: args.scopeName || 'default',
    collection: args.tableName,
  };
}

function tcFrom(config: {
  connection: string;
  from: {
    databaseName: string;
    tableName: string;
    scopeName?: string;
    connectionId?: string;
  };
}): Tc {
  return { ...config.from, connectionId: config.connection };
}

function rowCount(row: unknown): { value: string; count: number } {
  if (row == null || typeof row !== 'object' || !('value' in row)) {
    return { value: '', count: 0 };
  }
  const count = 'count' in row ? Number(row.count) : 0;
  return {
    value: String(row.value ?? ''),
    count: Number.isFinite(count) ? count : 0,
  };
}

const raw = unwrapRawRow;

/** Unwrap `SELECT d FROM … AS d` rows into the document object. */
function sampleDoc(row: unknown): Record<string, unknown> | null {
  if (row == null || typeof row !== 'object' || Array.isArray(row)) {
    return null;
  }
  const record: object = row;
  if (
    'd' in record &&
    record.d != null &&
    typeof record.d === 'object' &&
    !Array.isArray(record.d)
  ) {
    return { ...record.d };
  }
  return { ...record };
}

function mapValueExpr(column: string, key?: string): string {
  const col = `d.\`${column.replace(/`/g, '')}\``;
  if (!key) return col;
  return `${col}.\`${key.replace(/`/g, '')}\``;
}

/**
 * A facet key as a value path; throws on an unparseable key. Callers that
 * read many keys skip such a key instead (see `getKeyValues`).
 */
function qualifyValue(key: string): string {
  const path = facetKeyValuePath(key);
  if (path == null) throw new Error(`Unsupported facet key: ${key}`);
  return path;
}

function quoteTimestamp(name: string): string {
  return `\`${name.replace(/`/g, '')}\``;
}

function emptyTable(args: {
  databaseName: string;
  tableName: string;
}): TableMetadata {
  return {
    database: args.databaseName,
    name: args.tableName,
    uuid: '',
    engine: 'Couchbase',
    is_temporary: 0,
    data_paths: [],
    metadata_path: '',
    metadata_modification_time: '',
    metadata_version: 0,
    create_table_query: '',
    engine_full: '',
    as_select: '',
    partition_key: '',
    sorting_key: '',
    primary_key: '',
    sampling_key: '',
    storage_policy: '',
    total_rows: '',
    total_bytes: '',
    total_bytes_uncompressed: '',
    parts: '',
    active_parts: '',
    total_marks: '',
    comment: '',
  };
}
