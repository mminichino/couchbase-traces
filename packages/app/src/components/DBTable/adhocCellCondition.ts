import { quoteResultColumnNameIfNeeded } from '@couchbase-traces/common-utils/dist/core/metadata';
import type { ColumnType as CbColumnType } from '@couchbase-traces/common-utils/dist/couchbase/columnType';
import { isAdhocComparableDataType } from '@couchbase-traces/common-utils/dist/filters';
import {
  isJSDataTypeScalar,
  type JSDataType,
} from '@couchbase-traces/common-utils/dist/query';

type ColumnType = Partial<Pick<CbColumnType, 'type' | 'hint'>> & {
  _type: JSDataType | null;
};

/**
 * The `key = value` that clicking a search tile cell adds to an ad hoc filter,
 * which compares the value with `toString(key)`. Undefined when the cell can't
 * match that: structured values, which the table renders as JSON, and
 * DateTimes, which it renders as ISO UTC rather than in the column's timezone.
 */
export function getAdhocCellCondition(
  column: string,
  columnType: ColumnType | undefined,
  cellValue: unknown,
  aliasMap: Record<string, string> | undefined,
): { key: string; value: string } | undefined {
  const jsType = columnType?._type ?? null;
  if (
    cellValue == null ||
    !isJSDataTypeScalar(jsType) ||
    !isAdhocComparableDataType(columnType ?? {})
  ) {
    return undefined;
  }
  const value = String(cellValue);
  return {
    key: aliasMap?.[column] ?? quoteResultColumnNameIfNeeded(column),
    value,
  };
}
