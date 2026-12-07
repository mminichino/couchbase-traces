import {
  checkSqlFragment,
  collectSqlFragments,
  findInvalidSqlFragment,
  hasSqlComment,
  type SqlFragmentKind,
} from '@/couchbase/sqlFragment';
import {
  assertValidTimestampExpression,
  timestampExpressionError,
} from '@/couchbase/timestampExpr';

const ok = (text: string, kind: SqlFragmentKind = 'boolean') =>
  expect(checkSqlFragment(text, kind)).toEqual({ ok: true });
const bad = (text: string, kind: SqlFragmentKind = 'boolean') =>
  expect(checkSqlFragment(text, kind).ok).toBe(false);

describe('checkSqlFragment: accepted fragments', () => {
  it.each([
    "ServiceName = 'api'",
    "ServiceName = 'api' AND SeverityNumber >= 17",
    '(a = 1 OR b = 2) AND NOT (c IS NULL)',
    "Body LIKE '%error%'",
    "ServiceName IN ['a', 'b']",
    "ServiceName NOT IN ('a', 'b')",
    'Duration BETWEEN 1 AND 5',
    "ResourceAttributes['service.name'] = 'x'",
    '`weird field` != 4',
    "x = 'it''s'",
    "x = 'a -- not a comment'",
    "x = 'a; b'",
    "ANY t IN Tags SATISFIES t = 'x' END",
    "CASE WHEN a = 1 THEN 'y' ELSE 'n' END = 'y'",
    'a.b.c = 1',
    'LOWER(a) = LOWER($name)',
    'SeverityNumber > 3 + 4 * 2',
    'isTrue',
  ])('boolean: %s', text => ok(text));

  it('accepts select, group-by and order-by lists', () => {
    ok('Timestamp, ServiceName, Body', 'selectList');
    ok('*', 'selectList');
    ok('d.*, UPPER(Body) AS upper_body, ServiceName AS `svc`', 'selectList');
    ok('CAST(Duration AS STRING) AS d2', 'selectList');
    ok('ServiceName, SpanName', 'groupByList');
    ok('ServiceName AS service', 'groupByList');
    ok('Timestamp DESC, ServiceName ASC NULLS LAST', 'orderByList');
  });

  it('treats an empty fragment as valid', () => {
    ok('');
    ok('   ', 'selectList');
  });
});

describe('checkSqlFragment: breakout payloads', () => {
  it.each([
    '1=1) OR (1=1',
    '1=1) OR (1=1) --',
    'a = 1)) OR ((b = 2',
    '(a = 1',
    'a = 1)',
    "a = 'unterminated",
    'a = 1; DROP COLLECTION b.s.c',
    'a = 1 -- trailing',
    'a = 1 /* c */',
    '/* c */ a = 1',
    'a = 1 UNION SELECT * FROM `b`.`s`.`c`',
    'a IN (SELECT x FROM `b`.`s`.`c`)',
    'EXISTS (SELECT 1 FROM c)',
    'a = (SELECT RAW 1)',
    'a = 1 INTERSECT SELECT 1',
    'a = 1 EXCEPT SELECT 1',
    'a = 1 ORDER BY a',
    'a = 1 LIMIT 1',
    'a = 1 GROUP BY a',
    'a = 1 JOIN `c` ON KEYS 1',
    'a = 1 UNNEST b',
    'a IN system:keyspaces',
    'system:keyspaces',
    'a = (SELECT * FROM system:keyspaces)',
    'a = CURL("http://x")',
    "a = 1 ' OR '1'='1",
    'a = 1 EXPLAIN SELECT 1',
    'INFER `b`',
    'DELETE FROM c',
    '1',
    "'text'",
    'a + 1',
  ])('rejects boolean: %s', text => bad(text));

  it('rejects lists that smuggle clauses', () => {
    bad('a FROM c', 'selectList');
    bad('a, b) FROM (SELECT 1', 'selectList');
    bad('a; DROP COLLECTION x.y.z', 'groupByList');
    bad('a DESC LIMIT 5', 'orderByList');
    bad('(SELECT RAW 1)', 'selectList');
    bad('a -- x', 'orderByList');
  });

  it('never validates a raw statement', () => {
    bad('SELECT 1', 'rawStatement');
    bad('a = 1', 'rawStatement');
  });
});

describe('hasSqlComment', () => {
  it('ignores comment markers inside literals', () => {
    expect(hasSqlComment('a = \'--\' AND b = "/*" AND `c--d` = 1')).toBe(false);
    expect(hasSqlComment('a = 1 --x')).toBe(true);
    expect(hasSqlComment('a /* x */')).toBe(true);
  });
});

describe('collectSqlFragments', () => {
  it('collects every spliced fragment, honouring the language flags', () => {
    const frags = collectSqlFragments({
      where: 'a = 1',
      whereLanguage: 'sql',
      having: 'b = 2',
      filters: [
        { type: 'sql', condition: 'c = 3' },
        { type: 'sql_ast', left: 'd', operator: '=', right: "'x'" },
        { type: 'lucene', condition: 'e:f' },
      ],
      select: [
        {
          valueExpression: 'g',
          aggCondition: 'h = 1',
          aggConditionLanguage: 'sql',
        },
        {
          valueExpression: 'i',
          aggCondition: 'service:x',
          aggConditionLanguage: 'lucene',
        },
      ],
      groupBy: 'j',
      orderBy: 'k DESC',
    });
    expect(frags.map(f => f.location)).toEqual([
      'where',
      'having',
      'filters[0].condition',
      'filters[1].left',
      'filters[1].right',
      'select[0].valueExpression',
      'select[0].aggCondition',
      'select[1].valueExpression',
      'groupBy',
      'orderBy',
    ]);
  });

  it('skips lucene where clauses', () => {
    expect(
      collectSqlFragments({ where: 'service:x', whereLanguage: 'lucene' }),
    ).toEqual([]);
  });

  it('reports an unknown sql_ast operator and subquery CTEs as invalid', () => {
    expect(
      findInvalidSqlFragment({
        filters: [
          { type: 'sql_ast', left: 'a', operator: '= 1 OR 1 =', right: '1' },
        ],
      })?.fragment.location,
    ).toBe('filters[0].operator');
    expect(
      findInvalidSqlFragment({
        with: [{ name: 'c', sql: { sql: 'SELECT 1', params: {} } }],
      })?.fragment.location,
    ).toBe('with[0].sql');
  });

  it('recurses into CTE chart configs', () => {
    expect(
      findInvalidSqlFragment({
        with: [{ name: 'c', chartConfig: { where: '1=1) OR (1=1' } }],
      })?.fragment.location,
    ).toBe('with[0].chartConfig.where');
  });
});

describe('timestampExpressionError', () => {
  it.each([
    'Timestamp',
    'TimeUnix',
    '`ts`',
    'toDate(Timestamp), Timestamp',
    'a.b.c',
    '`my-field`',
    'toDate(`ts`), `ts`',
  ])('accepts %s', expr => {
    expect(timestampExpressionError(expr)).toBeNull();
  });

  it.each([
    '',
    '   ',
    undefined,
    'Timestamp) OR (1=1',
    'Timestamp; DROP COLLECTION a.b.c',
    'ts -- x',
    'toDate(a, b)',
    'now()',
    'a, b, c, d, e',
    '`a`b',
    "ts'",
    'ts OR 1=1',
    '`ts; DROP`',
  ])('rejects %p', expr => {
    expect(timestampExpressionError(expr)).not.toBeNull();
    expect(() => assertValidTimestampExpression(expr)).toThrow();
  });
});
