import { CouchbaseQueryError } from '@couchbase-traces/common-utils/dist/couchbase/errors';
import {
  containsCurlCall,
  containsSqlSubqueryOrKeyspaceKeyword,
} from '@couchbase-traces/common-utils/dist/couchbase/explainKeyspaces';
import type {
  DataClient as RawCouchbaseDataClient,
  Keyspace,
  RemoteMetadataOp,
} from '@couchbase-traces/common-utils/dist/couchbase/types';
import type { FilterState } from '@couchbase-traces/common-utils/dist/filters';
import {
  type EffectivePrivileges,
  hasFeature,
} from '@couchbase-traces/common-utils/dist/rbac';
import {
  type Filter,
  UseTextIndexSchema,
} from '@couchbase-traces/common-utils/dist/types';

import {
  type QueryAuthContext,
  withInternalMetadataBypass,
} from './queryAuthContext';
import { createAuthorizedMetadataPair } from './securityContext';
import {
  denyQueryAccess,
  findSourcesMatchingKeyspace,
  hasSourcePrivilege,
  isMetaBucketName,
  type SourceLike,
  toDateTuple,
} from './sourceAccess';

const defaultRange = (range: unknown): [Date, Date] =>
  toDateTuple(range) ?? [new Date(Date.now() - 3600_000), new Date()];

const extractTc = (payload: Record<string, unknown>) => ({
  connectionId: String(payload.connectionId ?? ''),
  databaseName: String(payload.databaseName ?? ''),
  scopeName: payload.scopeName ? String(payload.scopeName) : undefined,
  tableName: String(payload.tableName ?? ''),
});

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function isFilterItem(v: unknown): v is Filter {
  return isPlainObject(v) && typeof v.type === 'string' && 'condition' in v;
}

function hydrateKeyConditions(
  raw: unknown,
): (FilterState | undefined)[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.map(cond => {
    if (!isPlainObject(cond)) return undefined;
    const entries: [string, FilterState[string]][] = [];
    for (const [k, v] of Object.entries(cond)) {
      if (!isPlainObject(v)) continue;
      const inc = Array.isArray(v.included)
        ? v.included.filter(
            (x): x is string | boolean =>
              typeof x === 'string' || typeof x === 'boolean',
          )
        : [];
      const exc = Array.isArray(v.excluded)
        ? v.excluded.filter(
            (x): x is string | boolean =>
              typeof x === 'string' || typeof x === 'boolean',
          )
        : [];
      const rangeObj =
        isPlainObject(v.range) &&
        typeof v.range.min === 'number' &&
        typeof v.range.max === 'number'
          ? { min: v.range.min, max: v.range.max }
          : undefined;
      entries.push([
        k,
        {
          included: new Set(inc),
          excluded: new Set(exc),
          ...(rangeObj ? { range: rangeObj } : {}),
        },
      ]);
    }
    return Object.fromEntries(entries);
  });
}

async function assertNoForbiddenMetadataSql(
  fragment: string | undefined,
  authCtx: Partial<QueryAuthContext>,
): Promise<void> {
  if (
    fragment &&
    (containsCurlCall(fragment) ||
      containsSqlSubqueryOrKeyspaceKeyword(fragment))
  ) {
    return denyQueryAccess({
      reason:
        'Subqueries and keyspace references are not allowed in metadata expressions',
      statement: fragment,
      authCtx,
    });
  }
}

