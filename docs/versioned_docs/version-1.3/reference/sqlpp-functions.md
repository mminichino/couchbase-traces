---
title: SQL++ functions
description: The SQL++ that each chart and query function compiles to.
sidebar_position: 3
---

<!-- Generated from MAPPINGS in packages/common-utils/src/couchbase/functions.ts; do not edit. -->

# SQL++ function mapping

Generated from `MAPPINGS` in `packages/common-utils/src/couchbase/functions.ts`.
Each row lists a function or clause name that charts and raw queries accept and the SQL++ the renderer emits for it.

| Name | SQL++ | Builder | Notes |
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
