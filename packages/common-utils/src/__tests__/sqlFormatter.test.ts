import { format } from '@/sqlFormatter';

describe('sqlFormatter(n1ql)', () => {
  test('should work with normal SQL++ query', () => {
    const input =
      "SELECT COUNT(CASE WHEN (ServiceName = 'cbt-oss-dev-api') THEN 1 END),MILLIS_TO_STR(FLOOR(STR_TO_MILLIS(Timestamp) / 21600000) * 21600000) AS `__cbt_time_bucket` FROM `otel`.`default`.`otel_logs` WHERE (STR_TO_MILLIS(Timestamp) >= 1741887731578 AND STR_TO_MILLIS(Timestamp) <= 1742492531585) AND ((ServiceName = 'cbt-oss-dev-api')) GROUP BY MILLIS_TO_STR(FLOOR(STR_TO_MILLIS(Timestamp) / 21600000) * 21600000) ORDER BY `__cbt_time_bucket`";
    const expected = `SELECT
  COUNT(
    CASE
      WHEN (ServiceName = 'cbt-oss-dev-api') THEN 1
    END
  ),
  MILLIS_TO_STR(
    FLOOR(STR_TO_MILLIS(Timestamp) / 21600000) * 21600000
  ) AS \`__cbt_time_bucket\`
FROM
  \`otel\`.\`default\`.\`otel_logs\`
WHERE
  (
    STR_TO_MILLIS(Timestamp) >= 1741887731578
    AND STR_TO_MILLIS(Timestamp) <= 1742492531585
  )
  AND ((ServiceName = 'cbt-oss-dev-api'))
GROUP BY
  MILLIS_TO_STR(
    FLOOR(STR_TO_MILLIS(Timestamp) / 21600000) * 21600000
  )
ORDER BY
  \`__cbt_time_bucket\``;
    expect(format(input)).toBe(expected);
  });

  test('should preserve no space inside map bracket access', () => {
    const input =
      "SELECT ResourceAttributes['telemetry.sdk.language'], `ResourceAttributes`['telemetry.sdk.name'] FROM `otel`.`default`.`otel_logs` WHERE (ResourceAttributes['telemetry.sdk.language'] = 'nodejs')";
    const formatted = format(input);
    expect(formatted).toContain("ResourceAttributes['telemetry.sdk.language']");
    expect(formatted).toContain(
      "WHERE\n  (\n    ResourceAttributes['telemetry.sdk.language'] = 'nodejs'\n  )",
    );
  });

  test('should preserve $__ macros when formatting', () => {
    const input =
      'SELECT $__timeInterval(Timestamp), COUNT(*) FROM $__sourceTable WHERE Timestamp >= $__fromTime AND Timestamp <= $__toTime';
    const expected = `SELECT
  $__timeInterval(Timestamp),
  COUNT(*)
FROM
  $__sourceTable
WHERE
  Timestamp >= $__fromTime
  AND Timestamp <= $__toTime`;
    expect(format(input)).toBe(expected);
  });

  test('should work with mod operator', () => {
    const input = 'SELECT 10 % 2 FROM `otel`';
    const expected = `SELECT
  10 % 2
FROM
  \`otel\``;
    expect(format(input)).toBe(expected);
  });
});
