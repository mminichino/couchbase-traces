import {
  type ColumnMeta,
  type ColumnType,
  isDateColumn,
  isMapColumn,
  isNumericColumn,
} from '@/couchbase/columnType';

export enum JSDataType {
  Array = 'array',
  Date = 'date',
  Map = 'map',
  Number = 'number',
  String = 'string',
  Tuple = 'tuple',
  Bool = 'bool',
  JSON = 'json',
  Dynamic = 'dynamic', // json type will store anything as Dynamic type by default
}

type Typed = Pick<ColumnType, 'type' | 'hint'>;

/**
 * The UI's data type for a column. A hint decides first, since it survives a
 * NULL-only result; a NULL-only column with no hint reads as a string.
 */
export const columnJsType = (
  c: Typed | null | undefined,
): JSDataType | null => {
  if (c == null) return null;
  if (isNumericColumn(c)) return JSDataType.Number;
  if (isDateColumn(c)) return JSDataType.Date;
  if (isMapColumn(c)) return JSDataType.Map;
  switch (c.type) {
    case 'boolean':
      return JSDataType.Bool;
    case 'string':
    case 'null':
    case 'missing':
      return JSDataType.String;
    case 'array':
      return JSDataType.Array;
    case 'object':
      return JSDataType.JSON;
    default:
      return null;
  }
};

export const isJSDataTypeJSONStringifiable = (
  dataType: JSDataType | null | undefined,
) => {
  return (
    dataType === JSDataType.Map ||
    dataType === JSDataType.Array ||
    dataType === JSDataType.JSON ||
    dataType === JSDataType.Tuple ||
    dataType === JSDataType.Dynamic
  );
};

/** Types that hold structure rather than a filterable value. */
const NON_SCALAR_JS_DATA_TYPES = [
  JSDataType.Map,
  JSDataType.JSON,
  JSDataType.Array,
  JSDataType.Tuple,
];

/**
 * Unlike !isJSDataTypeJSONStringifiable, Dynamic (JSON subfields) and
 * unrecognized (null) types count as scalar.
 */
export const isJSDataTypeScalar = (dataType: JSDataType | null) =>
  dataType == null || !NON_SCALAR_JS_DATA_TYPES.includes(dataType);

export const columnSearchType = (
  c: ColumnType,
): {
  type: JSDataType | null;
  isArray: boolean;
} => {
  let jsType = columnJsType(c);
  const isArray = jsType === JSDataType.Array;

  if (jsType === JSDataType.Map) {
    throw new Error('Map types cannot be searched with Lucene.');
  } else if (jsType === JSDataType.Date) {
    jsType = JSDataType.Number;
  } else if (jsType === JSDataType.Array && c.items) {
    jsType = columnJsType(c.items);
  }

  return { type: jsType, isArray };
};

export function filterColumnMetaByType(
  meta: Array<ColumnMeta>,
  types: JSDataType[],
): Array<ColumnMeta> {
  return meta.filter(column => {
    const jsType = columnJsType(column);
    return jsType != null && types.includes(jsType);
  });
}

export function inferTimestampColumn(meta: Array<ColumnMeta>) {
  return filterColumnMetaByType(meta, [JSDataType.Date])[0];
}

export function inferNumericColumn(meta: Array<ColumnMeta>) {
  return filterColumnMetaByType(meta, [JSDataType.Number]);
}
