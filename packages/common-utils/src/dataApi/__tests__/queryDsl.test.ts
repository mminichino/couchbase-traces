import { DataApiError } from '@/dataApi/errors';
import { compileQueryDsl } from '@/dataApi/queryDsl';

describe('compileQueryDsl', () => {
  it('compiles match_all and match_none', () => {
    expect(compileQueryDsl({ match_all: {} })).toEqual({
      statement: 'TRUE',
      parameters: {},
    });
    expect(compileQueryDsl({ match_none: {} })).toEqual({
      statement: 'FALSE',
      parameters: {},
    });
  });

  it('compiles term, terms, exists, ids, prefix, wildcard, and range with named parameters', () => {
    const termRes = compileQueryDsl({
      term: { 'ServiceName.keyword': 'checkout' },
    });
    expect(termRes.statement).toContain('IFMISSING');
    expect(termRes.statement).toContain('$q0');
    expect(termRes.parameters).toEqual({ q0: 'checkout' });

    const termsRes = compileQueryDsl({
      terms: { SeverityText: ['ERROR', 'FATAL'] },
    });
    expect(termsRes.statement).toContain('IN $q0');
    expect(termsRes.parameters).toEqual({ q0: ['ERROR', 'FATAL'] });

    const existsRes = compileQueryDsl({
      exists: { field: 'ResourceAttributes.service.name' },
    });
    expect(existsRes.statement).toContain('IS VALUED');

    const idsRes = compileQueryDsl({ ids: { values: ['doc-1', 'doc-2'] } });
    expect(idsRes).toEqual({
      statement: 'META(`d`).id IN $q0',
      parameters: { q0: ['doc-1', 'doc-2'] },
    });

    const prefixRes = compileQueryDsl({ prefix: { Body: 'err_50%' } });
    expect(prefixRes.parameters).toEqual({ q0: 'err\\_50\\%%' });

    const wildcardRes = compileQueryDsl({
      wildcard: { host: { value: 'prod-*_?', case_insensitive: true } },
    });
    expect(wildcardRes.parameters).toEqual({
      q0: 'prod-%\\__',
    });

    const rangeRes = compileQueryDsl({
      range: { Duration: { gte: 100, lt: 5000 } },
    });
    expect(rangeRes).toEqual({
      statement: '(`d`.`Duration` >= $q0 AND `d`.`Duration` < $q1)',
      parameters: { q0: 100, q1: 5000 },
    });
  });

  it('compiles match, match_phrase, query_string, and nested bool with must_not and minimum_should_match', () => {
    const boolRes = compileQueryDsl({
      bool: {
        must: [
          { match: { Body: { query: 'timeout retry', operator: 'and' } } },
        ],
        filter: { term: { ServiceName: 'payments' } },
        must_not: [{ term: { env: 'dev' } }],
        should: [
          { match_phrase: { Body: 'connection reset' } },
          { query_string: { query: 'SeverityNumber:>=17 AND NOT debug' } },
          { term: { region: 'us-east-1' } },
        ],
        minimum_should_match: 2,
      },
    });

    expect(boolRes.statement).toContain('NOT IFMISSINGORNULL');
    expect(boolRes.statement).toContain('>= 2');
    expect(Object.keys(boolRes.parameters).length).toBeGreaterThanOrEqual(6);

    // Additional query_string, bool, term, match, and minimum_should_match branches
    const seenFields: string[] = [];
    expect(compileQueryDsl(undefined)).toEqual({
      statement: 'TRUE',
      parameters: {},
    });
    expect(compileQueryDsl({})).toEqual({ statement: 'TRUE', parameters: {} });
    expect(compileQueryDsl({ bool: {} }).statement).toBe('TRUE');
    expect(
      compileQueryDsl({
        bool: {
          should: [
            { term: { _id: 'x' } },
            { term: { a: { value: 'B', case_insensitive: true } } },
          ],
          minimum_should_match: '50%',
        },
      }).statement,
    ).toContain('OR');
    expect(
      compileQueryDsl({
        bool: {
          should: [{ match: { count: 42 } }],
          minimum_should_match: 5,
        },
      }).statement,
    ).toBe('FALSE');
    expect(
      compileQueryDsl(
        {
          query_string: {
            query:
              'status:[200 TO 299] AND "exact msg" OR host:web-* AND NOT -tag:*',
            fields: ['Body', 'ServiceName'],
            default_operator: 'AND',
          },
        },
        { onFieldReferenced: f => seenFields.push(f) },
      ).statement,
    ).toContain('AND');
    expect(seenFields).toContain('Body');
    expect(
      compileQueryDsl({
        query_string: { query: 'bareword "quoted bare"' },
      }).statement,
    ).toContain('ENCODE_JSON');
  });

  it('rejects unknown or unsupported Query DSL clauses with 400 parsing_exception', () => {
    for (const bad of [
      'not-an-object',
      { term: { a: 1 }, match: { b: 'x' } },
      { fuzzy: { Body: 'err' } },
      { regexp: { Body: '.*' } },
      { script: { script: 'true' } },
      { nested: { path: 'a', query: { match_all: {} } } },
      { range: { x: { gt: 1, gte: 2 } } },
      { range: { x: {} } },
      { range: { x: { badBound: 1 } } },
      { terms: { x: 'not-array' } },
      { ids: { values: 'not-array' } },
      { exists: { field: '' } },
      { bool: { unknown_key: [] } },
      {
        bool: { minimum_should_match: 'invalid%', should: [{ match_all: {} }] },
      },
      { query_string: { query: 'a:b~2', default_field: 'a' } },
    ]) {
      expect(() => compileQueryDsl(bad)).toThrow(DataApiError);
    }
  });
});
