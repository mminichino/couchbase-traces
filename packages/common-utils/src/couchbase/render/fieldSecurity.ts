import {
  FIXED_TIME_BUCKET_EXPR_ALIAS,
  isNonEmptyWhereExpr,
  isUsingGroupBy,
} from '@/core/chartConfig';
import { splitAndTrimWithBracket } from '@/core/utils';
import { tokenizeSqlpp } from '@/couchbase/fieldRefs';
import { rewriteMapSubscripts } from '@/couchbase/mapAccess';
import { SQLPP_RESERVED_WORDS } from '@/couchbase/reservedWords';
import type { SerializerMetadata } from '@/couchbase/serializer';
import { quoteIdent, type SqlPP, sqlpp } from '@/couchbase/sqlpp';
import { columnTypeToJSType, JSDataType } from '@/query';
import {
  type FieldPolicy,
  getMapAccessMode,
  isFieldQueryAllowed,
  renderMapComprehensionSql,
} from '@/rbac/fieldPolicy';
import type { SecurityContext } from '@/rbac/securityContext';
import { assertSqlExpressionFieldsAllowed } from '@/rbac/sqlClausePolicy';
import type { BuilderChartConfigWithOptDateRange } from '@/types';

import { groupByItems } from './groupBy';
import { couchbaseSelectItemAlias } from './postprocess';
import { parseRowIdWhere, ROW_ID_ALIAS } from './rowId';
import { getFirstTimestampColumn } from './select';
import type { RenderFilterContext } from './where';

