import type { HTTPError } from 'ky';
import {
  type CreateReportRequest,
  EXPORT_TRUNCATED_HEADER,
  type ReportJobSummary,
} from '@couchbase-traces/common-utils/dist/reporting/types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { cbtServer } from '@/api';

export const REPORT_CONFIG_QUERY_KEY = ['reports', 'config'] as const;
export const REPORT_JOBS_QUERY_KEY = ['reports', 'jobs'] as const;

export interface ReportingConfigResponse {
  retentionDays: number;
  syncMaxRows: number;
  maxRows: number;
  maxBytes: number;
  escapeFormulas: boolean;
}

export interface ReportJobsListResponse {
  jobs: ReportJobSummary[];
  canViewAllTeamJobs: boolean;
}

export type StreamOrQueueExportResult =
  | {
      mode: 'stream';
      fileName: string;
      truncated: boolean;
    }
  | {
      mode: 'job';
      job: ReportJobSummary;
    };

function parseFilenameFromContentDisposition(
  headerValue: string | null,
  fallback: string,
): string {
  if (!headerValue) return fallback;
  const match = /filename="?([^";]+)"?/i.exec(headerValue);
  return match?.[1]?.trim() || fallback;
}

function triggerBrowserDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function getReportDownloadUrl(jobId: string): string {
  return `/api/reports/${encodeURIComponent(jobId)}/download`;
}

export async function triggerExportDownloadOrQueue(
  request: CreateReportRequest,
): Promise<StreamOrQueueExportResult> {
  const response = await cbtServer('reports/stream', {
    method: 'POST',
    json: request,
    timeout: 120_000,
  });

  if (response.status === 202) {
    const body: { mode: 'job'; job: ReportJobSummary } = await response.json();
    return { mode: 'job', job: body.job };
  }

  const blob = await response.blob();
  const fileName = parseFilenameFromContentDisposition(
    response.headers.get('Content-Disposition'),
    `export.${request.type}`,
  );
  const truncated =
    response.headers.get(EXPORT_TRUNCATED_HEADER)?.toLowerCase() === 'true' ||
    response.headers.get(EXPORT_TRUNCATED_HEADER.toLowerCase()) === 'true';

  triggerBrowserDownload(blob, fileName);
  return { mode: 'stream', fileName, truncated };
}

export function useReportingConfig(enabled = true) {
  return useQuery<ReportingConfigResponse>({
    queryKey: REPORT_CONFIG_QUERY_KEY,
    queryFn: () => cbtServer('reports/config').json<ReportingConfigResponse>(),
    enabled,
  });
}

export function useReportJobs(enabled = true) {
  return useQuery<ReportJobsListResponse>({
    queryKey: REPORT_JOBS_QUERY_KEY,
    queryFn: () => cbtServer('reports').json<ReportJobsListResponse>(),
    enabled,
    refetchInterval: query => {
      const jobs = query.state.data?.jobs ?? [];
      const hasActive = jobs.some(
        j => j.status === 'queued' || j.status === 'running',
      );
      return hasActive ? 2000 : false;
    },
  });
}

export function useCreateReportJob() {
  const queryClient = useQueryClient();
  return useMutation<
    { job: ReportJobSummary },
    Error | HTTPError,
    CreateReportRequest
  >({
    mutationFn: async request =>
      cbtServer('reports', {
        method: 'POST',
        json: request,
      }).json<{ job: ReportJobSummary }>(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: REPORT_JOBS_QUERY_KEY });
    },
  });
}

export function useDeleteReportJob() {
  const queryClient = useQueryClient();
  return useMutation<void, Error | HTTPError, { id: string }>({
    mutationFn: async ({ id }) => {
      await cbtServer(`reports/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: REPORT_JOBS_QUERY_KEY });
    },
  });
}