async function authorizeMetadataKeyspace(args: {
  eff: EffectivePrivileges;
  connectionId: string;
  databaseName: string;
  scopeName?: string;
  tableName: string;
  teamSources: readonly SourceLike[];
  allowSourceAdminUnmapped: boolean;
  authCtx: Partial<QueryAuthContext>;
}): Promise<void> {
  if (isMetaBucketName(args.databaseName)) {
    return denyQueryAccess({
      reason: 'Access to metadata bucket is forbidden',
      authCtx: args.authCtx,
      details: { bucket: args.databaseName },
    });
  }
  const ks: Keyspace = {
    bucket: args.databaseName,
    scope: args.scopeName || 'default',
    collection: args.tableName,
  };
  const matching = findSourcesMatchingKeyspace(
    args.teamSources,
    args.connectionId,
    ks,
  );
  if (matching.some(s => hasSourcePrivilege(args.eff, s, 'read'))) return;
  if (args.allowSourceAdminUnmapped && hasFeature(args.eff, 'sources', 'all')) {
    return;
  }
  return denyQueryAccess({
    reason: `Access denied to keyspace ${ks.bucket}.${ks.scope}.${ks.collection}`,
    authCtx: args.authCtx,
    details: { keyspace: `${ks.bucket}.${ks.scope}.${ks.collection}` },
  });
}

const numOrUndef = (v: unknown) => (typeof v === 'number' ? v : undefined);

