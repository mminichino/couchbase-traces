// @ts-nocheck
import { ReactNode } from 'react';
import { ResolvedFilterValuesQuery } from '@couchbase-traces/common-utils/dist/filters';
import {
  ColumnMeta,
  JSDataType,
} from '@couchbase-traces/common-utils/dist/query';
import {
  AdhocDashboardFilter,
  SourceKind,
  TSource,
} from '@couchbase-traces/common-utils/dist/types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';

import {
  getSourcesWithKey,
  getSqlSourceColumnKeys,
  getSqlSourceKeys,
  getValueSuggestions,
  unionPreferScalars,
  useAdhocFilterOptions,
} from '@/components/AdhocDashboardFilter/useAdhocFilterOptions';
import {
  useMultipleAllFields,
  useMultipleGetKeyValues,
} from '@/hooks/useMetadata';
let mockSources: Partial<TSource>[] = [];

jest.mock('@/source', () => ({
  useSources: () => ({ data: mockSources }),
}));
jest.mock('@/queryAttribution', () => ({
  useMetadataQueryAttribution: () => undefined,
}));
jest.mock('@/hooks/useMetadata', () => ({
  useMultipleAllFields: jest.fn(),
  useMultipleGetKeyValues: jest.fn(() => ({
    data: undefined,
    isFetching: false,
    isError: false,
  })),
}));
const column = (
  name: string,
  type: ColumnMeta['type'],
  hint?: ColumnMeta['hint'],
): ColumnMeta => ({ name, type, ...(hint ? { hint } : {}) });

describe('getSqlSourceKeys', () => {
  it('offers scalar columns and the keys inside map and JSON columns, not the whole columns', () => {
    expect(
      getSqlSourceKeys(
        [
          { path: ['ServiceName'], type: 'string', jsType: JSDataType.String },
          {
            path: ['LogAttributes'],
            type: 'object',
            hint: 'map',
            jsType: JSDataType.Map,
          },
          { path: ['LogAttributes', '1'], type: 'string', jsType: null },
          { path: ['Body'], type: 'object', jsType: JSDataType.JSON },
          { path: ['Body', 'user.id'], type: 'string', jsType: null },
        ],
        [
          column('ServiceName', 'string', 'category'),
          column('LogAttributes', 'object', 'map'),
          column('Body', 'object'),
        ],
      ),
    ).toEqual(['ServiceName', "LogAttributes['1']", 'Body.`user`.`id`']);
  });

  it('leaves out DateTime keys, whose values never match toString()', () => {
    expect(
      getSqlSourceKeys(
        [
          {
            path: ['Timestamp'],
            type: 'string',
            hint: 'datetime',
            jsType: JSDataType.Date,
          },
          {
            path: ['Day'],
            type: 'string',
            jsType: JSDataType.Date,
          },
          {
            path: ['Body', 'ts'],
            type: 'string',
            hint: 'datetime',
            jsType: JSDataType.Date,
          },
        ],
        [
          column('Timestamp', 'string', 'datetime'),
          column('Day', 'string'),
          column('Body', 'object'),
        ],
      ),
    ).toEqual(['Day']);
  });

  it('keeps DateTime keys when the caller asks for every type', () => {
    expect(
      getSqlSourceKeys(
        [
          {
            path: ['Timestamp'],
            type: 'string',
            hint: 'datetime',
            jsType: JSDataType.Date,
          },
        ],
        [column('Timestamp', 'string', 'datetime')],
        () => true,
      ),
    ).toEqual(['Timestamp']);
  });
});

describe('unionPreferScalars', () => {
  it('lists scalar columns before nested map or JSON keys', () => {
    expect(
      unionPreferScalars([
        [
          "LogAttributes['zzz']",
          'ServiceName',
          "LogAttributes['aaa']",
          'SeverityText',
        ],
      ]),
    ).toEqual([
      'ServiceName',
      'SeverityText',
      "LogAttributes['aaa']",
      "LogAttributes['zzz']",
    ]);
  });
});

describe('getSqlSourceColumnKeys', () => {
  it('offers only the scalar columns', () => {
    expect(
      getSqlSourceColumnKeys([
        column('ServiceName', 'string', 'category'),
        column('LogAttributes', 'object', 'map'),
      ]),
    ).toEqual(['ServiceName']);
  });

  it('leaves out DateTime columns', () => {
    expect(
      getSqlSourceColumnKeys([
        column('Timestamp', 'string', 'datetime'),
        column('Day', 'string'),
      ]),
    ).toEqual(['Day']);
  });

  it('quotes column names that are not bare identifiers', () => {
    expect(getSqlSourceColumnKeys([column('service-name', 'String')])).toEqual([
      '`service-name`',
    ]);
  });
});

describe('getValueSuggestions', () => {
  it('deduplicates scalar values and leaves out map and JSON values', () => {
    const mapValue = JSON.parse('{"service.name":"api"}');
    expect(
      getValueSuggestions([
        { key: 'ResourceAttributes', value: [mapValue, 'b', 'a'] },
        { key: 'ResourceAttributes', value: ['a', JSON.parse('null')] },
      ]),
    ).toEqual(['a', 'b']);
  });
});

