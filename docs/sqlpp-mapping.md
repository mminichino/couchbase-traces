# SQL++ mapping

Generated from `MAPPINGS` in `packages/common-utils/src/couchbase/functions.ts`.

| Source | SQL++ | Builder | Notes |
|---|---|---|---|
| `count()` | COUNT(*) | `count` |  |
| `count(x)` | COUNT(x) | `countOf` |  |
| `countIf` | COUNT(CASE WHEN c THEN 1 END) | `countIf` |  |
| `sumIf` | IFNULL(SUM(CASE WHEN c THEN x END), 0) | `sumIf` |  |
| `avgIf` | AVG(CASE WHEN c THEN x END) | `aggIf` | AVG |
| `minIf` | MIN(CASE WHEN c THEN x END) | `aggIf` | MIN |
| `maxIf` | MAX(CASE WHEN c THEN x END) | `aggIf` | MAX |
| `uniq` | COUNT(DISTINCT x) | `uniq` |  |
| `uniqExact` | COUNT(DISTINCT x) | `uniq` | exact |
| `quantile` | linear interpolation over ARRAY_SORT(ARRAY_AGG(...)) | `quantile` | exact; 1% tolerance vs approximate quantile |
| `quantileIf` | quantile with a CASE condition | `quantile` |  |
| `quantiles` | one quantile expression per level | `quantile` |  |
| `quantileTDigestWeighted` | exact linear interpolation | `quantile` | t-digest is approximate |
| `quantileTDigestWeightedIf` | exact linear interpolation | `quantile` |  |
| `argMax` | MAX([t, x])[1] | `argMax` |  |
| `argMin` | MIN([t, x])[1] | `argMin` |  |
| `any` | MIN(x) | `anyValue` | deterministic stand-in for an arbitrary value |
| `toStartOfInterval` | MILLIS_TO_UTC(FLOOR(millis / bucket) * bucket, format) | `timeBucketExpr` | week and month use DATE_TRUNC_MILLIS |
| `toStartOfFifteenMinutes` | MILLIS_TO_UTC(FLOOR(millis / bucket) * bucket, format) | `timeBucketExpr` | 15 minute bucket |
| `toUnixTimestamp` | FLOOR(millis / 1000) | `toUnixSeconds` |  |
| `toUnixTimestamp64Milli` | millis | `toUnixMillis` |  |
| `fromUnixTimestamp64Milli` | MILLIS_TO_UTC(millis, format) | `timeBucketExpr` | format a millisecond instant |
| `now` | NOW_UTC("1111-11-11T11:11:11.111Z") | `nowIso` |  |
| `arrayJoin` | UNNEST arr AS alias | `unnest` | FROM clause |
| `ARRAY JOIN` | UNNEST arr AS alias | `unnest` | FROM clause |
| `has` | ARRAY_CONTAINS(arr, v) | `has` |  |
| `hasAny` | ANY x IN a SATISFIES x IN b END | `hasAny` |  |
| `hasAll` | EVERY x IN b SATISFIES x IN a END | `hasAll` |  |
| `length` | ARRAY_LENGTH(arr) | `arrayLength` | strings use LENGTH |
| `empty` | IFNULL(ARRAY_LENGTH(arr), 0) = 0 | `isEmpty` |  |
| `notEmpty` | IFNULL(ARRAY_LENGTH(arr), 0) > 0 | `isNotEmpty` |  |
| `mapContains` | ANY k IN OBJECT_NAMES(m) SATISFIES k = $p0 END | `mapContains` |  |
| `mapKeys` | OBJECT_NAMES(m) | `mapKeys` |  |
| `JSONExtract` | quoted path, TONUMBER when numeric | `jsonPath` |  |
| `JSONExtractString` | quoted path | `jsonPath` |  |
| `hasToken` | SEARCH(...) or REGEXP_CONTAINS | `hasToken` | Search index when the field is covered |
| `positionCaseInsensitive` | CONTAINS(LOWER(x), LOWER($p0)) | `containsCI` |  |
| `match` | REGEXP_CONTAINS(x, $p0) | `regexMatch` |  |
| `lower` | LOWER(x) | `lower` |  |
| `upper` | UPPER(x) | `upper` |  |
| `concat` | CONCAT(a, b) | `concat` |  |
| `round` | ROUND(x) | `round` |  |
| `floor` | FLOOR(x) | `floor` |  |
| `abs` | ABS(x) | `abs` |  |
| `toString` | TOSTRING(x) | `toString` |  |
| `toFloat64` | TONUMBER(x) | `toNumber` |  |
| `toInt64` | TRUNC(TONUMBER(x)) | `toInt` |  |
| `if` | CASE WHEN c THEN a ELSE b END | `ifThen` |  |
| `IF` | CASE WHEN c THEN a ELSE b END | `ifThen` |  |
| `If` | CASE WHEN c THEN a ELSE b END | `ifThen` | conditional suffix |
| `multiIf` | CASE WHEN c1 THEN a1 ELSE b END | `multiIf` |  |
| `intDiv` | IDIV(a, b) | `intDiv` |  |
| `CAST` | TONUMBER, TOSTRING, or TOBOOLEAN | `cast` | other targets are unsupported |
| `::` | TONUMBER, TOSTRING, or TOBOOLEAN | `cast` | cast operator |
| `groupArray` | ARRAY_AGG(x) | `groupArray` |  |
| `groupUniqArray` | ARRAY_AGG(DISTINCT x) | `groupUniqArray` |  |
| `topk` | SELECT x AS `val`, COUNT(*) AS `c` GROUP BY x ORDER BY `c` DESC LIMIT $p0 | `topK` | caller correlates the subquery |
| `lagInFrame` | LAG(x) OVER (PARTITION BY p ORDER BY o) | `lag` |  |
| `histogram_quantile` | cumulative bucket interpolation | `histogramQuantile` | same arithmetic as core/histogram.ts |
| `PREWHERE` | (dropped) | `none` | Dropped by the renderer |
| `FINAL` | (dropped) | `none` | Dropped by the renderer |
| `SAMPLE` | (dropped) | `none` | Dropped by the renderer |
| `SETTINGS` | (dropped) | `none` | Dropped by the renderer |
| `FORMAT` | (dropped) | `none` | Dropped by the renderer |
| `{name:Type}` | $name | `sqlpp` | named parameter |

