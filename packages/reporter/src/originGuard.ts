import type { BrowserContext, Page, Route } from 'playwright-core';

import { blockedRequestsCounter } from './metrics';

const SAFE_INLINE_SCHEMES = new Set(['data:', 'blob:']);
const SAFE_INLINE_RESOURCE_TYPES = new Set([
  'image',
  'font',
  'stylesheet',
  'media',
]);

export type OriginDecision = { allow: true } | { allow: false; reason: string };

/**
 * Pure origin evaluator so unit tests can exhaustively test SSRF / local-file /
 * cloud-metadata vectors alongside live Playwright integration tests.
 */
export function evaluateRenderRequestOrigin(params: {
  requestUrl: string;
  resourceType: string;
  isNavigationRequest: boolean;
  allowedAppOrigin: string;
}): OriginDecision {
  let parsed: URL;
  try {
    parsed = new URL(params.requestUrl);
  } catch {
    return { allow: false, reason: 'malformed_url' };
  }

  if (SAFE_INLINE_SCHEMES.has(parsed.protocol)) {
    if (params.isNavigationRequest) {
      return { allow: false, reason: 'disallowed_inline_navigation' };
    }
    if (!SAFE_INLINE_RESOURCE_TYPES.has(params.resourceType)) {
      return { allow: false, reason: 'disallowed_inline_resource_type' };
    }
    return { allow: true };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { allow: false, reason: `disallowed_protocol:${parsed.protocol}` };
  }

  if (parsed.origin !== params.allowedAppOrigin) {
    return { allow: false, reason: `foreign_origin:${parsed.origin}` };
  }

  return { allow: true };
}

export type OriginGuardTracker = {
  blockedCount: number;
  blockedUrls: string[];
  navigationViolation: string | null;
};

/**
 * Attaches strict request interception to a Playwright BrowserContext and
 * main-frame navigation guard to its Page. Every request outside
 * `allowedAppOrigin` (except non-navigation inline `data:`/`blob:` images/fonts)
 * is aborted before hitting the network.
 */
export async function attachStrictOriginGuard(
  context: BrowserContext,
  page: Page,
  allowedAppOrigin: string,
): Promise<OriginGuardTracker> {
  const tracker: OriginGuardTracker = {
    blockedCount: 0,
    blockedUrls: [],
    navigationViolation: null,
  };

  await context.route('**/*', async (route: Route) => {
    const req = route.request();
    const url = req.url();
    const decision = evaluateRenderRequestOrigin({
      requestUrl: url,
      resourceType: req.resourceType(),
      isNavigationRequest: req.isNavigationRequest(),
      allowedAppOrigin,
    });

    if (decision.allow) {
      await route.continue();
      return;
    }

    tracker.blockedCount += 1;
    if (tracker.blockedUrls.length < 25) {
      tracker.blockedUrls.push(url);
    }
    if (req.isNavigationRequest() && req.frame() === page.mainFrame()) {
      tracker.navigationViolation = `Blocked main-frame navigation to ${url} (${decision.reason})`;
    }
    blockedRequestsCounter.add(1, { reason: decision.reason });
    await route.abort('blockedbyclient');
  });

  page.on('framenavigated', frame => {
    if (frame !== page.mainFrame()) return;
    const url = frame.url();
    if (!url || url === 'about:blank') return;
    const decision = evaluateRenderRequestOrigin({
      requestUrl: url,
      resourceType: 'document',
      isNavigationRequest: true,
      allowedAppOrigin,
    });
    if (!decision.allow) {
      tracker.navigationViolation = `Unexpected main-frame URL ${url} (${decision.reason})`;
    }
  });

  return tracker;
}
