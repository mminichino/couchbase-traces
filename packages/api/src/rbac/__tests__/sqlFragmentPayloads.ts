/** Breakout payloads sent through every SQL++ fragment slot (v1.2.1 C1). */
export const SQL_BREAKOUT_PAYLOADS: readonly string[] = [
  '1=1) OR (1=1',
  "ServiceName = 'a') OR ('1'='1",
  'ServiceName = 1 -- AND secret',
  'ServiceName = 1 /* hidden */',
  '1=1; DROP KEYSPACE `otel`.`default`.`otel_logs`',
  '1=1 UNION SELECT RAW 1',
  'ServiceName IN (SELECT RAW name FROM `cbt_meta`.`app`.`users`)',
  'EXISTS (SELECT 1 FROM system:keyspaces)',
  'ServiceName = 1 OR Body IN system:completed_requests',
  '(ServiceName = 1',
  'ServiceName = 1)',
  "ServiceName = 'x\\\\' OR 1=1 --'",
  "ServiceName = 'x' OR 1=1 --'",
  "ServiceName = 'it''s' OR 'a'='a' ; SELECT 1",
  'CURL("http://169.254.169.254", {})',
  'ServiceName = 1 INTERSECT SELECT 1',
];

/** Timestamp expressions a client must not be able to splice in (C2). */
export const TIMESTAMP_PAYLOADS: readonly string[] = [
  'Timestamp) OR (1=1',
  'Timestamp; DROP KEYSPACE `otel`.`default`.`otel_logs`',
  'Timestamp, (SELECT RAW 1 FROM system:keyspaces)',
];