## Not supported

| Construct | Reason |
|---|---|
| `__conditionalAll` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `__dateFilter` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `__dateTimeFilter` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `__filter` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `__filters` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `__sourceTable` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `__timeFilter` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `__timeFilter_ms` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `__timeInterval` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `__timeInterval_ms` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `->` | Dropped by the renderer |
| `ABS` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `age` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `aggFns` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `aggregated` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `AggregateFunction` | Source type name; column types come from INFER |
| `aggregations` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `allow_experimental_time_series_table` | Query setting; the renderer drops SETTINGS |
| `allowed` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `another` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `ANY` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `anyLast` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `anyOrNullIf` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `array` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Array` | Source type name; column types come from INFER |
| `ARRAY_AGG` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `ARRAY_CONCAT` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `ARRAY_CONTAINS` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `ARRAY_LENGTH` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `ARRAY_RANGE` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `ARRAY_REVERSE` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `ARRAY_SORT` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `ARRAY_SUM` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `arrayConcat` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `arrayCumSum` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `arrayDistinct` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `arrayElement` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `arrayExists` | Combinator is expressed as CASE WHEN or ARRAY_CONTAINS |
| `arrayFirstIndex` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `arrayFlatten` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `arrayMap` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `arrayMin` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `arrayResize` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `arrayReverse` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `arraySlice` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `arraySplit` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `arraySum` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `arrayWithConstant` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `arrayZip` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `arrayZipUnaligned` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `assistant` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `assumeNotNull` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `attribute` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `attributes` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `avg` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `AVG` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `avg_over_time` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `backend` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `bands` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `bars` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `bitAnd` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `bitShiftLeft` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `bitShiftRight` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `blur` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Bool` | Source type name; column types come from INFER |
| `breakdowns` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `BROADCAST` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `bucket` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `calc` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `catch` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `cbt_describe_metric` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `cbt_describe_source` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `cbt_get_dashboard` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `cbt_list_metrics` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `cbt_promql` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `cbt_save_dashboard` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `cbt_table` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `CEIL` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `checkout` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `children` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `cityHash64` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `clause` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `CLI` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `cluster` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `coalesce` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `COALESCE` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `color` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `column` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `columns` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `comparisons` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `CONCAT` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `concatWithSeparator` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `conditions` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `connect_timeout` | Query setting; the renderer drops SETTINGS |
| `Consistent` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `containers` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `contains` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `CONTAINS` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `content` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `count` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `COUNT` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `csv` | Parameter type; SQL++ uses named parameters |
| `dashboard` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `dashboards` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `data` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Date` | Source type name; column types come from INFER |
| `date_diff` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `date_time_input_format` | Query setting; the renderer drops SETTINGS |
| `date_time_output_format` | Query setting; the renderer drops SETTINGS |
| `DATE_TRUNC_MILLIS` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `dateDiff` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `DateTime` | Source type name; column types come from INFER |
| `DateTime64` | Source type name; column types come from INFER |
| `DDL` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `default` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Default` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `delta` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `destination` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `detail` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Disabled` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `displayType` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `divide` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `dropdown` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `ds_version` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Duration` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `durations` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Dynamic` | Source type name; column types come from INFER |
| `dynamicType` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `each` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `emptyArrayInt64` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `ENCODE_JSON` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `equal` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `equality` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `equals` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Example` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `EXAMPLE` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `EXCEPT` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `exp2` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `expandMacroCouchbase` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `explicitly` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `expression` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `extract` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `failed` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Failure` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Fast` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `field` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `fields` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `filtered` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `filters` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `FixedString` | Source type name; column types come from INFER |
| `Float32` | Source type name; column types come from INFER |
| `Float64` | Parameter type; SQL++ uses named parameters |
| `FLOOR` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `format` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `formula` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `FORMULAS` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `fullscreen` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `function` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `functions` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `FUNCTIONS` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `gaps` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `getKeyValues` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `getSubcolumn` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `go` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `granularity` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `greatest` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `GREATEST` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `group_by_overflow_mode` | Query setting; the renderer drops SETTINGS |
| `GROUPING` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `groupUniqArrayArray` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `groupUniqArrayIf` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `groupUniqArrayMap` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `hasAllTokens` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `HASHBYTES` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `header` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `hex` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `histogram` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `http` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `ID` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Identifier` | Parameter type; SQL++ uses named parameters |
| `idioms` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `IDIV` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `IFMISSINGORNULL` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `ifNull` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `IFNULL` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `increase` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `index_granularity` | Query setting; the renderer drops SETTINGS |
| `indexHint` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Infrastructure` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `INFRASTRUCTURE` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Int128` | Source type name; column types come from INFER |
| `Int16` | Source type name; column types come from INFER |
| `Int256` | Source type name; column types come from INFER |
| `Int32` | Source type name; column types come from INFER |
| `Int64` | Parameter type; SQL++ uses named parameters |
| `Int8` | Source type name; column types come from INFER |
| `intensity` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `INTERVAL` | No SQL++ clause with the same shape in this phase |
| `IPv4` | Source type name; column types come from INFER |
| `IPv6` | Source type name; column types come from INFER |
| `isFinite` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `isNull` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `ISNUMBER` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `it` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `item` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `items` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `join_algorithm` | Query setting; the renderer drops SETTINGS |
| `json` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `JSON` | Source type name; column types come from INFER |
| `JSONDynamicPathsWithTypes` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `JSONEachRow` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `key` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `keys` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `kind` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `kinds` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `label` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `LAG` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `last_value` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `LEAST` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `LENGTH` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `letters` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `level` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `line` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `LINKING` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `list` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `lists` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `LN` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `log` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `long` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `LowCardinality` | Source type name; column types come from INFER |
| `lowCardinalityKeys` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `LOWER` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `lucene` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Lucene` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `macros` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Macros` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `MACROS` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `map` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Map` | Source type name; column types come from INFER |
| `MATCHING` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `matters` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `max` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `MAX` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `max_download_buffer_size` | Query setting; the renderer drops SETTINGS |
| `max_download_threads` | Query setting; the renderer drops SETTINGS |
| `max_execution_time` | Query setting; the renderer drops SETTINGS |
| `max_result_rows` | Query setting; the renderer drops SETTINGS |
| `max_rows_to_group_by` | Query setting; the renderer drops SETTINGS |
| `max_rows_to_read` | Query setting; the renderer drops SETTINGS |
| `mergeTreeIndex` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `mergeTreeTextIndex` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `META` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `metric` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `metricName` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `metrics` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `metricType` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `MILLIS_TO_UTC` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `min` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `MIN` | Combinator is expressed as CASE WHEN or ARRAY_CONTAINS |
| `min_bytes_to_use_direct_io` | Query setting; the renderer drops SETTINGS |
| `mining` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Modes` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `mongodb` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `N` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `name` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `namePattern` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Nested` | Source type name; column types come from INFER |
| `NOW_UTC` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Nullable` | Source type name; column types come from INFER |
| `nullif` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `nullIf` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `NULLIF` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `number` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `OBJECT_NAMES` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `OBJECT_PAIRS` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `OBJECT_VALUES` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Omit` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `only` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Operators` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `PARAMETERS` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `parseDateTime64BestEffort` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `parseDateTimeBestEffort` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `path` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `paths` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `pattern` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `phrase` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `pipelines` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `position` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `positiveModulo` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `pow` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `POWER` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `precision` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `prefix` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `prometheusQuery` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `prometheusQueryRange` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Quantile` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `query` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `rand` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `RANDOM` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `range` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Range` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `rate` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Read` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `read_overflow_mode` | Query setting; the renderer drops SETTINGS |
| `reference` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `regex` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `REGEXP_CONTAINS` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `renders` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `REPLACE` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `replaceRegexpAll` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `result` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `results` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `rotate` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `ROUND` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `row` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `rows` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `s` | Combinator is expressed as CASE WHEN or ARRAY_CONTAINS |
| `sample` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `SATISFIES` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `save` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `schema` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `scope` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `scopes` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `SEARCH` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `seconds` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `series` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `server` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `service` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Service` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `SETS` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `SHA256` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `shape` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `shell` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `sign` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `SIGN` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `SimpleAggregateFunction` | Source type name; column types come from INFER |
| `slices` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `small` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `source` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `sourceId` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `sources` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `spans` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `splitByString` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `SQL` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `sqlstring` | Parameter type; SQL++ uses named parameters |
| `sqlTemplate` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `stack` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `startsWith` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `step` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `STR_TO_DURATION` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `STR_TO_MILLIS` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `stream` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `string` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `String` | Parameter type; SQL++ uses named parameters |
| `SUBSTR` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `substring` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `sum` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Sum` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `SUM` | Combinator is expressed as CASE WHEN or ARRAY_CONTAINS |
| `sumForEach` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `sumMap` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `syntax` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `tab` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `table` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `tables` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `template` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `text` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `things` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `tile` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `tiles` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `TILES` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `time` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Timeout` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `timeout_overflow_mode` | Query setting; the renderer drops SETTINGS |
| `timeSeriesData` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `timeSeriesSelector` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `timeSeriesTags` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `timeSeriesTimeRanges` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `timestamp` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `to` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `TOBOOLEAN` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `toDate` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `toDate32` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `toDateTime` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `toDateTime64` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `toFloat64OrDefault` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `toFloat64OrZero` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `together` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `toInt8OrZero` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `toIntervalSecond` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `toJSONString` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `tokens` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `toNullable` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `TONUMBER` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `tools` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `TOSTRING` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `toUInt32` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `toUInt32OrZero` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `toUInt64` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `toUInt64OrZero` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `toUInt8` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `translate` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `trends` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `true` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `TRUNC` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `TTY` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `tuple` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Tuple` | Source type name; column types come from INFER |
| `types` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `UInt128` | Source type name; column types come from INFER |
| `UInt16` | Source type name; column types come from INFER |
| `UInt256` | Source type name; column types come from INFER |
| `UInt32` | Parameter type; SQL++ uses named parameters |
| `UInt64` | Source type name; column types come from INFER |
| `UInt8` | Source type name; column types come from INFER |
| `undefined` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `UPPER` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `use_query_cache` | Query setting; the renderer drops SETTINGS |
| `uses` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `UUID` | Source type name; column types come from INFER |
| `value` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `var` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `variable` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `VARIABLE` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `variableName` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `variables` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `Variant` | Source type name; column types come from INFER |
| `version` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `visibility` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `wait_end_of_query` | Query setting; the renderer drops SETTINGS |
| `want` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `weight` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `widthBucket` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `wildcard` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `wildcards` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `window` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
| `yet` | No SQL++ equivalent in this phase; catalog token or non-SQL++ function |
