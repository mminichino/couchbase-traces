import React, { useEffect, useState } from 'react';
import { Alert, Center } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';

import { parsePrintModeSearch } from './printMode';

declare global {
  interface Window {
    __cbtRenderComplete?: boolean;
    __cbtRenderError?: string | null;
  }
}

type BootstrapPhase =
  | { status: 'passthrough' }
  | { status: 'exchanging'; token: string }
  | { status: 'ready' }
  | { status: 'error'; message: string };

function deriveInitialPhase(): BootstrapPhase {
  if (typeof window === 'undefined') {
    return { status: 'passthrough' };
  }
  const parsed = parsePrintModeSearch(window.location.search);
  if (!parsed.isPrintMode) {
    return { status: 'passthrough' };
  }
  window.__cbtRenderComplete = false;
  window.__cbtRenderError = null;
  if (parsed.renderToken) {
    // Scrub the single-use renderToken from location immediately before mount.
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete('renderToken');
    window.history.replaceState(null, '', cleanUrl.toString());
    return { status: 'exchanging', token: parsed.renderToken };
  }
  return { status: 'ready' };
}

export function RenderSessionBootstrapGate({
  children,
}: {
  children: React.ReactNode;
}) {
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<BootstrapPhase>(deriveInitialPhase);

  useEffect(() => {
    if (phase.status === 'passthrough') return;
    // In print/render mode, do not retry failed 403/404 tile queries so
    // unauthorized-source placeholders settle deterministically.
    queryClient.setDefaultOptions({
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
      },
    });
  }, [phase.status, queryClient]);

  useEffect(() => {
    if (phase.status !== 'exchanging') return;
    let cancelled = false;
    const token = phase.token;

    void (async () => {
      try {
        const res = await fetch('/api/reports/render-session', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        });
        if (cancelled) return;
        if (!res.ok) {
          const body: unknown = await res.json().catch(() => null);
          const msg =
            typeof body === 'object' &&
            body !== null &&
            'message' in body &&
            typeof body.message === 'string'
              ? body.message
              : `Render session bootstrap failed (${res.status})`;
          window.__cbtRenderError = msg;
          window.__cbtRenderComplete = true;
          document.documentElement.dataset.cbtRenderReady = 'error';
          setPhase({ status: 'error', message: msg });
          return;
        }
        setPhase({ status: 'ready' });
      } catch (err) {
        if (cancelled) return;
        const msg =
          err instanceof Error
            ? err.message
            : 'Unable to establish render session';
        window.__cbtRenderError = msg;
        window.__cbtRenderComplete = true;
        document.documentElement.dataset.cbtRenderReady = 'error';
        setPhase({ status: 'error', message: msg });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [phase]);

  if (phase.status === 'passthrough') {
    return <>{children}</>;
  }

  return (
    <>
      <style>{`
        *, *::before, *::after {
          animation-duration: 0s !important;
          animation-delay: 0s !important;
          transition-duration: 0s !important;
          transition-delay: 0s !important;
        }
        @media print {
          body {
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          .cbt-print-row, .cbt-print-tile {
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }
        }
      `}</style>
      {phase.status === 'exchanging' ? (
        <div data-testid="cbt-render-bootstrapping" />
      ) : phase.status === 'error' ? (
        <Center p="xl" data-testid="cbt-render-error">
          <Alert color="red" title="Report render session denied">
            {phase.message}
          </Alert>
        </Center>
      ) : (
        children
      )}
    </>
  );
}
