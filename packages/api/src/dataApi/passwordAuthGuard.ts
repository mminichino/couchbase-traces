import { DataApiError } from '@couchbase-traces/common-utils/dist/dataApi';
import type { Request, Response } from 'express';

import {
  authRateLimitWindowMs,
  resolveAuthRateLimitMax,
} from '@/middleware/loginRateLimiter';
import { recordAudit } from '@/rbac/audit';
import logger from '@/utils/logger';

import { getDataApiConfig } from './config';

type Bucket = { failures: number; resetAt: number };

// Bounds memory when an attacker sprays random usernames.
const MAX_TRACKED_KEYS = 10_000;
const buckets = new Map<string, Bucket>();

const ipKey = (req: Request) => `ip:${req.ip ?? 'unknown'}`;
const accountKey = (username: string) => `user:${username.toLowerCase()}`;

function live(key: string, now: number): Bucket | undefined {
  const bucket = buckets.get(key);
  if (bucket && bucket.resetAt <= now) {
    buckets.delete(key);
    return undefined;
  }
  return bucket;
}

function evictIfFull(now: number): void {
  if (buckets.size < MAX_TRACKED_KEYS) return;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
  while (buckets.size >= MAX_TRACKED_KEYS) {
    const oldest = buckets.keys().next().value;
    if (oldest === undefined) break;
    buckets.delete(oldest);
  }
}

export function isDataApiPasswordAuthEnabled(): boolean {
  return getDataApiConfig().passwordAuth;
}

/**
 * Throws a 429 before any password is verified when the client address or the
 * account has used up its failed-attempt budget for the current window. The
 * budget and window are the ones the login endpoints use
 * (`CBT_AUTH_RATE_LIMIT_MAX`, `CBT_AUTH_RATE_LIMIT_WINDOW_MS`). A locked account
 * stays locked until its window ends, even for the correct password.
 */
export function assertPasswordAttemptAllowed(
  req: Request,
  res: Response,
  username: string,
): void {
  const now = Date.now();
  const max = resolveAuthRateLimitMax();
  const blocked = [live(ipKey(req), now), live(accountKey(username), now)]
    .filter((b): b is Bucket => b !== undefined && b.failures >= max)
    .sort((a, b) => b.resetAt - a.resetAt)[0];
  if (!blocked) return;

  res.setHeader('Retry-After', Math.ceil((blocked.resetAt - now) / 1000));
  void recordAudit({
    action: 'auth.rate_limited',
    outcome: 'deny',
    actorType: 'anonymous',
    ip: req.ip ?? null,
    userAgent: req.get('user-agent') ?? null,
    details: { surface: 'data_api', method: req.method, path: req.path },
  }).catch(err => logger.error({ err }, 'Failed to audit rate limit'));
  throw new DataApiError({
    status: 429,
    type: 'rejected_execution_exception',
    reason: 'Too many failed password attempts; retry later',
  });
}

export function recordPasswordFailure(req: Request, username: string): void {
  const now = Date.now();
  evictIfFull(now);
  for (const key of [ipKey(req), accountKey(username)]) {
    const bucket = live(key, now);
    if (bucket) bucket.failures += 1;
    else {
      buckets.set(key, {
        failures: 1,
        resetAt: now + authRateLimitWindowMs,
      });
    }
  }
}

/** A good password clears the account's failures; the address budget keeps running. */
export function clearAccountFailures(username: string): void {
  buckets.delete(accountKey(username));
}

/** Test hook. */
export function resetPasswordAuthLimiter(): void {
  buckets.clear();
}
