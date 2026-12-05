import lucene from '@hyperdx/lucene';

import { quoteIdent } from '@/couchbase/sqlpp';
import { encodeSpecialTokens, IMPLICIT_FIELD } from '@/queryParser';

import { DataApiError } from './errors';
import {
  type DslParamBag,
  escapeSqlLikeLiteral,
  resolveDslFieldExpr,
  wildcardToLikePattern,
} from './queryDslHelpers';

function decodeEncodedTokens(raw: string): string {
  return raw
    .replace(/CBT_BACKSLASH_LITERAL/g, '\\')
    .replace(/http_COLON_\/\//g, 'http://')
    .replace(/https_COLON_\/\//g, 'https://')
    .replace(/localhost_COLON_(\d{1,5})/g, 'localhost:$1')
    .replace(/CBT_COLON/g, ':')
    .replace(/\\"/g, '"');
}

export function compileLuceneQueryString(opts: {
  query: string;
  defaultField?: string;
  fields?: string[];
  defaultOperator: 'AND' | 'OR';
  alias: string;
  bag: DslParamBag;
}): string {
  const trimmed = opts.query.trim();
  if (trimmed === '' || trimmed === '*:*' || trimmed === '*') {
    return 'TRUE';
  }
  let ast: lucene.AST;
  try {
    ast = lucene.parse(encodeSpecialTokens(trimmed));
  } catch (err) {
    throw new DataApiError({
      status: 400,
      type: 'parsing_exception',
      reason: `Failed to parse query_string [${opts.query}]: ${err instanceof Error ? err.message : 'syntax error'}`,
    });
  }
  return renderLuceneAst(ast, opts);
}

function renderLuceneAst(
  node: lucene.AST | lucene.Node,
  opts: {
    defaultField?: string;
    fields?: string[];
    defaultOperator: 'AND' | 'OR';
    alias: string;
    bag: DslParamBag;
  },
): string {
  if ('left' in node && node.left != null) {
    const startNeg = 'start' in node && node.start === 'NOT';
    const leftSql = renderLuceneAst(node.left, opts);
    const wrappedLeft = startNeg
      ? `NOT IFMISSINGORNULL((${leftSql}), FALSE)`
      : leftSql;

    if (!('right' in node) || node.right == null) {
      return wrappedLeft;
    }
    const rightSql = renderLuceneAst(node.right, opts);
    const opRaw = String(node.operator ?? '<implicit>');
    if (opRaw === 'NOT' || opRaw === 'AND NOT') {
      return `(${wrappedLeft} AND NOT IFMISSINGORNULL((${rightSql}), FALSE))`;
    }
    if (opRaw === 'OR NOT') {
      return `(${wrappedLeft} OR NOT IFMISSINGORNULL((${rightSql}), FALSE))`;
    }
    const joinOp =
      opRaw === '<implicit>'
        ? opts.defaultOperator
        : opRaw === '||' || opRaw === 'OR'
          ? 'OR'
          : 'AND';
    return `(${wrappedLeft} ${joinOp} ${rightSql})`;
  }

  if (!('field' in node)) {
    return 'TRUE';
  }

  const rawField = node.field;
  const nodePrefix = 'prefix' in node ? node.prefix : undefined;
  const negated = nodePrefix === '-' || nodePrefix === '!';
  const targetFields =
    !rawField || rawField === IMPLICIT_FIELD
      ? opts.fields && opts.fields.length > 0
        ? opts.fields
        : opts.defaultField && opts.defaultField !== '*'
          ? [opts.defaultField]
          : null
      : [decodeEncodedTokens(rawField)];

  const wrapNeg = (sql: string) =>
    negated ? `NOT IFMISSINGORNULL((${sql}), FALSE)` : sql;

  if ('inclusive' in node && node.inclusive != null) {
    if (!targetFields || targetFields.length === 0) {
      throw new DataApiError({
        status: 400,
        type: 'parsing_exception',
        reason: 'Range clauses in query_string require a target field',
      });
    }
    const clauses = targetFields.map(f => {
      const expr = resolveDslFieldExpr(f, opts.alias);
      const parts: string[] = [];
      if (node.term_min !== '*') {
        const op =
          node.inclusive === 'both' || node.inclusive === 'left' ? '>=' : '>';
        const val = coerceScalar(decodeEncodedTokens(node.term_min));
        parts.push(`${expr} ${op} ${opts.bag.add(val)}`);
      }
      if (node.term_max !== '*') {
        const op =
          node.inclusive === 'both' || node.inclusive === 'right' ? '<=' : '<';
        const val = coerceScalar(decodeEncodedTokens(node.term_max));
        parts.push(`${expr} ${op} ${opts.bag.add(val)}`);
      }
      return parts.length > 0
        ? `(${parts.join(' AND ')})`
        : `${expr} IS VALUED`;
    });
    return wrapNeg(
      clauses.length === 1 ? clauses[0]! : `(${clauses.join(' OR ')})`,
    );
  }

  if (!('term' in node)) {
    return 'TRUE';
  }

  const rawTerm = decodeEncodedTokens(node.term);
  const quoted = Boolean(node.quoted);

  if (!targetFields) {
    const docAlias = quoteIdent(opts.alias);
    const pat = quoted
      ? `%${escapeSqlLikeLiteral(rawTerm.toLowerCase())}%`
      : `%${wildcardToLikePattern(rawTerm.toLowerCase())}%`;
    return wrapNeg(
      `LOWER(ENCODE_JSON(${docAlias})) LIKE ${opts.bag.add(pat)} ESCAPE "\\\\"`,
    );
  }

  const perField = targetFields.map(f => {
    const expr = resolveDslFieldExpr(f, opts.alias);
    if (!quoted && rawTerm === '*') {
      return `${expr} IS VALUED`;
    }
    if (!quoted && (rawTerm.includes('*') || rawTerm.includes('?'))) {
      const pat = wildcardToLikePattern(rawTerm.toLowerCase());
      return `LOWER(TOSTRING(${expr})) LIKE ${opts.bag.add(pat)} ESCAPE "\\\\"`;
    }
    if (quoted) {
      const pat = `%${escapeSqlLikeLiteral(rawTerm.toLowerCase())}%`;
      return `LOWER(TOSTRING(${expr})) LIKE ${opts.bag.add(pat)} ESCAPE "\\\\"`;
    }
    if (node.similarity != null) {
      throw new DataApiError({
        status: 400,
        type: 'parsing_exception',
        reason: `Unsupported fuzzy query_string term modifier on [${rawTerm}]`,
      });
    }
    const cmpMatch = /^(>=|<=|>|<)(.+)$/.exec(rawTerm);
    if (!quoted && cmpMatch) {
      const cmpOp = cmpMatch[1]!;
      const cmpVal = coerceScalar(cmpMatch[2]!.trim());
      return `${expr} ${cmpOp} ${opts.bag.add(cmpVal)}`;
    }
    const coerced = coerceScalar(rawTerm);
    const p = opts.bag.add(coerced);
    if (typeof coerced === 'string') {
      const pat = `%${escapeSqlLikeLiteral(coerced.toLowerCase())}%`;
      return `(${expr} = ${p} OR LOWER(TOSTRING(${expr})) LIKE ${opts.bag.add(pat)} ESCAPE "\\\\")`;
    }
    return `${expr} = ${p}`;
  });

  return wrapNeg(
    perField.length === 1 ? perField[0]! : `(${perField.join(' OR ')})`,
  );
}

function coerceScalar(s: string): string | number | boolean {
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(s)) {
    const n = Number(s);
    if (Number.isSafeInteger(n) || Number.isFinite(n)) return n;
  }
  return s;
}
