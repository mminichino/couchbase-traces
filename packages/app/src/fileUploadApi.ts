import type { HTTPError } from 'ky';
import type {
  AnalysisResult,
  UploadJobStatus,
  UploadMapping,
  UploadRowError,
} from '@couchbase-traces/common-utils/dist/fileUpload';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { cbtServer } from '@/api';

const CHUNK_SIZE_BYTES = 2 * 1024 * 1024;

export const UPLOAD_CONFIG_QUERY_KEY = ['uploads', 'config'] as const;
export const UPLOAD_JOBS_QUERY_KEY = ['uploads', 'jobs'] as const;

export type UploadSessionMeta = {
  sessionId: string;
  teamId: string;
  userId: string;
  fileName: string;
  totalBytes: number;
  bytesReceived: number;
  gzipped: boolean;
  createdAt: string;
  updatedAt: string;
};

export type UploadTargetPayload =
  | {
      mode: 'existing';
      sourceId: string;
      ttlSeconds?: number;
    }
  | {
      mode: 'new';
      name: string;
      alias: string;
      connectionId?: string;
      ttlSeconds?: number;
      timestampField?: string;
      otelLogShape?: boolean;
    };

export type UploadTargetValidationResponse = {
  compatible: boolean;
  issues: string[];
  warnings?: string[];
  targetCollection?: string;
  isOtelLogSource?: boolean;
};

export type UploadJobSummary = {
  _id: string;
  team: string;
  createdBy: string;
  sessionId: string;
  fileName: string;
  fileBytes: number;
  gzipped: boolean;
  targetSourceId: string;
  targetSourceName: string;
  targetSourceAlias: string;
  createdNewSource: boolean;
  ttlSeconds?: number | null;
  mapping: UploadMapping;
  status: UploadJobStatus;
  cancelRequested: boolean;
  bytesProcessed: number;
  rowsRead: number;
  rowsWritten: number;
  rowsFailed: number;
  errorSample: UploadRowError[];
  fatalError?: string;
  startedAt?: string;
  completedAt?: string;
  createdAt: string;
  updatedAt: string;
};

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function extractApiErrorMessage(err: unknown): Promise<string> {
  if (
    typeof err === 'object' &&
    err !== null &&
    'response' in err &&
    err.response instanceof Response
  ) {
    try {
      const data: unknown = await err.response.clone().json();
      if (
        typeof data === 'object' &&
        data !== null &&
        'message' in data &&
        typeof data.message === 'string'
      ) {
        return data.message;
      }
    } catch {
      // Fall back to statusText / Error message
    }
  }
  return err instanceof Error ? err.message : 'Request failed';
}

export type UploadConfig = {
  maxBytes: number;
  /** Largest chunk the server accepts; the client never sends more. */
  chunkMaxBytes?: number;
  /** False when the server has no credential that can create collections. */
  canProvisionSources?: boolean;
};

export function useUploadConfig(enabled = true) {
  return useQuery<UploadConfig, Error | HTTPError>({
    queryKey: UPLOAD_CONFIG_QUERY_KEY,
    queryFn: () => cbtServer('uploads/config').json<UploadConfig>(),
    enabled,
  });
}

export function useUploadJobs(enabled = true) {
  return useQuery<{ jobs: UploadJobSummary[] }, Error | HTTPError>({
    queryKey: UPLOAD_JOBS_QUERY_KEY,
    queryFn: () =>
      cbtServer('uploads/jobs').json<{ jobs: UploadJobSummary[] }>(),
    enabled,
    refetchInterval: query => {
      const jobs = query.state.data?.jobs ?? [];
      const hasActive = jobs.some(
        j => j.status === 'pending' || j.status === 'running',
      );
      return hasActive ? 1500 : false;
    },
  });
}

export function useUploadJob(jobId: string | null) {
  return useQuery<{ job: UploadJobSummary }, Error | HTTPError>({
    queryKey: [...UPLOAD_JOBS_QUERY_KEY, jobId],
    queryFn: () =>
      cbtServer(`uploads/jobs/${encodeURIComponent(jobId ?? '')}`).json<{
        job: UploadJobSummary;
      }>(),
    enabled: Boolean(jobId),
    refetchInterval: query => {
      const st = query.state.data?.job.status;
      return st === 'pending' || st === 'running' ? 1000 : false;
    },
  });
}

