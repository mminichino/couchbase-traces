import { use } from 'react';
import Link from 'next/link';
import type {
  CreateReportRequest,
  DataExportFormat,
  ReportFilterItem,
} from '@couchbase-traces/common-utils/dist/reporting/types';
import { Anchor } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { type QueryClient, QueryClientContext } from '@tanstack/react-query';

import {
  REPORT_JOBS_QUERY_KEY,
  triggerExportDownloadOrQueue,
} from '@/reportsApi';

import type { DashboardPdfExportOptions } from './DashboardPdfExportModal';

export function useOptionalQueryClient(): QueryClient | undefined {
  return QueryClientContext ? use(QueryClientContext) : undefined;
}

export function toReportFilters(
  filters?: ReadonlyArray<
    | { type: string; condition: string }
    | {
        type: 'sql_ast';
        operator: string;
        left: string;
        right: string;
      }
  >,
): ReportFilterItem[] {
  if (!filters) return [];
  const out: ReportFilterItem[] = [];
  for (const f of filters) {
    if ('condition' in f) {
      if (f.condition.trim().length > 0) {
        out.push({
          type: f.type === 'sql' ? 'sql' : 'lucene',
          condition: f.condition,
        });
      }
    } else if (f.type === 'sql_ast') {
      out.push({
        type: 'sql',
        condition: `${f.left} ${f.operator} ${f.right}`,
      });
    }
  }
  return out;
}

export async function runExportWithNotifications(
  request: CreateReportRequest,
  queryClient?: QueryClient,
): Promise<void> {
  try {
    const outcome = await triggerExportDownloadOrQueue(request);
    if (outcome.mode === 'job') {
      if (queryClient) {
        void queryClient.invalidateQueries({ queryKey: REPORT_JOBS_QUERY_KEY });
      }
      notifications.show({
        color: 'blue',
        message: (
          <>
            Export queued ({outcome.job.fileName}). View progress in{' '}
            <Anchor component={Link} href="/reports" size="sm">
              Reports
            </Anchor>
            .
          </>
        ),
      });
    } else if (outcome.truncated) {
      notifications.show({
        color: 'yellow',
        message: `Downloaded ${outcome.fileName} (truncated at export limit).`,
      });
    } else {
      notifications.show({
        color: 'green',
        message: `Downloaded ${outcome.fileName}.`,
      });
    }
  } catch (err) {
    notifications.show({
      color: 'red',
      message: err instanceof Error ? err.message : 'Export failed',
    });
  }
}

export async function exportDashboardTileData(args: {
  format: DataExportFormat;
  dashboardId: string;
  dashboardName?: string;
  tileId: string;
  tileName?: string;
  tileConfig?: Record<string, unknown>;
  filters?: ReadonlyArray<{ type: string; condition: string }>;
  dateRange: [Date, Date];
  granularity?: string;
  queryClient?: QueryClient;
}): Promise<void> {
  await runExportWithNotifications(
    {
      type: args.format,
      sourceObject: {
        kind: 'dashboard_tile',
        dashboardId: args.dashboardId,
        ...(args.dashboardName ? { dashboardName: args.dashboardName } : {}),
        tileId: args.tileId,
        ...(args.tileName ? { tileName: args.tileName } : {}),
        ...(args.tileConfig ? { tileConfig: args.tileConfig } : {}),
        filters: toReportFilters(args.filters),
        dateRange: [
          args.dateRange[0].toISOString(),
          args.dateRange[1].toISOString(),
        ],
        ...(args.granularity ? { granularity: args.granularity } : {}),
      },
    },
    args.queryClient,
  );
}

export async function exportDashboardZipData(args: {
  tileFormat: DataExportFormat;
  dashboardId: string;
  dashboardName?: string;
  filters?: ReadonlyArray<{ type: string; condition: string }>;
  dateRange: [Date, Date];
  granularity?: string;
  queryClient?: QueryClient;
}): Promise<void> {
  await runExportWithNotifications(
    {
      type: 'zip',
      sourceObject: {
        kind: 'dashboard',
        dashboardId: args.dashboardId,
        ...(args.dashboardName ? { dashboardName: args.dashboardName } : {}),
        tileFormat: args.tileFormat,
        filters: toReportFilters(args.filters),
        dateRange: [
          args.dateRange[0].toISOString(),
          args.dateRange[1].toISOString(),
        ],
        ...(args.granularity ? { granularity: args.granularity } : {}),
        layout: 'print',
        paperFormat: 'A4',
        landscape: false,
      },
    },
    args.queryClient,
  );
}

export function captureDashboardUrlFilterState(): Record<string, unknown> {
  if (typeof window === 'undefined') return {};
  const sp = new URLSearchParams(window.location.search);
  const out: Record<string, unknown> = {};
  for (const key of ['where', 'whereLanguage', 'tz'] as const) {
    const val = sp.get(key);
    if (val) out[key] = val;
  }
  for (const key of ['filters', 'activeTabs'] as const) {
    const all = sp.getAll(key).filter(Boolean);
    if (all.length === 1) out[key] = all[0];
    else if (all.length > 1) out[key] = all;
  }
  return out;
}

export async function exportDashboardVisualReport(args: {
  options: DashboardPdfExportOptions;
  dashboardId: string;
  dashboardName?: string;
  filters?: ReadonlyArray<{ type: string; condition: string }>;
  dateRange: [Date, Date];
  granularity?: string;
  queryClient?: QueryClient;
}): Promise<void> {
  const dashboardFilters = captureDashboardUrlFilterState();
  await runExportWithNotifications(
    {
      type: args.options.format,
      sourceObject: {
        kind: 'dashboard',
        dashboardId: args.dashboardId,
        ...(args.dashboardName ? { dashboardName: args.dashboardName } : {}),
        tileFormat: 'csv',
        filters: toReportFilters(args.filters),
        ...(Object.keys(dashboardFilters).length > 0
          ? { dashboardFilters }
          : {}),
        dateRange: [
          args.dateRange[0].toISOString(),
          args.dateRange[1].toISOString(),
        ],
        ...(args.granularity ? { granularity: args.granularity } : {}),
        layout: args.options.layout,
        paperFormat: args.options.paperFormat,
        landscape: args.options.landscape,
        theme: args.options.theme,
      },
    },
    args.queryClient,
  );
}
