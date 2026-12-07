import type { Request, Response } from 'express';

import * as config from '@/config';
import { recordAudit } from '@/rbac/audit';
import rateLimiter from '@/utils/rateLimiter';

export function resolveAuthRateLimitMax(): number {
  const raw = Number(process.env.CBT_AUTH_RATE_LIMIT_MAX);
  if (Number.isFinite(raw) && raw > 0) {
    return Math.floor(raw);
  }
  // Allow parallel E2E / Jest workers higher headroom unless explicitly overridden
  if (config.IS_CI || process.env.NODE_ENV === 'test') {
    return 500;
  }
  return 30;
}

export const authRateLimitWindowMs = (() => {
  const raw = Number(process.env.CBT_AUTH_RATE_LIMIT_WINDOW_MS);
  return Number.isFinite(raw) && raw >= 1_000 ? Math.floor(raw) : 60_000;
})();

/**
 * Rate limiter protecting local login, registration, invite setup, and SSO
 * initiation/callback endpoints against credential stuffing and state flooding.
 */
export const loginRateLimiter = rateLimiter({
  windowMs: authRateLimitWindowMs,
  max: () => resolveAuthRateLimitMax(),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request) => req.ip || 'unknown',
  handler: (req: Request, res: Response) => {
    void recordAudit({
      action: 'auth.rate_limited',
      outcome: 'deny',
      actorType: 'anonymous',
      ip: req.ip ?? null,
      userAgent: req.get('user-agent') ?? null,
      details: {
        method: req.method,
        path: req.originalUrl || req.path,
      },
    });
    res.status(429).json({
      error: 'rate_limited',
      message: 'Too many authentication attempts, please try again later.',
    });
  },
});
