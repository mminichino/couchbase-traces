import type { ClaimedRenderJob } from '@couchbase-traces/common-utils/dist/reporting/types';

import { ReporterApiClient } from './apiClient';
import { SandboxedBrowserPool } from './browserPool';
import type { ReporterConfig } from './config';
import { renderDurationHistogram, rendersCounter } from './metrics';
import { renderDashboardArtifact, RenderExecutionError } from './renderer';

export function splitBufferIntoChunks(
  buffer: Buffer,
  chunkMaxBytes: number,
): Buffer[] {
  if (buffer.length === 0) {
    return [Buffer.alloc(0)];
  }
  const chunks: Buffer[] = [];
  for (let offset = 0; offset < buffer.length; offset += chunkMaxBytes) {
    chunks.push(buffer.subarray(offset, offset + chunkMaxBytes));
  }
  return chunks;
}

export class ReporterWorker {
  private stopping = false;
  private activeCount = 0;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private wakeResolve: (() => void) | null = null;
  private readonly inflight = new Set<Promise<void>>();

  constructor(
    private readonly config: ReporterConfig,
    private readonly apiClient: ReporterApiClient,
    private readonly pool: SandboxedBrowserPool,
  ) {}

  get activeRenders(): number {
    return this.activeCount;
  }

  get rendersCompleted(): number {
    return this.pool.rendersCompleted;
  }

  start(): void {
    this.stopping = false;
    void this.loop();
  }

  wake(): void {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.wakeResolve) {
      const resolve = this.wakeResolve;
      this.wakeResolve = null;
      resolve();
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.wake();
    if (this.inflight.size > 0) {
      await Promise.race([
        Promise.allSettled([...this.inflight]),
        new Promise<void>(resolve =>
          setTimeout(resolve, this.config.shutdownGraceMs),
        ),
      ]);
    }
    await this.pool.close();
  }

  private sleep(ms: number): Promise<void> {
    if (this.stopping) return Promise.resolve();
    return new Promise(resolve => {
      this.wakeResolve = resolve;
      this.pollTimer = setTimeout(() => {
        this.pollTimer = null;
        this.wakeResolve = null;
        resolve();
      }, ms);
    });
  }

  private async loop(): Promise<void> {
    while (!this.stopping) {
      try {
        while (!this.stopping && this.activeCount < this.config.concurrency) {
          const claimed = await this.apiClient.claimNextJob();
          if (!claimed) {
            break;
          }
          this.activeCount += 1;
          const task = this.executeJob(claimed).finally(() => {
            this.activeCount -= 1;
            this.inflight.delete(task);
            this.wake();
          });
          this.inflight.add(task);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[reporter] poll error: ${msg}`);
      }
      await this.sleep(this.config.pollIntervalMs);
    }
  }

  async executeJob(claimed: ClaimedRenderJob): Promise<void> {
    const startMs = Date.now();
    const { job } = claimed;
    const heartbeat = setInterval(() => {
      void this.apiClient.heartbeatJob(job.id).catch(() => undefined);
    }, this.config.heartbeatIntervalMs);

    try {
      const { buffer } = await renderDashboardArtifact({
        pool: this.pool,
        claimed,
        appUrl: this.config.appUrl,
        appOrigin: this.config.appOrigin,
        renderTimeoutMs: this.config.renderTimeoutMs,
      });

      const chunks = splitBufferIntoChunks(buffer, this.config.chunkMaxBytes);
      let uploadedBytes = 0;
      for (const [idx, chunk] of chunks.entries()) {
        await this.apiClient.uploadChunk(job.id, idx, chunk);
        uploadedBytes += chunk.length;
        await this.apiClient
          .heartbeatJob(job.id, { bytesWritten: uploadedBytes })
          .catch(() => undefined);
      }

      await this.apiClient.completeJob(job.id, {
        chunkCount: chunks.length,
        sizeBytes: buffer.length,
      });

      const durationMs = Date.now() - startMs;
      rendersCounter.add(1, { type: job.type, outcome: 'completed' });
      renderDurationHistogram.record(durationMs, {
        type: job.type,
        outcome: 'completed',
      });
    } catch (err) {
      const durationMs = Date.now() - startMs;
      const message =
        err instanceof Error ? err.message : 'Unexpected render failure';
      const retryable =
        err instanceof RenderExecutionError ? err.retryable : true;

      rendersCounter.add(1, { type: job.type, outcome: 'failed' });
      renderDurationHistogram.record(durationMs, {
        type: job.type,
        outcome: 'failed',
      });

      await this.apiClient
        .failJob(job.id, { error: message, retryable })
        .catch(failErr => {
          console.error(
            `[reporter] failed to report job ${job.id} failure:`,
            failErr,
          );
        });
    } finally {
      clearInterval(heartbeat);
    }
  }
}