export async function uploadFileInChunks(opts: {
  file: File;
  onProgress?: (receivedBytes: number, totalBytes: number) => void;
  signal?: AbortSignal;
}): Promise<UploadSessionMeta> {
  const { file, onProgress, signal } = opts;
  // The server states its largest accepted chunk; fall back to the default
  // when the config cannot be read (the first chunk then reports any limit).
  const serverMax = await cbtServer('uploads/config', { signal })
    .json<UploadConfig>()
    .then(c => c.chunkMaxBytes)
    .catch(() => undefined);
  const chunkBytes = Math.max(
    1,
    Math.min(CHUNK_SIZE_BYTES, serverMax ?? CHUNK_SIZE_BYTES),
  );
  const createRes = await cbtServer('uploads/sessions', {
    method: 'POST',
    json: {
      fileName: file.name,
      totalBytes: file.size,
    },
    signal,
  }).json<{ session: UploadSessionMeta }>();

  let session = createRes.session;
  let offset = 0;

  while (offset < file.size) {
    const end = Math.min(offset + chunkBytes, file.size);
    const slice = file.slice(offset, end);
    const buf = await slice.arrayBuffer();
    const chunkRes = await cbtServer(
      `uploads/sessions/${encodeURIComponent(session.sessionId)}/chunks?offset=${offset}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: buf,
        signal,
      },
    ).json<{ session: UploadSessionMeta }>();
    session = chunkRes.session;
    offset = end;
    onProgress?.(offset, file.size);
  }

  return session;
}

export async function analyzeUploadSession(
  sessionId: string,
  overrideMapping?: Partial<UploadMapping>,
): Promise<AnalysisResult> {
  const res = await cbtServer(
    `uploads/sessions/${encodeURIComponent(sessionId)}/analyze`,
    {
      method: 'POST',
      json: overrideMapping ? { overrideMapping } : {},
    },
  ).json<{ analysis: AnalysisResult }>();
  return res.analysis;
}

export async function validateUploadTarget(
  target: UploadTargetPayload,
): Promise<UploadTargetValidationResponse> {
  try {
    const res = await cbtServer('uploads/validate-target', {
      method: 'POST',
      json: target,
    }).json<{
      compatible: boolean;
      alias?: string;
      collectionName?: string;
      timestampField?: string;
      otelLogShape?: boolean;
    }>();
    return {
      compatible: res.compatible,
      issues: [],
      targetCollection: res.collectionName,
      isOtelLogSource: res.otelLogShape,
    };
  } catch (err) {
    const msg = await extractApiErrorMessage(err);
    return {
      compatible: false,
      issues: [msg],
    };
  }
}

export function useStartUploadImport() {
  const queryClient = useQueryClient();
  return useMutation<
    { job: UploadJobSummary },
    Error | HTTPError,
    {
      sessionId: string;
      mapping: UploadMapping;
      target: UploadTargetPayload;
    }
  >({
    mutationFn: body =>
      cbtServer('uploads/import', {
        method: 'POST',
        json: body,
      }).json<{ job: UploadJobSummary }>(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: UPLOAD_JOBS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: ['sources'] });
    },
  });
}

export function useCancelUploadJob() {
  const queryClient = useQueryClient();
  return useMutation<{ job: UploadJobSummary }, Error | HTTPError, string>({
    mutationFn: jobId =>
      cbtServer(`uploads/jobs/${encodeURIComponent(jobId)}/cancel`, {
        method: 'POST',
      }).json<{ job: UploadJobSummary }>(),
    onSuccess: (_data, jobId) => {
      void queryClient.invalidateQueries({ queryKey: UPLOAD_JOBS_QUERY_KEY });
      void queryClient.invalidateQueries({
        queryKey: [...UPLOAD_JOBS_QUERY_KEY, jobId],
      });
    },
  });
}

export function getUploadErrorsCsvUrl(jobId: string): string {
  return `/api/uploads/jobs/${encodeURIComponent(jobId)}/errors.csv`;
}