const ALIAS = 'd';
const DOUBLE_QUOTED_ALIAS = /^(.*\S)\s+AS\s+"([^"\\`]+)"$/is;
const BARE_ALIAS = /^(.*\S)\s+AS\s+([A-Za-z_][A-Za-z0-9_]*)$/is;
const ANY_AS_ALIAS = /^(.*\S)\s+AS\s+(`[^`]+`|[A-Za-z_][A-Za-z0-9_]*)$/is;
const BARE_COL_IDENT = /^(`[^`]+`|[A-Za-z_][A-Za-z0-9_]*)$/;
const SORT_DIR = /\s+(ASC|DESC)$/i;

const CORRELATION_SUFFIXES = new Set([
  'rum.sessionId',
  'session.id',
  'TraceId',
  'SpanId',
  'ParentSpanId',
]);

export async function loadColumnsAndMapSet(
  chartConfig: Pick<BuilderChartConfigWithOptDateRange, 'connection' | 'from'>,
  metadata: SerializerMetadata,
): Promise<{
  columns: { name: string; type: string }[];
  mapColumns: Set<string>;
}> {
  const columns = await metadata.getColumns({
    connectionId: chartConfig.connection,
    databaseName: chartConfig.from.databaseName,
    scopeName: chartConfig.from.scopeName ?? 'default',
    tableName: chartConfig.from.tableName,
  });
  const mapColumns = new Set(
    columns
      .filter(c => columnTypeToJSType(c.type) === JSDataType.Map)
      .map(c => c.name),
  );
  return { columns, mapColumns };
}

/**
 * Checks whether a `whereLanguage === 'sql'` `where` string is strictly a
 * built-in UI correlation lookup (`META(d).id = "..."`, `TraceId = '...'`,
 * `SpanId IN [...]`, `ResourceAttributes['rum.sessionId'] = '...'`) rather than
 * user-authored SQL filter mode.
 */
export function isStructuralCorrelationSqlWhere(
  where: string,
  securityContext: SecurityContext,
): boolean {
  const trimmed = where.trim();
  if (!trimmed) return true;
  if (parseRowIdWhere(trimmed) != null) return true;

  const rewritten = rewriteMapSubscripts(trimmed);
  const tokens = tokenizeSqlpp(rewritten);
  if (!tokens || tokens.length === 0) return false;

  const allowedStructural = securityContext.fieldPolicy.alwaysAllowed;
  let sawComparison = false;

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens.at(i);
    if (!t) break;
    if (t.kind === 'punct') {
      if (['(', ')', '[', ']', ',', '='].includes(t.text)) continue;
      if (t.text === '.') continue;
      return false;
    }
    if (t.kind === 'string') continue;
    if (t.kind === 'ident' && !t.quoted) {
      const upper = t.text.toUpperCase();
      if (upper === 'AND' || upper === 'OR' || upper === 'IN') {
        if (upper === 'IN') sawComparison = true;
        continue;
      }
    }
    if (t.kind === 'ident') {
      const chain: string[] = [t.text];
      while (
        tokens.at(i + 1)?.kind === 'punct' &&
        tokens.at(i + 1)!.text === '.' &&
        tokens.at(i + 2)?.kind === 'ident'
      ) {
        chain.push(tokens.at(i + 2)!.text);
        i += 2;
      }
      if (chain[0] === ALIAS && chain.length > 1) chain.shift();
      const full = chain.join('.');
      const last = chain.at(-1)!;
      const isStructural =
        allowedStructural.has(full) ||
        CORRELATION_SUFFIXES.has(full) ||
        (chain.length === 2 && CORRELATION_SUFFIXES.has(last));
      if (!isStructural) return false;
      if (
        tokens.at(i + 1)?.kind === 'punct' &&
        tokens.at(i + 1)!.text === '='
      ) {
        sawComparison = true;
      }
      continue;
    }
    return false;
  }
  return sawComparison;
}

function collectExplicitGrantRootColumns(policy: FieldPolicy): {
  scalarRoots: Set<string>;
  mapRoots: Set<string>;
} {
  const scalarRoots = new Set<string>();
  const mapRoots = new Set<string>();
  for (const reqField of policy.alwaysAllowed) {
    if (reqField === ROW_ID_ALIAS || reqField === '__hdx_id') continue;
    if (reqField.includes('.')) {
      mapRoots.add(reqField.split('.')[0]!);
    } else {
      scalarRoots.add(reqField);
    }
  }
  for (const grant of policy.grants) {
    for (const pat of grant.allow) {
      const trimmed = pat.trim();
      if (!trimmed || trimmed.includes('*')) {
        if (trimmed.includes('.')) {
          const root = trimmed.split('.')[0]!;
          if (root && !root.includes('*')) mapRoots.add(root);
        }
        continue;
      }
      if (trimmed.includes('.')) {
        mapRoots.add(trimmed.split('.')[0]!);
      } else {
        scalarRoots.add(trimmed);
      }
    }
  }
  return { scalarRoots, mapRoots };
}

export async function renderRestrictedStarProjection(
  chartConfig: BuilderChartConfigWithOptDateRange,
  ctx: RenderFilterContext,
): Promise<SqlPP[]> {
  const policy = ctx.securityContext?.fieldPolicy;
  if (!policy || policy.unrestricted) {
    return [sqlpp`${{ Raw: `${ALIAS}.*` }}`];
  }

  const { columns, mapColumns } = await loadColumnsAndMapSet(
    chartConfig,
    ctx.metadata,
  );
  const { scalarRoots, mapRoots } = collectExplicitGrantRootColumns(policy);

  const candidateNames: string[] = [];
  const seen = new Set<string>();
  const addCandidate = (name: string) => {
    if (!name || name === ROW_ID_ALIAS || name === '__hdx_id' || seen.has(name))
      return;
    seen.add(name);
    candidateNames.push(name);
  };

  for (const col of columns) addCandidate(col.name);
  for (const s of scalarRoots) addCandidate(s);
  for (const m of mapRoots) addCandidate(m);

  const allMaps = new Set([...mapColumns, ...mapRoots]);
  const projected: SqlPP[] = [];

  for (const name of candidateNames) {
    const hasDottedRule = policy.grants.some(
      g =>
        g.allow.some(p => p.trim().startsWith(`${name}.`)) ||
        (g.except ?? []).some(p => p.trim().startsWith(`${name}.`)),
    );
    if (allMaps.has(name) || hasDottedRule) {
      const mode = getMapAccessMode(policy, name);
      if (mode === 'none') continue;
      if (mode === 'full') {
        projected.push(
          sqlpp`${{ Raw: `${quoteIdent(ALIAS)}.${quoteIdent(name)}` }}`,
        );
      } else {
        const comp = renderMapComprehensionSql(policy, name, ALIAS);
        if (comp) {
          projected.push(sqlpp`${comp} AS ${{ Alias: name }}`);
        }
      }
    } else if (isFieldQueryAllowed(policy, name, allMaps)) {
      projected.push(
        sqlpp`${{ Raw: `${quoteIdent(ALIAS)}.${quoteIdent(name)}` }}`,
      );
    }
  }

  if (projected.length === 0) {
    const tsCol = getFirstTimestampColumn(chartConfig);
    projected.push(
      sqlpp`${{ Raw: `${quoteIdent(ALIAS)}.${quoteIdent(tsCol)}` }}`,
    );
  }

  return projected;
}

function unquoteIdentName(raw: string): string {
  const s = raw.trim();
  if (s.startsWith('`') && s.endsWith('`')) return s.slice(1, -1);
  if (s.startsWith('"') && s.endsWith('"')) return s.slice(1, -1);
  return s;
}

export async function renderRestrictedStringSelectList(
  list: string,
  chartConfig: BuilderChartConfigWithOptDateRange,
  ctx: RenderFilterContext,
): Promise<SqlPP[]> {
  const policy = ctx.securityContext!.fieldPolicy;
  const trimmed = list.trim();
  if (trimmed === '' || trimmed === '*' || trimmed === `${ALIAS}.*`) {
    return renderRestrictedStarProjection(chartConfig, ctx);
  }

  const { mapColumns } = await loadColumnsAndMapSet(chartConfig, ctx.metadata);
  const out: SqlPP[] = [];

  for (const item of splitAndTrimWithBracket(trimmed)) {
    if (item === '*' || item === `${ALIAS}.*`) {
      out.push(...(await renderRestrictedStarProjection(chartConfig, ctx)));
      continue;
    }

    let exprPart = item;
    let explicitAlias: string | undefined;
    const dq = DOUBLE_QUOTED_ALIAS.exec(item);
    const anyAs = !dq ? ANY_AS_ALIAS.exec(item) : null;
    if (dq) {
      exprPart = dq[1]!.trim();
      explicitAlias = dq[2]!;
    } else if (anyAs) {
      exprPart = anyAs[1]!.trim();
      explicitAlias = unquoteIdentName(anyAs[2]!);
    }

    const normalizedBare = exprPart.startsWith(`${ALIAS}.`)
      ? exprPart.slice(ALIAS.length + 1)
      : exprPart;

    if (BARE_COL_IDENT.test(normalizedBare)) {
      const colName = unquoteIdentName(normalizedBare);
      const hasDottedRule = policy.grants.some(
        g =>
          g.allow.some(p => p.trim().startsWith(`${colName}.`)) ||
          (g.except ?? []).some(p => p.trim().startsWith(`${colName}.`)),
      );
      if (mapColumns.has(colName) || hasDottedRule) {
        const mode = getMapAccessMode(policy, colName);
        if (mode === 'none') continue;
        const targetAlias = explicitAlias ?? colName;
        if (mode === 'full') {
          const ref = `${quoteIdent(ALIAS)}.${quoteIdent(colName)}`;
          out.push(
            explicitAlias
              ? sqlpp`${{ Raw: ref }} AS ${{ Alias: targetAlias }}`
              : sqlpp`${{ Raw: ref }}`,
          );
        } else {
          const comp = renderMapComprehensionSql(policy, colName, ALIAS);
          if (comp) {
            out.push(sqlpp`${comp} AS ${{ Alias: targetAlias }}`);
          }
        }
        continue;
      }

      if (!isFieldQueryAllowed(policy, colName, mapColumns)) {
        // Omit denied bare columns from string select lists so default source
        // table select expressions (e.g. `Timestamp, ServiceName, Body`) render
        // cleanly without exposing hidden columns.
        continue;
      }

      const ref = `${quoteIdent(ALIAS)}.${quoteIdent(colName)}`;
      if (explicitAlias) {
        out.push(sqlpp`${{ Raw: ref }} AS ${{ Alias: explicitAlias }}`);
      } else {
        const bare = BARE_ALIAS.exec(item);
        if (bare && SQLPP_RESERVED_WORDS.has(bare[2]!.toUpperCase())) {
          out.push(
            sqlpp`${{ Raw: rewriteMapSubscripts(bare[1]!) }} AS ${{ Alias: bare[2]! }}`,
          );
        } else {
          out.push(sqlpp`${{ Raw: ref }}`);
        }
      }
      continue;
    }

    assertSqlExpressionFieldsAllowed(exprPart, policy, {
      mapColumns,
      allowedAliases: ctx.allowedAliases,
    });

    const rewritten = rewriteMapSubscripts(exprPart);
    if (explicitAlias) {
      out.push(sqlpp`${{ Raw: rewritten }} AS ${{ Alias: explicitAlias }}`);
    } else if (item.includes('`') || /\s+as\s+\S+$/i.test(item)) {
      out.push(sqlpp`${{ Raw: rewritten }}`);
    } else if (rewritten === item && /^[A-Za-z_][\w.]*$/.test(item)) {
      out.push(sqlpp`${{ Raw: rewritten }}`);
    } else {
      out.push(sqlpp`${{ Raw: rewritten }} AS ${{ Alias: item }}`);
    }
  }

  if (out.length === 0) {
    const tsCol = getFirstTimestampColumn(chartConfig);
    out.push(sqlpp`${{ Raw: `${quoteIdent(ALIAS)}.${quoteIdent(tsCol)}` }}`);
  }
  return out;
}

