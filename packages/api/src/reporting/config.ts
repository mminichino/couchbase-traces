export type ReportingConfig = {
  retentionDays: number;
  syncMaxRows: number;
  maxRows: number;
  maxBytes: number;
  escapeFormulas: boolean;
  runnerConcurrency: number;
  chunkMaxBytes: number;
  reporterToken: string;
  renderTokenTtlSeconds: number;
  renderTimeoutMs: number;
  renderStaleThresholdMs: number;
};

const HARD_MAX_CHUNK_BYTES = 10 * 1024 * 1024; // 10 MiB (well below 20 MiB Couchbase doc limit)

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  max?: number,
): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return max !== undefined ? Math.min(parsed, max) : parsed;
}

function parseBoolDefaultTrue(raw: string | undefined): boolean {
  if (!raw) return true;
  const normalized = raw.trim().toLowerCase();
  return normalized !== 'false' && normalized !== '0' && normalized !== 'no';
}

export function getReportingConfig(
  env: NodeJS.ProcessEnv = process.env,
): ReportingConfig {
  const retentionDays = parsePositiveInt(env.CBT_REPORT_RETENTION_DAYS, 7, 365);
  const maxRows = parsePositiveInt(env.CBT_EXPORT_MAX_ROWS, 1_000_000);
  const syncMaxRows = Math.min(
    parsePositiveInt(env.CBT_EXPORT_SYNC_MAX_ROWS, 10_000),
    maxRows,
  );
  const maxBytes = parsePositiveInt(
    env.CBT_EXPORT_MAX_BYTES,
    100 * 1024 * 1024,
  );
  const escapeFormulas = parseBoolDefaultTrue(env.CBT_CSV_ESCAPE_FORMULAS);
  const runnerConcurrency = parsePositiveInt(
    env.CBT_REPORT_RUNNER_CONCURRENCY,
    2,
    16,
  );
  const chunkMaxBytes = parsePositiveInt(
    env.CBT_REPORT_CHUNK_MAX_BYTES,
    8 * 1024 * 1024,
    HARD_MAX_CHUNK_BYTES,
  );
  const reporterToken = (env.CBT_REPORTER_TOKEN ?? '').trim();
  const renderTokenTtlSeconds = parsePositiveInt(
    env.CBT_RENDER_TOKEN_TTL_SECONDS,
    120,
    300,
  );
  const renderTimeoutMs = parsePositiveInt(
    env.CBT_REPORT_RENDER_TIMEOUT_MS,
    120_000,
    600_000,
  );
  const renderStaleThresholdMs = parsePositiveInt(
    env.CBT_REPORT_RENDER_STALE_MS,
    Math.max(45_000, Math.min(renderTimeoutMs + 30_000, 180_000)),
    600_000,
  );

  return {
    retentionDays,
    syncMaxRows,
    maxRows,
    maxBytes,
    escapeFormulas,
    runnerConcurrency,
    chunkMaxBytes,
    reporterToken,
    renderTokenTtlSeconds,
    renderTimeoutMs,
    renderStaleThresholdMs,
  };
}
