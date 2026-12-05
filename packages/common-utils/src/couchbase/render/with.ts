import type { ChartConfigWithOptDateRangeEx } from '@/core/chartConfig';
import { CouchbaseQueryError } from '@/couchbase/errors';
import { rewriteSqlFragment } from '@/couchbase/mapAccess';
import { concatSqlPP, type SqlPP, sqlpp } from '@/couchbase/sqlpp';
import {
  isRestrictedSecurityContext,
  type SecurityContext,
} from '@/rbac/securityContext';
import { assertSqlExpressionFieldsAllowed } from '@/rbac/sqlClausePolicy';
import type { BuilderChartConfigWithOptDateRange } from '@/types';
import type { QuerySettings } from '@/types';

import { type PendingSelectItem, resolveSelectAliases } from './selectAliases';

export type RenderSecurityOptions = {
  securityContext?: SecurityContext;
  resolveSecurityContext?: (
    config: BuilderChartConfigWithOptDateRange,
  ) => Promise<SecurityContext | undefined> | SecurityContext | undefined;
  forbidUserSqlWhere?: boolean;
};

export type RenderChartFn = (
  config: ChartConfigWithOptDateRangeEx,
  metadata: unknown,
  querySettings: QuerySettings | undefined,
  renderOptions?: RenderSecurityOptions,
) => Promise<{ sql: string; params: Record<string, unknown> }>;

type WithClause = NonNullable<
  BuilderChartConfigWithOptDateRange['with']
>[number];

const FROM_ALIAS = 'd';

function isLetAlias(
  clause: WithClause,
): clause is WithClause & { sql: { sql: string } } {
  return (
    clause.isSubquery === false &&
    clause.sql != null &&
    clause.chartConfig == null &&
    clause.name.trim() !== '' &&
    clause.name !== FROM_ALIAS &&
    clause.sql.sql.trim() !== '' &&
    clause.sql.sql.trim() !== clause.name
  );
}

export function letAliasNames(
  chartConfig: Pick<BuilderChartConfigWithOptDateRange, 'with'>,
): string[] {
  return (chartConfig.with ?? []).filter(isLetAlias).map(c => c.name);
}

export function renderLetCouchbase(
  chartConfig: Pick<BuilderChartConfigWithOptDateRange, 'with'>,
  opts?: {
    securityContext?: SecurityContext;
    mapColumns?: ReadonlySet<string>;
  },
): SqlPP | undefined {
  const clauses = (chartConfig.with ?? []).filter(isLetAlias);
  if (clauses.length === 0) return undefined;

  const policy = opts?.securityContext?.fieldPolicy;
  if (policy && !policy.unrestricted) {
    const validatedNames = new Set<string>();
    for (const c of clauses) {
      assertSqlExpressionFieldsAllowed(c.sql.sql, policy, {
        mapColumns: opts?.mapColumns,
        allowedAliases: validatedNames,
      });
      validatedNames.add(c.name);
    }
  }

  const pending: PendingSelectItem[] = clauses.map(c => {
    const text = rewriteSqlFragment(c.sql.sql);
    const params = c.sql.params ?? {};
    return Object.keys(params).length === 0
      ? { alias: c.name, text }
      : { alias: c.name, expr: { statement: text, parameters: params } };
  });
  const resolved = resolveSelectAliases(pending);
  const bindings = clauses.map((c, i) => {
    const expr =
      resolved.at(i) ?? sqlpp`${{ Raw: rewriteSqlFragment(c.sql.sql) }}`;
    return sqlpp`${{ Alias: c.name }} = (${expr})`;
  });
  return concatSqlPP(', ', bindings);
}

/** Subquery WITH clauses (CTEs); expression aliases go to {@link renderLetCouchbase}. */
export async function renderWithCouchbase(
  chartConfig: BuilderChartConfigWithOptDateRange,
  metadata: unknown,
  querySettings: QuerySettings | undefined,
  renderChart: RenderChartFn,
  renderOptions?: RenderSecurityOptions,
): Promise<SqlPP | undefined> {
  const withClauses = chartConfig.with;
  if (!withClauses?.length) return undefined;

  const parts: SqlPP[] = [];
  for (const clause of withClauses) {
    if (clause.sql && clause.chartConfig) {
      throw new Error(
        "cannot specify both 'sql' and 'chartConfig' in with clause",
      );
    }
    if (!(clause.sql || clause.chartConfig)) {
      throw new Error(
        "must specify either 'sql' or 'chartConfig' in with clause",
      );
    }
    if (clause.isSubquery === false && clause.sql) continue;

    let inner: SqlPP;
    if (clause.sql) {
      if (isRestrictedSecurityContext(renderOptions?.securityContext)) {
        throw new CouchbaseQueryError(
          'PERMISSION_DENIED',
          'Raw SQL CTEs are not allowed on sources with row or field restrictions',
          clause.sql.sql,
        );
      }
      inner = sqlpp`${{ Raw: clause.sql.sql }}`;
      for (const [k, v] of Object.entries(clause.sql.params ?? {})) {
        inner.parameters[k] = v;
      }
    } else if (clause.chartConfig) {
      const innerSec = renderOptions?.resolveSecurityContext
        ? await renderOptions.resolveSecurityContext(clause.chartConfig)
        : renderOptions?.securityContext;
      const rendered = await renderChart(
        clause.chartConfig,
        metadata,
        querySettings,
        {
          ...renderOptions,
          securityContext: innerSec,
        },
      );
      inner = sqlpp`${{ Raw: rendered.sql }}`;
      Object.assign(inner.parameters, rendered.params);
    } else {
      continue;
    }

    parts.push(sqlpp`${{ Alias: clause.name }} AS (${inner})`);
  }
  if (parts.length === 0) return undefined;
  return parts.slice(1).reduce((acc, p) => sqlpp`${acc}, ${p}`, parts[0]);
}
