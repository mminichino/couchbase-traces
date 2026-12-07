import type { Metadata, TableConnection } from '@/core/metadata';
import { CouchbaseQueryError } from '@/couchbase/errors';
import {
  containsCurlCall,
  containsSqlSubqueryOrKeyspaceKeyword,
} from '@/couchbase/explainKeyspaces';
import { tokenizeSqlpp } from '@/couchbase/fieldRefs';
import { rewriteSqlFragment } from '@/couchbase/mapAccess';
import { CouchbaseSearchBuilder } from '@/couchbase/serializer';
import { type SqlPP, sqlpp } from '@/couchbase/sqlpp';

import type { PrincipalContext, RowFilterSpec } from './privileges';

export type ResolvedTemplateValue =
  | { status: 'value'; value: string | string[] }
  | { status: 'missing' }
  | { status: 'invalid'; error: string };

export function resolveTemplateVariable(
  rawPlaceholder: string,
  principal?: PrincipalContext | null,
): ResolvedTemplateValue {
  const key = rawPlaceholder.trim();
  if (key === 'user.email') {
    const v = principal?.email?.trim();
    return v ? { status: 'value', value: v } : { status: 'missing' };
  }
  if (key === 'user.name') {
    const v = principal?.name?.trim();
    return v ? { status: 'value', value: v } : { status: 'missing' };
  }
  // Team ids only. Names are mutable, so a rename would silently change what a
  // filter matches; `memberTeamIds` is built from immutable ids (see
  // api/rbac/resolve.ts) and is never extended with names here.
  if (key === 'user.teams') {
    const teams = principal?.memberTeamIds?.filter(Boolean) ?? [];
    return teams.length > 0
      ? { status: 'value', value: [...new Set(teams)] }
      : { status: 'missing' };
  }
  if (key === 'team.id') {
    const id = principal?.activeTeamId?.trim();
    return id ? { status: 'value', value: id } : { status: 'missing' };
  }
  if (key.startsWith('user.attributes.')) {
    const attrName = key.slice('user.attributes.'.length).trim();
    if (!attrName || !/^[a-zA-Z0-9._:-]+$/.test(attrName)) {
      return {
        status: 'invalid',
        error: `Invalid attribute key in row filter template "{{${rawPlaceholder}}}"`,
      };
    }
    const attrs = principal?.attributes;
    if (!attrs || !Object.prototype.hasOwnProperty.call(attrs, attrName)) {
      return { status: 'missing' };
    }
    // Safe property lookup avoiding prototype traversal.
    const found = Object.entries(attrs).find(([k]) => k === attrName)?.[1];
    if (found == null) return { status: 'missing' };
    if (Array.isArray(found)) {
      const nonEmpty = found.filter(s => s.length > 0);
      return nonEmpty.length > 0
        ? { status: 'value', value: nonEmpty }
        : { status: 'missing' };
    }
    return found.length > 0
      ? { status: 'value', value: found }
      : { status: 'missing' };
  }
  return {
    status: 'invalid',
    error: `Unsupported row filter template placeholder "{{${rawPlaceholder}}}"`,
  };
}

function assertNoUnclosedBraces(expr: string): void {
  const openCount = (expr.match(/\{\{/g) ?? []).length;
  const closeCount = (expr.match(/\}\}/g) ?? []).length;
  if (openCount !== closeCount) {
    throw new CouchbaseQueryError(
      'PARSING_FAILED',
      'Unbalanced {{...}} template placeholder in row filter',
      expr,
    );
  }
}

function coerceSqlppTemplateParam(
  val: string | string[],
  precedingSql: string,
): string | string[] {
  const isInRhs = /\bIN\s*$/i.test(precedingSql);
  if (isInRhs) {
    return Array.isArray(val) ? val : [val];
  }
  if (Array.isArray(val) && val.length === 1) {
    return val[0]!;
  }
  return val;
}

