import {
  type ClaimedRenderJob,
  ClaimedRenderJobSchema,
  type ReportProgress,
} from '@couchbase-traces/common-utils/dist/reporting/types';

export class ReporterApiError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = 'ReporterApiError';
  }
}

export class ReporterApiClient {
  constructor(
    private readonly opts: {
      apiUrl: string;
      reporterToken: string;
      workerId: string;
    },
  ) {}

  private authHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: `Bearer ${this.opts.reporterToken}`,
      ...extra,
    };
  }

  async checkApiHealth(): Promise<boolean> {
    try {
      const res = await fetch(`${this.opts.apiUrl}/health`, {
        signal: AbortSignal.timeout(5_000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async claimNextJob(): Promise<ClaimedRenderJob | null> {
    const res = await fetch(`${this.opts.apiUrl}/internal/reporter/claim`, {
      method: 'POST',
      headers: this.authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ workerId: this.opts.workerId }),
      signal: AbortSignal.timeout(15_000),
    });

    if (res.status === 204) {
      return null;
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new ReporterApiError(
        `Claim failed (${res.status}): ${text.slice(0, 200)}`,
        res.status,
      );
    }

    const json: unknown = await res.json();
    return ClaimedRenderJobSchema.parse(json);
  }

  async heartbeatJob(
    jobId: string,
    progress?: Partial<ReportProgress>,
  ): Promise<void> {
    const res = await fetch(
      `${this.opts.apiUrl}/internal/reporter/jobs/${encodeURIComponent(jobId)}/heartbeat`,
      {
        method: 'POST',
        headers: this.authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          workerId: this.opts.workerId,
          ...(progress ? { progress } : {}),
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new ReporterApiError(
        `Heartbeat failed (${res.status}): ${text.slice(0, 200)}`,
        res.status,
      );
    }
  }

  async uploadChunk(
    jobId: string,
    chunkIndex: number,
    chunk: Buffer,
  ): Promise<void> {
    const res = await fetch(
      `${this.opts.apiUrl}/internal/reporter/jobs/${encodeURIComponent(jobId)}/chunks/${chunkIndex}`,
      {
        method: 'PUT',
        headers: this.authHeaders({
          'Content-Type': 'application/octet-stream',
          'X-CBT-Worker-Id': this.opts.workerId,
        }),
        body: new Uint8Array(chunk),
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new ReporterApiError(
        `Chunk ${chunkIndex} upload failed (${res.status}): ${text.slice(0, 200)}`,
        res.status,
      );
    }
  }

  async completeJob(
    jobId: string,
    params: { chunkCount: number; sizeBytes: number },
  ): Promise<void> {
    const res = await fetch(
      `${this.opts.apiUrl}/internal/reporter/jobs/${encodeURIComponent(jobId)}/complete`,
      {
        method: 'POST',
        headers: this.authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          workerId: this.opts.workerId,
          chunkCount: params.chunkCount,
          sizeBytes: params.sizeBytes,
        }),
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new ReporterApiError(
        `Complete failed (${res.status}): ${text.slice(0, 200)}`,
        res.status,
      );
    }
  }

  async failJob(
    jobId: string,
    params: { error: string; retryable: boolean },
  ): Promise<void> {
    const res = await fetch(
      `${this.opts.apiUrl}/internal/reporter/jobs/${encodeURIComponent(jobId)}/fail`,
      {
        method: 'POST',
        headers: this.authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          workerId: this.opts.workerId,
          error: params.error.slice(0, 1_900),
          retryable: params.retryable,
        }),
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (!res.ok && res.status !== 409 && res.status !== 404) {
      const text = await res.text().catch(() => '');
      throw new ReporterApiError(
        `Fail report update failed (${res.status}): ${text.slice(0, 200)}`,
        res.status,
      );
    }
  }
}