export async function executeAuthorizedMetadataOp(args: {
  op: RemoteMetadataOp;
  payload: Record<string, unknown>;
  rawClient: RawCouchbaseDataClient;
  teamId: string;
  effectivePrivileges: EffectivePrivileges;
  teamSources: readonly SourceLike[];
  sampleSize?: number;
  signal?: AbortSignal;
  authCtx?: Partial<QueryAuthContext>;
}): Promise<unknown> {
  const { op, payload, effectivePrivileges: eff, teamSources } = args;
  const authCtx = { ...args.authCtx, teamId: args.teamId };
  const { scopedMetadata: meta } = createAuthorizedMetadataPair({
    rawClient: args.rawClient,
    eff,
    teamSources,
    sampleSize: args.sampleSize,
  });
  const authKs = (
    tc: {
      connectionId: string;
      databaseName: string;
      scopeName?: string;
      tableName: string;
    },
    allowSourceAdminUnmapped: boolean,
  ) =>
    authorizeMetadataKeyspace({
      eff,
      ...tc,
      teamSources,
      allowSourceAdminUnmapped,
      authCtx,
    });

  try {
    switch (op) {
      case 'serverVersion': {
        const ver = await withInternalMetadataBypass(() =>
          meta.getServerVersion({
            connectionId: String(payload.connectionId ?? ''),
          }),
        );
        return { version: ver ? ver.join('.') : '' };
      }
      case 'listKeyspaces': {
        if (!hasFeature(eff, 'sources', 'all')) {
          return denyQueryAccess({
            reason: 'Missing required privilege: sources (all)',
            authCtx,
          });
        }
        const all = await withInternalMetadataBypass(() =>
          meta.listKeyspaces({
            connectionId: String(payload.connectionId ?? ''),
          }),
        );
        return all.filter(k => !isMetaBucketName(k.bucket));
      }
      case 'inferFields': {
        const tc = extractTc(payload);
        await authKs(tc, true);
        return await withInternalMetadataBypass(() =>
          meta.inferFieldsForServer(tc),
        );
      }
      case 'validateExpression': {
        const tc = {
          ...extractTc(payload),
          expression: String(payload.expression ?? ''),
        };
        await assertNoForbiddenMetadataSql(tc.expression, authCtx);
        await authKs(tc, true);
        return await withInternalMetadataBypass(() =>
          meta.validateExpression(tc),
        );
      }
      case 'mapKeys':
      case 'mapValues': {
        const tc = extractTc(payload);
        await authKs(tc, false);
        const common = {
          ...tc,
          column: String(payload.column ?? ''),
          dateRange: toDateTuple(payload.dateRange),
          timestampValueExpression: payload.timestampValueExpression
            ? String(payload.timestampValueExpression)
            : undefined,
        };
        return await withInternalMetadataBypass(() =>
          op === 'mapKeys'
            ? meta.getMapKeys({
                ...common,
                maxKeys: numOrUndef(payload.maxKeys),
              })
            : meta.getMapValues({
                ...common,
                key: payload.key ? String(payload.key) : undefined,
                maxValues: numOrUndef(payload.maxValues),
              }),
        );
      }
      case 'metricNames': {
        const tc = extractTc(payload);
        await authKs(tc, true);
        return await withInternalMetadataBypass(() =>
          meta.getMetricNames({
            ...tc,
            dateRange: defaultRange(payload.dateRange),
            timestampValueExpression: String(
              payload.timestampValueExpression ?? 'TimeUnix',
            ),
            namePattern: payload.namePattern
              ? String(payload.namePattern)
              : undefined,
            limit: numOrUndef(payload.limit),
          }),
        );
      }
      case 'keyValues':
      case 'valuesDistribution': {
        const cc = isPlainObject(payload.chartConfig)
          ? payload.chartConfig
          : {};
        const from = isPlainObject(cc.from) ? cc.from : {};
        const ksArgs = {
          connectionId: String(cc.connection ?? ''),
          databaseName: String(from.databaseName ?? ''),
          scopeName: from.scopeName ? String(from.scopeName) : undefined,
          tableName: String(from.tableName ?? ''),
        };
        await authKs(ksArgs, false);
        const tsExpr =
          typeof cc.timestampValueExpression === 'string'
            ? cc.timestampValueExpression
            : 'TimestampTime';
        if (op === 'valuesDistribution') {
          const key = String(payload.key ?? '');
          await assertNoForbiddenMetadataSql(key, authCtx);
          const dist = await withInternalMetadataBypass(() =>
            meta.getValuesDistribution({
              chartConfig: {
                connection: ksArgs.connectionId,
                from: ksArgs,
                dateRange: defaultRange(cc.dateRange),
                timestampValueExpression: tsExpr,
              },
              key,
              limit: numOrUndef(payload.limit),
            }),
          );
          return [...dist.entries()];
        }
        const keys = Array.isArray(payload.keys)
          ? payload.keys.map(String)
          : [];
        for (const k of keys) await assertNoForbiddenMetadataSql(k, authCtx);
        if (cc.whereLanguage === 'sql' && typeof cc.where === 'string') {
          await assertNoForbiddenMetadataSql(cc.where, authCtx);
        }
        const filters = Array.isArray(cc.filters)
          ? cc.filters.filter(isFilterItem)
          : undefined;
        for (const f of filters ?? []) {
          if (f.type === 'sql')
            await assertNoForbiddenMetadataSql(f.condition, authCtx);
        }
        return await withInternalMetadataBypass(() =>
          meta.getKeyValues({
            chartConfig: {
              connection: ksArgs.connectionId,
              from: ksArgs,
              dateRange: defaultRange(cc.dateRange),
              timestampValueExpression: tsExpr,
              where: typeof cc.where === 'string' ? cc.where : undefined,
              whereLanguage:
                cc.whereLanguage === 'sql' || cc.whereLanguage === 'lucene'
                  ? cc.whereLanguage
                  : undefined,
              filters,
              filtersLogicalOperator:
                cc.filtersLogicalOperator === 'OR' ||
                cc.filtersLogicalOperator === 'AND'
                  ? cc.filtersLogicalOperator
                  : undefined,
              implicitColumnExpression:
                typeof cc.implicitColumnExpression === 'string'
                  ? cc.implicitColumnExpression
                  : undefined,
              bodyExpression:
                typeof cc.bodyExpression === 'string'
                  ? cc.bodyExpression
                  : undefined,
              useTextIndexForImplicitColumn: UseTextIndexSchema.safeParse(
                cc.useTextIndexForImplicitColumn,
              ).data,
            },
            keys,
            keyConditions: hydrateKeyConditions(payload.keyConditions),
            limit: numOrUndef(payload.limit),
            disableRowLimit: Boolean(payload.disableRowLimit),
            signal: args.signal,
          }),
        );
      }
    }
  } catch (err) {
    if (
      err instanceof CouchbaseQueryError &&
      err.code === 'PERMISSION_DENIED'
    ) {
      return denyQueryAccess({
        reason: err.message,
        statement: err.query,
        authCtx,
      });
    }
    throw err;
  }
}
