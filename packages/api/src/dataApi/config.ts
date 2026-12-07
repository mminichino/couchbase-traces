const env = process.env;

function intEnv(name: string, fallback: number, allowZero = false): number {
  const raw = Object.hasOwn(env, name) ? Reflect.get(env, name) : undefined;
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed)) return fallback;
  if (allowZero ? parsed >= 0 : parsed > 0) return parsed;
  return fallback;
}

export function getDataApiConfig() {
  const isTest = env.NODE_ENV === 'test' && !env.CBT_E2E_SLOT;
  const defaultPort = isTest
    ? 0
    : env.CBT_E2E_SLOT
      ? 20330 + Number.parseInt(env.CBT_E2E_SLOT, 10)
      : env.CBT_DEV_SLOT
        ? 30400 + Number.parseInt(env.CBT_DEV_SLOT, 10)
        : 4330;

  return {
    enabled: env.CBT_DATA_API_ENABLED !== 'false',
    port: intEnv('CBT_DATA_API_PORT', defaultPort, true),
    concurrency: intEnv('CBT_DATA_API_CONCURRENCY', 128),
    maxRequestBytes: intEnv(
      'CBT_DATA_API_MAX_BODY_BYTES',
      intEnv('CBT_DATA_API_MAX_REQUEST_BYTES', 100 * 1024 * 1024),
    ),
    maxDocBytes: intEnv('CBT_DATA_API_MAX_DOC_BYTES', 20 * 1024 * 1024),
    batchSize: intEnv('CBT_DATA_API_BATCH_SIZE', 500),
    maxByQueryDocs: intEnv('CBT_DATA_API_MAX_BY_QUERY_DOCS', 100_000),
    kvTimeoutMs: intEnv('CBT_DATA_API_KV_TIMEOUT_MS', 10_000),
    queryTimeoutMs: intEnv('CBT_DATA_API_QUERY_TIMEOUT_MS', 30_000),
    rateLimitMax: intEnv('CBT_DATA_API_RATE_LIMIT_MAX', 6_000),
    // Basic auth with a user's password. On by default; "false" leaves API keys
    // (Basic, ApiKey, Bearer) as the only way in.
    passwordAuth: env.CBT_DATA_API_PASSWORD_AUTH !== 'false',
    defaultTimestampField:
      env.CBT_DATA_API_DEFAULT_TIMESTAMP_FIELD?.trim() || '@timestamp',
    autoCreateSources:
      env.CBT_DATA_API_AUTO_CREATE === 'true' ||
      env.CBT_DATA_API_AUTO_CREATE_SOURCES === 'true',
  };
}