describe('getSourcesWithKey', () => {
  const sources = [{ id: 'logs' }, { id: 'traces' }];

  it('looks up a key no source is known to have in every source', () => {
    expect(
      getSourcesWithKey(sources, new Map([['logs', ['ServiceName']]]), 'typed'),
    ).toEqual(sources);
  });
});

describe('useAdhocFilterOptions', () => {
  const DATE_RANGE: [Date, Date] = [
    new Date('2026-01-01T00:00:00Z'),
    new Date('2026-01-01T01:00:00Z'),
  ];
  const source = (id: string, kind: SourceKind): Partial<TSource> => ({
    id,
    kind,
    connection: 'conn',
    from: { databaseName: 'default', tableName: id },
    timestampValueExpression: 'Timestamp',
  });
  const filter = (
    sourceType: AdhocDashboardFilter['sourceType'],
    sources: string[],
  ): AdhocDashboardFilter => ({
    id: 'f',
    type: 'ADHOC',
    name: 'Conditions',
    sourceType,
    sources,
    isVariableEnabled: true,
  });

  /** `useMultipleAllFields` with the given columns per source, by index. */
  const mockAllFields = (
    columnsBySource: ColumnMeta[][],
    { isLoading = false } = {},
  ) =>
    jest.mocked(useMultipleAllFields).mockReturnValue({
      fieldsByTableConnection: new Map(),
      columnsByTableConnection: new Map(columnsBySource.entries()),
      isFieldMetadataDisabled: true,
      isLoading,
      isError: false,
    } as unknown as ReturnType<typeof useMultipleAllFields>);

  const renderOptions = (
    adhocFilter: AdhocDashboardFilter,
    key = 'SeverityText',
    suggestionsWhere?: ResolvedFilterValuesQuery,
  ) => {
    const queryClient = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    return renderHook(
      () =>
        useAdhocFilterOptions(adhocFilter, key, DATE_RANGE, suggestionsWhere),
      { wrapper },
    );
  };

  beforeEach(() => {
    mockAllFields([]);
  });

  const lastSqlLookup = () =>
    jest.mocked(useMultipleGetKeyValues).mock.calls.at(-1)!;

  it('waits for keys, then looks up values only in the sources that have the key', () => {
    mockSources = [
      source('logs', SourceKind.Log),
      source('traces', SourceKind.Trace),
    ];
    mockAllFields([], { isLoading: true });
    const { result, rerender } = renderOptions(
      filter('sql', ['logs', 'traces']),
    );

    expect(lastSqlLookup()[0].keys).toEqual([]);
    expect(result.current.values.isLoading).toBe(true);

    mockAllFields([
      [column('SeverityText', 'string', 'category')],
      [column('SpanName', 'string', 'category')],
    ]);
    rerender();

    expect(result.current.keys.data).toEqual(['SeverityText', 'SpanName']);
    const [{ chartConfigs, keys }] = lastSqlLookup();
    expect(keys).toEqual(['SeverityText']);
    expect(chartConfigs).toEqual([expect.objectContaining({ source: 'logs' })]);
  });

  it('reads keys and values only from rows matching its condition', () => {
    mockSources = [
      { ...source('logs', SourceKind.Log), implicitColumnExpression: 'Body' },
    ];
    mockAllFields([[column('SeverityText', 'string', 'category')]]);
    const suggestionsWhere = {
      where: 'Namespace:$namespace',
      whereLanguage: 'lucene' as const,
    };
    renderOptions(filter('sql', ['logs']), 'SeverityText', suggestionsWhere);

    expect(jest.mocked(useMultipleAllFields).mock.calls.at(-1)![1]).toEqual(
      expect.objectContaining({
        conditions: [
          expect.objectContaining({
            ...suggestionsWhere,
            implicitColumnExpression: 'Body',
          }),
        ],
      }),
    );
    expect(lastSqlLookup()[0].chartConfigs).toEqual([
      expect.objectContaining(suggestionsWhere),
    ]);
  });

  it('reads every row when its condition is blank', () => {
    mockSources = [source('logs', SourceKind.Log)];
    mockAllFields([[column('SeverityText', 'string', 'category')]]);
    renderOptions(filter('sql', ['logs']), 'SeverityText', {
      where: '  ',
      whereLanguage: 'sql',
    });

    expect(
      jest.mocked(useMultipleAllFields).mock.calls.at(-1)![1]?.conditions,
    ).toBeUndefined();
  });

  it('quotes a map column name that is not a bare identifier', () => {
    mockSources = [source('logs', SourceKind.Log)];
    mockAllFields([[column('log-attributes', 'Map(String, String)')]]);
    renderOptions(filter('sql', ['logs']), "log-attributes['service']");

    expect(lastSqlLookup()[0].keys).toEqual(["`log-attributes`['service']"]);
  });
});