export function collectSelectAliases(
  chartConfig: BuilderChartConfigWithOptDateRange,
): Set<string> {
  const aliases = new Set<string>([FIXED_TIME_BUCKET_EXPR_ALIAS]);
  if (Array.isArray(chartConfig.select)) {
    chartConfig.select.forEach((s, idx) => {
      if (s.alias?.trim()) aliases.add(s.alias.trim());
      aliases.add(couchbaseSelectItemAlias(s, idx));
    });
    for (const f of chartConfig.formulas ?? []) {
      if (f.alias?.trim()) aliases.add(f.alias.trim());
      if (f.expression?.trim()) aliases.add(f.expression.trim());
    }
  }
  return aliases;
}

export function validateBuilderClausesFieldSecurity(
  chartConfig: BuilderChartConfigWithOptDateRange,
  ctx: RenderFilterContext,
): void {
  const policy = ctx.securityContext?.fieldPolicy;
  if (!policy || policy.unrestricted) return;

  const baseAllowed = ctx.allowedAliases ?? new Set<string>();
  const selectAndLetAliases = new Set<string>([
    ...baseAllowed,
    ...collectSelectAliases(chartConfig),
  ]);

  if (chartConfig.sampleWeightExpression?.trim()) {
    assertSqlExpressionFieldsAllowed(
      chartConfig.sampleWeightExpression,
      policy,
      { mapColumns: ctx.mapColumns, allowedAliases: baseAllowed },
    );
  }

  if (isUsingGroupBy(chartConfig)) {
    for (const item of groupByItems(chartConfig)) {
      if (item.fromSelectAlias) continue;
      const exprOnly = item.source.replace(/\s+as\s+[^\s]+$/i, '').trim();
      assertSqlExpressionFieldsAllowed(exprOnly, policy, {
        mapColumns: ctx.mapColumns,
        allowedAliases: selectAndLetAliases,
      });
    }
  }

  if (
    isNonEmptyWhereExpr(chartConfig.having) &&
    (chartConfig.havingLanguage ?? 'sql') === 'sql'
  ) {
    assertSqlExpressionFieldsAllowed(chartConfig.having, policy, {
      mapColumns: ctx.mapColumns,
      allowedAliases: selectAndLetAliases,
    });
  }

  if (chartConfig.orderBy != null) {
    const rawItems =
      typeof chartConfig.orderBy === 'string'
        ? splitAndTrimWithBracket(chartConfig.orderBy)
        : chartConfig.orderBy.flatMap(s =>
            splitAndTrimWithBracket(s.valueExpression ?? ''),
          );
    for (const raw of rawItems) {
      const stripped = raw.replace(SORT_DIR, '').trim();
      if (!stripped || stripped === 'rand()') continue;
      const unq =
        stripped.startsWith('"') && stripped.endsWith('"')
          ? stripped.slice(1, -1)
          : stripped;
      if (selectAndLetAliases.has(unq)) continue;
      assertSqlExpressionFieldsAllowed(stripped, policy, {
        mapColumns: ctx.mapColumns,
        allowedAliases: selectAndLetAliases,
      });
    }
  }
}