function compileSqlppRowFilter(
  expression: string,
  principal?: PrincipalContext | null,
): SqlPP {
  const trimmed = expression.trim();
  if (!trimmed) {
    throw new CouchbaseQueryError(
      'PARSING_FAILED',
      'Row filter expression cannot be empty',
      expression,
    );
  }
  assertNoUnclosedBraces(trimmed);

  // Walk SQL++ text, replacing `'{{...}}'`, `"{{...}}"`, partial quoted strings
  // containing `{{...}}`, and bare `{{...}}` with bound `$param` placeholders.
  let missingAttr = false;
  const chunks: Array<
    { kind: 'raw'; sql: string } | { kind: 'param'; val: unknown }
  > = [];
  let rawBuf = '';
  let i = 0;

  const flushRaw = () => {
    if (rawBuf) {
      chunks.push({ kind: 'raw', sql: rawBuf });
      rawBuf = '';
    }
  };

  const resolveOrThrow = (inner: string): string | string[] | null => {
    const res = resolveTemplateVariable(inner, principal);
    if (res.status === 'invalid') {
      throw new CouchbaseQueryError('PARSING_FAILED', res.error, expression);
    }
    if (res.status === 'missing') {
      missingAttr = true;
      return null;
    }
    return res.value;
  };

  while (i < trimmed.length) {
    const ch = trimmed.charAt(i);
    if (ch === '`') {
      let end = i + 1;
      while (end < trimmed.length) {
        if (trimmed.charAt(end) === '`' && trimmed.charAt(end + 1) === '`')
          end += 2;
        else if (trimmed.charAt(end) === '`') break;
        else end++;
      }
      if (end >= trimmed.length) {
        throw new CouchbaseQueryError(
          'PARSING_FAILED',
          'Unclosed backtick identifier in row filter',
          expression,
        );
      }
      const identSlice = trimmed.slice(i, end + 1);
      if (identSlice.includes('{{')) {
        throw new CouchbaseQueryError(
          'PARSING_FAILED',
          'Template placeholders are not allowed inside SQL++ identifiers',
          expression,
        );
      }
      rawBuf += identSlice;
      i = end + 1;
      continue;
    }

    if (ch === "'" || ch === '"') {
      const quote = ch;
      let end = i + 1;
      let content = '';
      while (end < trimmed.length) {
        if (trimmed.charAt(end) === '\\' && end + 1 < trimmed.length) {
          content += trimmed.charAt(end + 1);
          end += 2;
          continue;
        }
        if (
          trimmed.charAt(end) === quote &&
          trimmed.charAt(end + 1) === quote
        ) {
          content += quote;
          end += 2;
          continue;
        }
        if (trimmed.charAt(end) === quote) break;
        content += trimmed.charAt(end);
        end++;
      }
      if (end >= trimmed.length) {
        throw new CouchbaseQueryError(
          'PARSING_FAILED',
          'Unclosed string literal in row filter',
          expression,
        );
      }
      if (!content.includes('{{')) {
        rawBuf += trimmed.slice(i, end + 1);
        i = end + 1;
        continue;
      }

      const wholeMatch = /^\{\{([^{}]+)\}\}$/.exec(content.trim());
      if (wholeMatch && content.trim() === content) {
        const val = resolveOrThrow(wholeMatch[1]!);
        const coerced =
          val !== null ? coerceSqlppTemplateParam(val, rawBuf) : '';
        flushRaw();
        chunks.push({ kind: 'param', val: coerced });
      } else {
        // Partial string template e.g. `'svc-{{user.attributes.env}}'` -> concatenation of params
        flushRaw();
        const parts: Array<{ kind: 'param'; val: unknown }> = [];
        let lastIdx = 0;
        const re = /\{\{([^{}]+)\}\}/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(content)) !== null) {
          if (m.index > lastIdx) {
            parts.push({ kind: 'param', val: content.slice(lastIdx, m.index) });
          }
          const resolved = resolveOrThrow(m[1]!);
          const scalar = Array.isArray(resolved)
            ? resolved.join(',')
            : (resolved ?? '');
          parts.push({ kind: 'param', val: scalar });
          lastIdx = m.index + m[0].length;
        }
        if (lastIdx < content.length) {
          parts.push({ kind: 'param', val: content.slice(lastIdx) });
        }
        chunks.push({ kind: 'raw', sql: '(' });
        parts.forEach((part, idx) => {
          if (idx > 0) chunks.push({ kind: 'raw', sql: ' || ' });
          chunks.push(part);
        });
        chunks.push({ kind: 'raw', sql: ')' });
      }
      i = end + 1;
      continue;
    }

    if (ch === '{' && trimmed[i + 1] === '{') {
      const closeIdx = trimmed.indexOf('}}', i + 2);
      if (closeIdx === -1) {
        throw new CouchbaseQueryError(
          'PARSING_FAILED',
          'Unclosed {{ template placeholder in row filter',
          expression,
        );
      }
      const inner = trimmed.slice(i + 2, closeIdx);
      const val = resolveOrThrow(inner);
      const coerced = val !== null ? coerceSqlppTemplateParam(val, rawBuf) : '';
      flushRaw();
      chunks.push({ kind: 'param', val: coerced });
      i = closeIdx + 2;
      continue;
    }

    rawBuf += ch;
    i++;
  }
  flushRaw();

  if (missingAttr) {
    return sqlpp`(1 = 0)`;
  }

  let acc: SqlPP = { statement: '', parameters: {} };
  for (const chunk of chunks) {
    if (chunk.kind === 'raw') {
      const rewritten = rewriteSqlFragment(chunk.sql);
      acc = sqlpp`${acc}${{ Raw: rewritten }}`;
    } else {
      acc = sqlpp`${acc}${{ Param: chunk.val }}`;
    }
  }

  const finalStmt = acc.statement.trim();
  if (
    finalStmt.includes(';') ||
    containsCurlCall(finalStmt) ||
    containsSqlSubqueryOrKeyspaceKeyword(finalStmt) ||
    tokenizeSqlpp(finalStmt) === null
  ) {
    throw new CouchbaseQueryError(
      'PARSING_FAILED',
      'Row filter SQL++ expression contains forbidden keywords, semicolons, or invalid syntax',
      expression,
    );
  }

  return sqlpp`(${acc})`;
}

