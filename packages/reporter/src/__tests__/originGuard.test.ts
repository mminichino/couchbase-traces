import type { BrowserContext, Frame, Page, Route } from 'playwright-core';

import {
  attachStrictOriginGuard,
  evaluateRenderRequestOrigin,
} from '../originGuard';

describe('Origin guard (SSRF & foreign-origin isolation)', () => {
  const ALLOWED_ORIGIN = 'http://app:8080';

  it('allows same-origin app requests and non-navigation inline data:/blob: assets', () => {
    expect(
      evaluateRenderRequestOrigin({
        requestUrl: 'http://app:8080/dashboards/d-1?print=1',
        resourceType: 'document',
        isNavigationRequest: true,
        allowedAppOrigin: ALLOWED_ORIGIN,
      }),
    ).toEqual({ allow: true });

    expect(
      evaluateRenderRequestOrigin({
        requestUrl: 'http://app:8080/api/couchbase/query',
        resourceType: 'fetch',
        isNavigationRequest: false,
        allowedAppOrigin: ALLOWED_ORIGIN,
      }),
    ).toEqual({ allow: true });

    expect(
      evaluateRenderRequestOrigin({
        requestUrl: 'data:image/svg+xml;base64,PHN2Zy8+',
        resourceType: 'image',
        isNavigationRequest: false,
        allowedAppOrigin: ALLOWED_ORIGIN,
      }),
    ).toEqual({ allow: true });

    expect(
      evaluateRenderRequestOrigin({
        requestUrl: 'blob:http://app:8080/1234',
        resourceType: 'font',
        isNavigationRequest: false,
        allowedAppOrigin: ALLOWED_ORIGIN,
      }),
    ).toEqual({ allow: true });
  });

  it('blocks foreign origins, cloud metadata IPs, file://, javascript:, and inline navigations', () => {
    const vectors = [
      {
        requestUrl: 'https://evil.example/exfil.png',
        resourceType: 'image',
        isNavigationRequest: false,
      },
      {
        requestUrl: 'http://169.254.169.254/latest/meta-data/',
        resourceType: 'fetch',
        isNavigationRequest: false,
      },
      {
        requestUrl: 'http://app:8000/internal/reporter/claim',
        resourceType: 'fetch',
        isNavigationRequest: false,
      },
      {
        requestUrl: 'file:///etc/passwd',
        resourceType: 'document',
        isNavigationRequest: true,
      },
      {
        requestUrl: 'javascript:alert(1)',
        resourceType: 'script',
        isNavigationRequest: false,
      },
      {
        requestUrl: 'data:text/html,<h1>spoof</h1>',
        resourceType: 'document',
        isNavigationRequest: true,
      },
      {
        requestUrl: 'data:application/javascript,fetch("https://evil")',
        resourceType: 'script',
        isNavigationRequest: false,
      },
    ];

    for (const v of vectors) {
      const decision = evaluateRenderRequestOrigin({
        ...v,
        allowedAppOrigin: ALLOWED_ORIGIN,
      });
      expect(decision.allow).toBe(false);
    }
  });

  it('aborts foreign requests and records main-frame navigation violations in Playwright context', async () => {
    let routeHandler: ((route: Route) => Promise<void>) | undefined;
    let frameListener: ((frame: Frame) => void) | undefined;
    const mainFrame = { url: () => 'http://app:8080/dashboards/1' } as Frame;

    const fakeContext = {
      route: jest.fn(
        async (_pattern: string, handler: (r: Route) => Promise<void>) => {
          routeHandler = handler;
        },
      ),
    } as unknown as BrowserContext;

    const fakePage = {
      mainFrame: () => mainFrame,
      on: jest.fn((event: string, cb: (f: Frame) => void) => {
        if (event === 'framenavigated') frameListener = cb;
      }),
    } as unknown as Page;

    const tracker = await attachStrictOriginGuard(
      fakeContext,
      fakePage,
      ALLOWED_ORIGIN,
    );

    const continueFn = jest.fn(async () => undefined);
    const abortFn = jest.fn(async () => undefined);

    // 1. Allowed request continues
    await routeHandler!({
      request: () => ({
        url: () => 'http://app:8080/_next/static/main.js',
        resourceType: () => 'script',
        isNavigationRequest: () => false,
        frame: () => mainFrame,
      }),
      continue: continueFn,
      abort: abortFn,
    } as unknown as Route);
    expect(continueFn).toHaveBeenCalledTimes(1);
    expect(abortFn).not.toHaveBeenCalled();

    // 2. Foreign subresource is aborted without setting navigationViolation
    await routeHandler!({
      request: () => ({
        url: () => 'https://attacker.example/pixel.gif',
        resourceType: () => 'image',
        isNavigationRequest: () => false,
        frame: () => mainFrame,
      }),
      continue: continueFn,
      abort: abortFn,
    } as unknown as Route);
    expect(abortFn).toHaveBeenCalledWith('blockedbyclient');
    expect(tracker.blockedCount).toBe(1);
    expect(tracker.navigationViolation).toBeNull();

    // 3. Foreign main-frame navigation is aborted AND sets navigationViolation
    await routeHandler!({
      request: () => ({
        url: () => 'https://attacker.example/phish',
        resourceType: () => 'document',
        isNavigationRequest: () => true,
        frame: () => mainFrame,
      }),
      continue: continueFn,
      abort: abortFn,
    } as unknown as Route);
    expect(tracker.blockedCount).toBe(2);
    expect(tracker.navigationViolation).toContain(
      'https://attacker.example/phish',
    );

    // 4. Unexpected frame URL on framenavigated also flags violation
    const hijackedMain = {
      url: () => 'https://evil.example/redirect',
    } as Frame;
    (fakePage as unknown as { mainFrame: () => Frame }).mainFrame = () =>
      hijackedMain;
    frameListener!(hijackedMain);
    expect(tracker.navigationViolation).toContain(
      'https://evil.example/redirect',
    );
  });
});
