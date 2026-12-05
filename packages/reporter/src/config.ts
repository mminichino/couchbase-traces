import crypto from 'node:crypto';
import os from 'node:os';

export type ReporterConfig = {
  workerId: string;
  port: number;
  apiUrl: string;
  appUrl: string;
  appOrigin: string;
  reporterToken: string;
  concurrency: number;
  renderTimeoutMs: number;
  recycleAfterRenders: number;
  pollIntervalMs: number;
  heartbeatIntervalMs: number;
  chunkMaxBytes: number;
  shutdownGraceMs: number;
  codeVersion: string;
  chromiumExecutablePath?: string;
};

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

function stripTrailingSlash(rawUrl: string): string {
  return rawUrl.endsWith('/') ? rawUrl.slice(0, -1) : rawUrl;
}

export function loadReporterConfig(
  env: NodeJS.ProcessEnv = process.env,
): ReporterConfig {
  const apiUrlRaw = (
    env.CBT_REPORTER_API_URL ?? 'http://127.0.0.1:8000'
  ).trim();
  const appUrlRaw = (
    env.CBT_REPORTER_APP_URL ?? 'http://127.0.0.1:8080'
  ).trim();
  const parsedApi = new URL(apiUrlRaw);
  const parsedApp = new URL(appUrlRaw);
  if (parsedApi.protocol !== 'http:' && parsedApi.protocol !== 'https:') {
    throw new Error(
      `CBT_REPORTER_API_URL must use http or https (received ${parsedApi.protocol})`,
    );
  }
  if (parsedApp.protocol !== 'http:' && parsedApp.protocol !== 'https:') {
    throw new Error(
      `CBT_REPORTER_APP_URL must use http or https (received ${parsedApp.protocol})`,
    );
  }

  const reporterToken = (env.CBT_REPORTER_TOKEN ?? '').trim();
  if (!reporterToken) {
    throw new Error('CBT_REPORTER_TOKEN is required to start the reporter');
  }

  const workerId =
    (env.CBT_REPORTER_WORKER_ID ?? '').trim() ||
    `reporter-${os.hostname()}-${crypto.randomBytes(4).toString('hex')}`;

  return {
    workerId,
    port: parsePositiveInt(env.CBT_REPORTER_PORT, 4340, 65535),
    apiUrl: stripTrailingSlash(parsedApi.toString()),
    appUrl: stripTrailingSlash(parsedApp.toString()),
    appOrigin: parsedApp.origin,
    reporterToken,
    concurrency: parsePositiveInt(env.CBT_REPORTER_CONCURRENCY, 2, 8),
    renderTimeoutMs: parsePositiveInt(
      env.CBT_REPORT_RENDER_TIMEOUT_MS,
      120_000,
      600_000,
    ),
    recycleAfterRenders: parsePositiveInt(
      env.CBT_REPORTER_RECYCLE_AFTER,
      25,
      500,
    ),
    pollIntervalMs: parsePositiveInt(
      env.CBT_REPORTER_POLL_INTERVAL_MS,
      1_500,
      60_000,
    ),
    heartbeatIntervalMs: parsePositiveInt(
      env.CBT_REPORTER_HEARTBEAT_INTERVAL_MS,
      10_000,
      60_000,
    ),
    chunkMaxBytes: parsePositiveInt(
      env.CBT_REPORT_CHUNK_MAX_BYTES,
      8 * 1024 * 1024,
      10 * 1024 * 1024,
    ),
    shutdownGraceMs: parsePositiveInt(
      env.CBT_REPORTER_SHUTDOWN_GRACE_MS,
      25_000,
      120_000,
    ),
    codeVersion: (env.CODE_VERSION ?? '').trim() || 'dev',
    chromiumExecutablePath:
      (env.CBT_CHROMIUM_EXECUTABLE_PATH ?? '').trim() || undefined,
  };
}
