import type { ColumnType } from '@couchbase-traces/common-utils/dist/couchbase/columnType';
import { columnJsType } from '@couchbase-traces/common-utils/dist/query';

import { getAdhocCellCondition } from '@/components/DBTable/adhocCellCondition';

const columnType = (type: ColumnType) => ({
  _type: columnJsType(type),
  ...type,
});

const STRING = { type: 'string' } as const;
const UNSIGNED = { type: 'number', hint: 'unsigned' } as const;
const DATE = { type: 'string', hint: 'datetime' } as const;

describe('getAdhocCellCondition', () => {
  it('filters scalar cells on the column', () => {
    expect(
      getAdhocCellCondition('ServiceName', columnType(STRING), 'api', {}),
    ).toEqual({ key: 'ServiceName', value: 'api' });
    expect(
      getAdhocCellCondition('Duration', columnType(UNSIGNED), '42', {}),
    ).toEqual({ key: 'Duration', value: '42' });
    expect(
      getAdhocCellCondition('Day', columnType(STRING), '2026-10-15', {}),
    ).toEqual({ key: 'Day', value: '2026-10-15' });
  });

  it('filters on the expression behind an alias', () => {
    expect(
      getAdhocCellCondition('svc', columnType(STRING), 'api', {
        svc: 'ServiceName',
      }),
    ).toEqual({ key: 'ServiceName', value: 'api' });
  });

  it('quotes column names that are not bare identifiers', () => {
    expect(
      getAdhocCellCondition('x-host-header', columnType(STRING), 'h', {}),
    ).toEqual({ key: '`x-host-header`', value: 'h' });
  });

  it.each<[string, ColumnType]>([
    ['array', { type: 'array', items: { type: 'string' } }],
    ['map', { type: 'object', hint: 'map' }],
    ['object', { type: 'object' }],
  ])('offers no condition for %s cells', (_name, type) => {
    expect(getAdhocCellCondition('c', columnType(type), '["a"]', {})).toBe(
      undefined,
    );
  });

  it('offers no condition for datetime cells', () => {
    expect(
      getAdhocCellCondition(
        'Timestamp',
        columnType(DATE),
        '2026-10-15T12:00:00Z',
        {},
      ),
    ).toBe(undefined);
  });

  it('offers no condition for null cells', () => {
    expect(
      getAdhocCellCondition('ServiceName', columnType(STRING), null, {}),
    ).toBe(undefined);
  });
});