async function compileLuceneRowFilter(
  expression: string,
  opts: RowPolicyCompileOptions,
): Promise<SqlPP> {
  const trimmed = expression.trim();
  if (!trimmed) {
    throw new CouchbaseQueryError(
      'PARSING_FAILED',
      'Row filter expression cannot be empty',
      expression,
    );
  }
  assertNoUnclosedBraces(trimmed);

  let missingAttr = false;
  let tokSeq = 0;
  const tokenValues = new Map<string, string>();

  // Match `"{{...}}"` or bare `{{...}}` and replace with safe alphanumeric
  // sentinels BEFORE `lucene.parse()` so untrusted user attributes can never
  // inject Lucene boolean operators, quotes, parentheses, or wildcards.
  const sanitized = trimmed.replace(
    /"\{\{([^{}]+)\}\}"|\{\{([^{}]+)\}\}/g,
    (_full, quotedInner: string | undefined, bareInner: string | undefined) => {
      const inner = (quotedInner ?? bareInner ?? '').trim();
      const res = resolveTemplateVariable(inner, opts.principal);
      if (res.status === 'invalid') {
        throw new CouchbaseQueryError('PARSING_FAILED', res.error, expression);
      }
      if (res.status === 'missing') {
        missingAttr = true;
        const dummy = `__cbt_rls_missing_${tokSeq++}__`;
        tokenValues.set(dummy, '');
        return dummy;
      }
      if (Array.isArray(res.value)) {
        const subTokens = res.value.map(item => {
          const tok = `__cbt_rls_tok_${tokSeq++}__`;
          tokenValues.set(tok, item);
          return tok;
        });
        return subTokens.length === 1
          ? subTokens[0]!
          : `(${subTokens.join(' OR ')})`;
      }
      const tok = `__cbt_rls_tok_${tokSeq++}__`;
      tokenValues.set(tok, res.value);
      return tok;
    },
  );

  if (missingAttr) {
    return sqlpp`(1 = 0)`;
  }

  let built: SqlPP;
  try {
    const builder = new CouchbaseSearchBuilder(sanitized, {
      metadata: opts.metadata,
      tc: {
        connectionId: opts.tableConnection.connectionId,
        databaseName: opts.tableConnection.databaseName,
        scopeName: opts.tableConnection.scopeName ?? 'default',
        tableName: opts.tableConnection.tableName,
      },
      alias: opts.alias ?? 'd',
      implicitColumnExpression: opts.implicitColumnExpression,
      bodyExpression: opts.bodyExpression,
      tokenValues,
    });
    built = await builder.build();
  } catch (err) {
    if (err instanceof CouchbaseQueryError) throw err;
    throw new CouchbaseQueryError(
      'PARSING_FAILED',
      `Invalid Lucene row filter: ${err instanceof Error ? err.message : String(err)}`,
      expression,
    );
  }

  if (!built.statement.trim()) {
    throw new CouchbaseQueryError(
      'PARSING_FAILED',
      'Lucene row filter compiled to an empty predicate',
      expression,
    );
  }
  return sqlpp`(${built})`;
}

export interface RowPolicyCompileOptions {
  principal?: PrincipalContext | null;
  metadata: Metadata;
  tableConnection: TableConnection;
  alias?: string;
  implicitColumnExpression?: string;
  bodyExpression?: string;
}

export async function compileSingleRowFilter(
  spec: RowFilterSpec,
  opts: RowPolicyCompileOptions,
): Promise<SqlPP> {
  if (spec.language === 'sqlpp') {
    return compileSqlppRowFilter(spec.expression, opts.principal);
  }
  return compileLuceneRowFilter(spec.expression, opts);
}

/**
 * Compiles all matching `RowFilterSpec` grants on a source into a single OR-union
 * SQL++ predicate per Phase A4 / Spike S3:
 * - If `unrestricted` is true (any matching grant had `rowFilter == null`), returns `null`.
 * - If `rowFilters` is empty while `!unrestricted`, fails closed with `(1 = 0)`.
 * - Otherwise returns `((<grant_0>) OR (<grant_1>) ...)`.
 */
export async function compileRowPolicy(
  rowFilters: readonly RowFilterSpec[],
  unrestricted: boolean,
  opts: RowPolicyCompileOptions,
): Promise<SqlPP | null> {
  if (unrestricted) return null;
  if (rowFilters.length === 0) return sqlpp`(1 = 0)`;

  const compiled = await Promise.all(
    rowFilters.map(rf => compileSingleRowFilter(rf, opts)),
  );
  if (compiled.length === 1) {
    return compiled[0]!;
  }
  let unioned = compiled[0]!;
  for (const item of compiled.slice(1)) {
    unioned = sqlpp`${unioned} OR ${item}`;
  }
  return sqlpp`(${unioned})`;
}
