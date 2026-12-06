import { useEffect, useRef } from 'react';
import { useIsFetching } from '@tanstack/react-query';

export interface DashboardRenderReadyBeaconProps {
  dashboardLoaded: boolean;
  dashboardMissing: boolean;
}

/**
 * Deterministic render-readiness handshake for `packages/reporter`.
 * Sets `window.__cbtRenderComplete = true` and `data-cbt-render-ready="true"`
 * only after the dashboard has mounted, all TanStack Query fetches (including
 * cascading tile `query-config` -> `query` requests) have settled to 0 across
 * a quiet window, web fonts have loaded, and two animation frames have painted.
 */
export function DashboardRenderReadyBeacon({
  dashboardLoaded,
  dashboardMissing,
}: DashboardRenderReadyBeaconProps) {
  const isFetching = useIsFetching();
  const markedRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (markedRef.current) return;

    if (dashboardMissing && isFetching === 0) {
      const timer = window.setTimeout(() => {
        if (markedRef.current) return;
        markedRef.current = true;
        window.__cbtRenderError = 'Dashboard not found or access denied.';
        window.__cbtRenderComplete = true;
        document.documentElement.dataset.cbtRenderReady = 'error';
      }, 300);
      return () => window.clearTimeout(timer);
    }

    if (!dashboardLoaded || isFetching > 0) {
      return;
    }

    let cancelled = false;
    const settleTimer = window.setTimeout(() => {
      if (cancelled || markedRef.current) return;
      const fontsReady =
        typeof document !== 'undefined' && document.fonts?.ready
          ? document.fonts.ready.catch(() => undefined)
          : Promise.resolve();

      void fontsReady.then(() => {
        if (cancelled || markedRef.current) return;
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            if (cancelled || markedRef.current) return;
            markedRef.current = true;
            document.documentElement.dataset.cbtRenderReady = 'true';
            window.__cbtRenderComplete = true;
          });
        });
      });
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(settleTimer);
    };
  }, [dashboardLoaded, dashboardMissing, isFetching]);

  return null;
}
