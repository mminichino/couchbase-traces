import type { NextFunction, Request, Response } from 'express';

import * as config from '@/config';
import { recordAuditFromRequest } from '@/rbac/audit';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function tryParseOrigin(raw: string | undefined): URL | null {
  if (!raw || raw === 'null') return null;
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function getExpectedHost(req: Request): string | undefined {
  const fwd = req.headers['x-forwarded-host'];
  const firstFwd = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
  return firstFwd || req.get('host') || undefined;
}

function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

function isTrustedOrigin(req: Request, rawOrigin: string): boolean {
  const parsedOrigin = tryParseOrigin(rawOrigin);
  if (!parsedOrigin) return false;

  const configuredUrls = [
    config.FRONTEND_URL,
    process.env.CBT_SSO_PUBLIC_BASE_URL,
    process.env.CBT_APP_URL,
  ];
  for (const candidate of configuredUrls) {
    const parsedCandidate = tryParseOrigin(candidate);
    if (parsedCandidate && parsedCandidate.origin === parsedOrigin.origin) {
      return true;
    }
  }

  const expectedHost = getExpectedHost(req);
  if (expectedHost) {
    if (parsedOrigin.host.toLowerCase() === expectedHost.toLowerCase()) {
      return true;
    }

    // Next.js `/api/*` proxy (`changeOrigin: true`) forwards `Sec-Fetch-Site: same-origin`
    // while rewriting `Host` from `<hostname>:<appPort>` to `<hostname>:<apiPort>`.
    const secFetchSite = req.get('sec-fetch-site')?.toLowerCase();
    if (secFetchSite === 'same-origin') {
      const expectedHostname = expectedHost.replace(/:\d+$/, '').toLowerCase();
      const originHostname = parsedOrigin.hostname.toLowerCase();
      if (
        originHostname === expectedHostname ||
        (isLoopbackHost(originHostname) && isLoopbackHost(expectedHostname))
      ) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Defense-in-depth CSRF protection for state-changing session-authenticated routes.
 *
 * Stateless `Authorization` header requests, internal reporter worker calls, and
 * cryptographically signed SAML HTTP-POST bindings (`/auth/saml/*`) are exempt.
 * Cross-origin browser submissions (`Origin` mismatch or `Sec-Fetch-Site: cross-site`)
 * are rejected with `403`.
 */
export function csrfSessionGuard(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (SAFE_METHODS.has(req.method.toUpperCase())) {
    return next();
  }

  // Stateless token / Basic / ApiKey requests do not rely on ambient cookies.
  if (req.headers.authorization) {
    return next();
  }

  // SAML 2.0 HTTP-POST ACS & SLO endpoints legitimately receive cross-origin IdP form POSTs
  // and enforce XML digital signatures + InResponseTo / allowIdpInitiated policy.
  if (
    req.path.startsWith('/auth/saml/') ||
    req.path.startsWith('/internal/reporter')
  ) {
    return next();
  }

  const rawOrigin = req.get('origin');
  const secFetchSite = req.get('sec-fetch-site')?.toLowerCase();

  if (rawOrigin !== undefined) {
    if (!isTrustedOrigin(req, rawOrigin)) {
      void recordAuditFromRequest(req, {
        action: 'auth.csrf.blocked',
        outcome: 'deny',
        details: {
          method: req.method,
          path: req.path,
          origin: rawOrigin,
          secFetchSite: secFetchSite ?? null,
        },
      });
      res.status(403).json({
        error: 'csrf_blocked',
        message: 'Cross-origin state-changing session request rejected',
      });
      return;
    }
    return next();
  }

  if (secFetchSite === 'cross-site') {
    void recordAuditFromRequest(req, {
      action: 'auth.csrf.blocked',
      outcome: 'deny',
      details: {
        method: req.method,
        path: req.path,
        origin: null,
        secFetchSite,
      },
    });
    res.status(403).json({
      error: 'csrf_blocked',
      message: 'Cross-site state-changing session request rejected',
    });
    return;
  }

  return next();
}
