import { useMemo } from 'react';
import { useRouter } from 'next/router';

export type PrintLayoutMode = 'print' | 'preserve';
export type PrintPaperFormat = 'A4' | 'Letter';

export interface DashboardPrintModeState {
  isPrintMode: boolean;
  layout: PrintLayoutMode;
  paperFormat: PrintPaperFormat;
  landscape: boolean;
  theme?: 'light' | 'dark';
}

function firstParam(val: string | string[] | undefined): string | undefined {
  if (Array.isArray(val)) return val[0];
  return val;
}

export function parsePrintModeSearch(
  rawSearch: string,
): DashboardPrintModeState & { renderToken?: string } {
  const params = new URLSearchParams(
    rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch,
  );
  const printVal = params.get('print');
  const isPrintMode = printVal === '1' || printVal === 'true';
  const layoutVal = params.get('layout');
  const layout: PrintLayoutMode =
    layoutVal === 'preserve' ? 'preserve' : 'print';
  const paperVal = params.get('paper');
  const paperFormat: PrintPaperFormat = paperVal === 'Letter' ? 'Letter' : 'A4';
  const landscapeVal = params.get('landscape');
  const landscape = landscapeVal === '1' || landscapeVal === 'true';
  const themeVal = params.get('theme');
  const explicitTheme: 'light' | 'dark' | undefined =
    themeVal === 'light' || themeVal === 'dark' ? themeVal : undefined;
  const theme: 'light' | 'dark' | undefined =
    isPrintMode && layout === 'print' ? 'light' : explicitTheme;
  const renderToken = params.get('renderToken') ?? undefined;

  return {
    isPrintMode,
    layout,
    paperFormat,
    landscape,
    theme,
    renderToken,
  };
}

export function isDashboardPrintWindow(): boolean {
  if (typeof window === 'undefined') return false;
  return parsePrintModeSearch(window.location.search).isPrintMode;
}

export function useDashboardPrintMode(): DashboardPrintModeState {
  const router = useRouter();
  const printQuery = firstParam(router.query.print);
  const layoutQuery = firstParam(router.query.layout);
  const paperQuery = firstParam(router.query.paper);
  const landscapeQuery = firstParam(router.query.landscape);
  const themeQuery = firstParam(router.query.theme);

  return useMemo(() => {
    if (!router.isReady && typeof window !== 'undefined') {
      const initial = parsePrintModeSearch(window.location.search);
      return {
        isPrintMode: initial.isPrintMode,
        layout: initial.layout,
        paperFormat: initial.paperFormat,
        landscape: initial.landscape,
        theme: initial.theme,
      };
    }

    const isPrintMode = printQuery === '1' || printQuery === 'true';
    const layout: PrintLayoutMode =
      layoutQuery === 'preserve' ? 'preserve' : 'print';
    const paperFormat: PrintPaperFormat =
      paperQuery === 'Letter' ? 'Letter' : 'A4';
    const landscape = landscapeQuery === '1' || landscapeQuery === 'true';
    const explicitTheme: 'light' | 'dark' | undefined =
      themeQuery === 'light' || themeQuery === 'dark' ? themeQuery : undefined;
    const theme: 'light' | 'dark' | undefined =
      isPrintMode && layout === 'print' ? 'light' : explicitTheme;

    return {
      isPrintMode,
      layout,
      paperFormat,
      landscape,
      theme,
    };
  }, [
    router.isReady,
    printQuery,
    layoutQuery,
    paperQuery,
    landscapeQuery,
    themeQuery,
  ]);
}
