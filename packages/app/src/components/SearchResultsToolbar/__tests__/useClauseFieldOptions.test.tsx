import { Field } from '@couchbase-traces/common-utils/dist/core/metadata';
import {
  ColumnMeta,
  JSDataType,
} from '@couchbase-traces/common-utils/dist/query';
import { renderHook } from '@testing-library/react';

import { useClauseFieldOptions } from '@/components/SearchResultsToolbar/useClauseFieldOptions';
import { useAllFields } from '@/hooks/useMetadata';

jest.mock('@/hooks/useMetadata', () => ({
  useAllFields: jest.fn(),
}));

const column = (
  name: string,
  type: ColumnMeta['type'],
  hint?: ColumnMeta['hint'],
): ColumnMeta => ({
  name,
  type,
  ...(hint ? { hint } : {}),
});

const columns = [
  column('ServiceName', 'string', 'category'),
  column('Timestamp', 'string', 'datetime'),
  column('service-name', 'string'),
  column('my-map', 'object', 'map'),
];

function mockAllFields(
  data: Field[] | undefined,
  isFieldMetadataDisabled: boolean,
) {
  const result: ReturnType<typeof useAllFields> = {
    data,
    error: null,
    isError: false,
    isPending: false,
    isSuccess: true,
    isLoading: false,
    isFetching: false,
    isFieldMetadataDisabled,
    fieldsByTableConnection: new Map(),
    columnsByTableConnection: new Map(),
    errorsByTableConnection: new Map(),
    refetch: () => Promise.reject(new Error('unused')),
  };
  jest.mocked(useAllFields).mockReturnValue(result);
}

describe('useClauseFieldOptions', () => {
  it('quotes column names that are not bare identifiers', () => {
    mockAllFields(
      [
        { path: ['ServiceName'], type: 'string', jsType: JSDataType.String },
        {
          path: ['Timestamp'],
          type: 'string',
          hint: 'datetime',
          jsType: JSDataType.Date,
        },
        { path: ['service-name'], type: 'string', jsType: JSDataType.String },
        { path: ['my-map', 'k'], type: 'string', jsType: null },
      ],
      false,
    );

    const { result } = renderHook(() =>
      useClauseFieldOptions({ tableConnection: undefined, columns }),
    );

    expect(result.current).toEqual([
      'ServiceName',
      'Timestamp',
      "`my-map`['k']",
      '`service-name`',
    ]);
  });

  it('offers scalar columns when field metadata is disabled', () => {
    mockAllFields([], true);

    const { result } = renderHook(() =>
      useClauseFieldOptions({ tableConnection: undefined, columns }),
    );

    expect(result.current).toEqual([
      'ServiceName',
      'Timestamp',
      '`service-name`',
    ]);
  });
});
