import type { MetaKv } from '@/metadata/types';
import logger from '@/utils/logger';

/** Counter document in the `system` collection shared by every replica. */
export const RBAC_EPOCH_KEY = 'rbac_epoch';

const DEFAULT_POLL_MS = 1_000;
const MIN_POLL_MS = 100;
const MAX_POLL_MS = 60_000;
const BUMP_ATTEMPTS = 3;
const BUMP_BACKOFF_MS = 50;
const WARN_EVERY_MS = 30_000;

type EpochState = {
  value: number;
  /** Time of the last KV read or bump; 0 until the first one. */
  at: number;
  pending?: Promise<number>;
  lastWarnAt: number;
};

const stateByKv = new WeakMap<MetaKv, EpochState>();

function stateOf(kv: MetaKv): EpochState {
  let s = stateByKv.get(kv);
  if (!s) {
    s = { value: 0, at: 0, lastWarnAt: 0 };
    stateByKv.set(kv, s);
  }
  return s;
}

/** Poll interval: a revoke reaches every replica within this plus one read. */
export function resolveEpochPollMs(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = Number(env.CBT_RBAC_EPOCH_POLL_MS);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_POLL_MS;
  return Math.min(MAX_POLL_MS, Math.max(MIN_POLL_MS, Math.floor(raw)));
}

function warnRateLimited(
  s: EpochState,
  now: number,
  msg: string,
  err: unknown,
) {
  if (now - s.lastWarnAt < WARN_EVERY_MS) return;
  s.lastWarnAt = now;
  logger.warn({ err }, msg);
}

/**
 * Atomically increments the shared epoch and returns the new value. Retried
 * with backoff; the last error is thrown so the caller can decide (the write
 * that caused the bump has already happened).
 */
export async function bumpSharedEpoch(kv: MetaKv): Promise<number> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= BUMP_ATTEMPTS; attempt++) {
    try {
      const value = await kv.increment('system', RBAC_EPOCH_KEY, {
        initial: 1,
      });
      const s = stateOf(kv);
      if (value > s.value) s.value = value;
      s.at = Date.now();
      return value;
    } catch (err) {
      lastErr = err;
      if (attempt < BUMP_ATTEMPTS) {
        await new Promise(r => setTimeout(r, BUMP_BACKOFF_MS * attempt));
      }
    }
  }
  throw lastErr;
}

async function readEpoch(kv: MetaKv): Promise<number> {
  const raw = await kv.getBinary('system', RBAC_EPOCH_KEY);
  // A missing counter (never bumped, or removed by an operator) reads as 0.
  const n = raw ? Number(raw.toString('utf8')) : 0;
  return Number.isFinite(n) ? n : 0;
}

/**
 * The shared epoch, read from KV at most every `resolveEpochPollMs()`. When the
 * read fails the last known value is returned, so cached privileges keep
 * expiring at `CBT_RBAC_CACHE_TTL_MS` instead of failing requests.
 */
export async function currentEpoch(
  kv: MetaKv,
  nowMs: number = Date.now(),
): Promise<number> {
  const s = stateOf(kv);
  if (s.at !== 0 && nowMs - s.at < resolveEpochPollMs()) return s.value;
  if (s.pending) return s.pending;
  s.pending = (async () => {
    try {
      const value = await readEpoch(kv);
      // A counter that went backwards (recreated) still has to miss once.
      s.value = value;
    } catch (err) {
      warnRateLimited(
        s,
        nowMs,
        'RBAC epoch read failed; using last value',
        err,
      );
    } finally {
      s.at = nowMs;
      s.pending = undefined;
    }
    return s.value;
  })();
  return s.pending;
}

/** Test hook: forget the cached epoch of a KV. */
export function resetEpochState(kv: MetaKv): void {
  stateByKv.delete(kv);
}
