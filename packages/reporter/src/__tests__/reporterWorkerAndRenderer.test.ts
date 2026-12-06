import http from 'node:http';

import type { ClaimedRenderJob } from '@couchbase-traces/common-utils/dist/reporting/types';

import { ReporterApiClient } from '../apiClient';
import { buildChromiumLaunchArgs, SandboxedBrowserPool } from '../browserPool';
import type { ReporterConfig } from '../config';
import {
  buildDashboardRenderUrl,
  buildPdfFooterTemplate,
  renderDashboardArtifact,
  RenderExecutionError,
} from '../renderer';
import { createReporterHttpServer } from '../server';
import { ReporterWorker, splitBufferIntoChunks } from '../worker';

function makeClaimedJob(
  overrides?: Partial<ClaimedRenderJob['job']> & {
    layout?: 'print' | 'preserve';
    paperFormat?: 'A4' | 'Letter';
    landscape?: boolean;
    theme?: 'light' | 'dark';
  },
): ClaimedRenderJob {
  const {
    layout = 'print',
    paperFormat = 'A4',
    landscape = false,
    theme,
    ...jobOverrides
  } = overrides ?? {};

  return {
    renderToken: 'tok_abcdefghijklmnopqrstuvwxyz0123456789',
    renderExpiresAt: '2026-12-05T01:02:00.000Z',
    ownerDisplay: 'Alice <alice@cbt.test>',
    job: {
      id: 'job-1',
      type: 'pdf',
      status: 'running',
      ownerId: 'u-1',
      team: 't-1',
      options: { includeBom: false },
      sourceObject: {
        kind: 'dashboard',
        dashboardId: 'dash-42',
        dashboardName: 'Payments SLO',
        dateRange: ['2026-12-05T00:00:00.000Z', '2026-12-05T01:00:00.000Z'],
        granularity: '1 minute',
        filters: [{ type: 'lucene', condition: 'service.name:payments' }],
        dashboardFilters: {
          where: 'service.name:payments',
          whereLanguage: 'lucene',
          filters: ['env:prod'],
          tz: 'UTC',
        },
        tileFormat: 'csv',
        layout,
        paperFormat,
        landscape,
        ...(theme ? { theme } : {}),
      },
      fileName: 'payments-slo.pdf',
      contentType: 'application/pdf',
      progress: {
        rowsExported: 0,
        bytesWritten: 0,
        tilesCompleted: 0,
        tilesTotal: 2,
      },
      rowCount: 0,
      sizeBytes: 0,
      chunkCount: 0,
      truncated: false,
      attempts: 1,
      maxAttempts: 2,
      error: null,
      createdAt: '2026-12-05T01:00:00.000Z',
      updatedAt: '2026-12-05T01:00:01.000Z',
      startedAt: '2026-12-05T01:00:01.000Z',
      completedAt: null,
      expiresAt: '2026-12-12T01:00:00.000Z',
      downloadUrl: undefined,
      ...jobOverrides,
    },
  };
}

describe('Reporter sandboxed args, URL/footer builders, renderer, worker, and HTTP health server', () => {
  describe('Sandboxed Chromium launch flags', () => {
    it('forbids --no-sandbox and --disable-setuid-sandbox', () => {
      expect(() => buildChromiumLaunchArgs(['--no-sandbox'])).toThrow(
        /sandbox-disabling/i,
      );
      expect(() =>
        buildChromiumLaunchArgs(['  --DISABLE-SETUID-SANDBOX  ']),
      ).toThrow(/sandbox-disabling/i);
      const valid = buildChromiumLaunchArgs();
      expect(valid).toContain('--disable-dev-shm-usage');
      expect(valid).not.toContain('--no-sandbox');
    });
  });

  describe('URL and footer builders', () => {
    it('encodes print parameters, time range, filters, and renderToken cleanly', () => {
      const claimed = makeClaimedJob({
        layout: 'print',
        paperFormat: 'Letter',
        landscape: true,
      });
      if (claimed.job.sourceObject.kind !== 'dashboard') {
        throw new Error('expected dashboard');
      }
      const url = new URL(
        buildDashboardRenderUrl({
          appUrl: 'http://app:8080/',
          source: claimed.job.sourceObject,
          renderToken: claimed.renderToken,
        }),
      );
      expect(url.origin).toBe('http://app:8080');
      expect(url.pathname).toBe('/dashboards/dash-42');
      expect(url.searchParams.get('print')).toBe('1');
      expect(url.searchParams.get('layout')).toBe('print');
      expect(url.searchParams.get('paper')).toBe('Letter');
      expect(url.searchParams.get('landscape')).toBe('1');
      expect(url.searchParams.get('where')).toBe('service.name:payments');
      expect(url.searchParams.getAll('filters')).toEqual(['env:prod']);
      expect(url.searchParams.get('renderToken')).toBe(claimed.renderToken);
    });

    it('escapes HTML entities in PDF footer template', () => {
      const html = buildPdfFooterTemplate({
        ownerDisplay: '<script>alert("xss")</script>',
        generatedAtIso: '2026-12-05T14:30:00.000Z',
      });
      expect(html).not.toContain('<script>');
      expect(html).toContain('&lt;script&gt;');
      expect(html).toContain('2026-12-05 14:30:00 UTC');
      expect(html).toContain('pageNumber');
      expect(html).toContain('totalPages');
    });
  });

  describe('renderDashboardArtifact orchestration', () => {
    function makeMockPool(pageOverrides?: Record<string, unknown>) {
      const mainFrame = { url: () => 'http://app:8080/dashboards/dash-42' };
      const mockPage = {
        mainFrame: () => mainFrame,
        on: jest.fn(),
        emulateMedia: jest.fn(async () => undefined),
        goto: jest.fn(async () => ({ status: () => 200 })),
        waitForFunction: jest.fn(async () => undefined),
        evaluate: jest.fn(async () => null),
        pdf: jest.fn(async () => Buffer.from('%PDF-1.7-mock')),
        screenshot: jest.fn(async () => Buffer.from([0x89, 0x50, 0x4e, 0x47])),
        ...pageOverrides,
      };
      const mockContext = {
        route: jest.fn(async () => undefined),
        newPage: jest.fn(async () => mockPage),
      };
      const pool = {
        withEphemeralContext: jest.fn(
          async (_opts: unknown, fn: (ctx: unknown) => Promise<unknown>) =>
            fn(mockContext),
        ),
      } as unknown as SandboxedBrowserPool;
      return { pool, mockPage, mockContext };
    }

    it('renders Print PDF with paper format, margins, and header/footer', async () => {
      const { pool, mockPage } = makeMockPool();
      const claimed = makeClaimedJob({
        type: 'pdf',
        layout: 'print',
        paperFormat: 'A4',
        landscape: true,
      });

      const res = await renderDashboardArtifact({
        pool,
        claimed,
        appUrl: 'http://app:8080',
        appOrigin: 'http://app:8080',
        renderTimeoutMs: 30_000,
      });

      expect(res.buffer.toString('utf8')).toBe('%PDF-1.7-mock');
      expect(mockPage.emulateMedia).toHaveBeenCalledWith({
        media: 'print',
        colorScheme: 'light',
      });
      expect(mockPage.pdf).toHaveBeenCalledWith(
        expect.objectContaining({
          format: 'A4',
          landscape: true,
          displayHeaderFooter: true,
          printBackground: true,
        }),
      );
    });

    it('renders Preserve PDF as single continuous 1440px wide page and PNG at 2x scale', async () => {
      const { pool, mockPage } = makeMockPool({
        evaluate: jest
          .fn()
          .mockResolvedValueOnce(null) // __cbtRenderError
          .mockResolvedValueOnce(2400), // scrollHeight
      });
      const preservePdf = makeClaimedJob({
        type: 'pdf',
        layout: 'preserve',
        theme: 'dark',
      });

      await renderDashboardArtifact({
        pool,
        claimed: preservePdf,
        appUrl: 'http://app:8080',
        appOrigin: 'http://app:8080',
        renderTimeoutMs: 30_000,
      });
      expect(mockPage.pdf).toHaveBeenCalledWith(
        expect.objectContaining({
          width: '1440px',
          height: '2432px',
          displayHeaderFooter: false,
        }),
      );

      const { pool: pngPool, mockPage: pngPage } = makeMockPool();
      const pngJob = makeClaimedJob({
        type: 'png',
        layout: 'preserve',
        contentType: 'image/png',
        fileName: 'dash.png',
      });
      const pngRes = await renderDashboardArtifact({
        pool: pngPool,
        claimed: pngJob,
        appUrl: 'http://app:8080',
        appOrigin: 'http://app:8080',
        renderTimeoutMs: 30_000,
      });
      expect(pngPage.screenshot).toHaveBeenCalledWith(
        expect.objectContaining({ fullPage: true, animations: 'disabled' }),
      );
      expect(pngRes.buffer[0]).toBe(0x89);
    });

    it('marks render timeout as non-retryable and 502 server response as retryable', async () => {
      const { pool: timeoutPool } = makeMockPool({
        waitForFunction: jest.fn(async () => {
          throw new Error('Timeout 30000ms exceeded');
        }),
      });
      await expect(
        renderDashboardArtifact({
          pool: timeoutPool,
          claimed: makeClaimedJob(),
          appUrl: 'http://app:8080',
          appOrigin: 'http://app:8080',
          renderTimeoutMs: 30_000,
        }),
      ).rejects.toMatchObject({
        name: 'RenderExecutionError',
        retryable: false,
      });

      const { pool: err502Pool } = makeMockPool({
        goto: jest.fn(async () => ({ status: () => 502 })),
      });
      await expect(
        renderDashboardArtifact({
          pool: err502Pool,
          claimed: makeClaimedJob(),
          appUrl: 'http://app:8080',
          appOrigin: 'http://app:8080',
          renderTimeoutMs: 30_000,
        }),
      ).rejects.toMatchObject({
        name: 'RenderExecutionError',
        retryable: true,
      });
    });
  });

  describe('Chunk splitting, ReporterWorker, and /health + /ready endpoints', () => {
    it('splits buffers into exact chunk boundaries', () => {
      const buf = Buffer.alloc(25, 0x41);
      const chunks = splitBufferIntoChunks(buf, 10);
      expect(chunks.map(c => c.length)).toEqual([10, 10, 5]);
      expect(splitBufferIntoChunks(Buffer.alloc(0), 10)[0]?.length).toBe(0);
    });

    it('uploads multi-chunk PDF artifacts and serves /health and /ready', async () => {
      const config: ReporterConfig = {
        port: 0,
        apiUrl: 'http://127.0.0.1:8000',
        appUrl: 'http://127.0.0.1:8080',
        appOrigin: 'http://127.0.0.1:8080',
        reporterToken: 'secret-reporter-token',
        workerId: 'worker-test-1',
        concurrency: 2,
        pollIntervalMs: 5000,
        heartbeatIntervalMs: 60_000,
        renderTimeoutMs: 30_000,
        recycleAfterRenders: 10,
        chunkMaxBytes: 8,
        shutdownGraceMs: 1000,
        codeVersion: '1.2.0-test',
      };

      const uploadedChunks: Array<{ idx: number; bytes: Buffer }> = [];
      const apiClient = {
        claimNextJob: jest.fn(async () => null),
        heartbeatJob: jest.fn(async () => undefined),
        uploadChunk: jest.fn(
          async (_id: string, idx: number, chunk: Buffer) => {
            uploadedChunks.push({ idx, bytes: Buffer.from(chunk) });
          },
        ),
        completeJob: jest.fn(async () => undefined),
        failJob: jest.fn(async () => undefined),
        checkApiHealth: jest.fn(async () => true),
      } as unknown as ReporterApiClient;

      const mainFrame = {
        url: () => 'http://127.0.0.1:8080/dashboards/dash-42',
      };
      const pool = {
        rendersCompleted: 1,
        verifyReady: jest.fn(async () => true),
        close: jest.fn(async () => undefined),
        withEphemeralContext: jest.fn(
          async (_opts: unknown, fn: (ctx: unknown) => Promise<unknown>) =>
            fn({
              route: jest.fn(async () => undefined),
              newPage: jest.fn(async () => ({
                mainFrame: () => mainFrame,
                on: jest.fn(),
                emulateMedia: jest.fn(async () => undefined),
                goto: jest.fn(async () => ({ status: () => 200 })),
                waitForFunction: jest.fn(async () => undefined),
                evaluate: jest.fn(async () => null),
                pdf: jest.fn(async () => Buffer.from('0123456789ABCDEF0123')),
              })),
            }),
        ),
      } as unknown as SandboxedBrowserPool;

      const worker = new ReporterWorker(config, apiClient, pool);
      await worker.executeJob(makeClaimedJob());

      expect(uploadedChunks).toHaveLength(3);
      expect(
        Buffer.concat(uploadedChunks.map(c => c.bytes)).toString('utf8'),
      ).toBe('0123456789ABCDEF0123');
      expect(apiClient.completeJob).toHaveBeenCalledWith('job-1', {
        chunkCount: 3,
        sizeBytes: 20,
      });

      // Verify /health and /ready HTTP responses
      const server = createReporterHttpServer({
        config,
        worker,
        pool,
        apiClient,
      });
      await new Promise<void>(resolve =>
        server.listen(0, '127.0.0.1', resolve),
      );
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        throw new Error('Expected TCP address');
      }

      try {
        const healthRes = await fetch(`http://127.0.0.1:${addr.port}/health`);
        expect(healthRes.status).toBe(200);
        const healthBody = (await healthRes.json()) as Record<string, unknown>;
        expect(healthBody.version).toBe('1.2.0-test');

        const readyRes = await fetch(`http://127.0.0.1:${addr.port}/ready`);
        expect(readyRes.status).toBe(200);
        const readyBody = (await readyRes.json()) as Record<string, unknown>;
        expect(readyBody.ready).toBe(true);
      } finally {
        await new Promise<void>((resolve, reject) =>
          server.close(err => (err ? reject(err) : resolve())),
        );
        await worker.stop();
      }
    });

    it('reports retryable vs non-retryable failures to API client', async () => {
      const config: ReporterConfig = {
        port: 0,
        apiUrl: 'http://127.0.0.1:8000',
        appUrl: 'http://127.0.0.1:8080',
        appOrigin: 'http://127.0.0.1:8080',
        reporterToken: 'secret',
        workerId: 'w-1',
        concurrency: 1,
        pollIntervalMs: 5000,
        heartbeatIntervalMs: 60_000,
        renderTimeoutMs: 1000,
        recycleAfterRenders: 10,
        chunkMaxBytes: 1024,
        shutdownGraceMs: 500,
        codeVersion: 'test',
      };
      const failJob = jest.fn(async () => undefined);
      const apiClient = {
        heartbeatJob: jest.fn(async () => undefined),
        failJob,
      } as unknown as ReporterApiClient;
      const pool = {
        rendersCompleted: 0,
        close: jest.fn(async () => undefined),
        withEphemeralContext: jest.fn(async () => {
          throw new RenderExecutionError('Timed out', false);
        }),
      } as unknown as SandboxedBrowserPool;

      const worker = new ReporterWorker(config, apiClient, pool);
      await worker.executeJob(makeClaimedJob());
      expect(failJob).toHaveBeenCalledWith('job-1', {
        error: 'Timed out',
        retryable: false,
      });
      await worker.stop();
    });
  });

  // Ensure http import is used cleanly
  it('exposes http.Server instance from createReporterHttpServer', () => {
    const srv = createReporterHttpServer({
      config: {} as ReporterConfig,
      worker: {} as ReporterWorker,
      pool: {} as SandboxedBrowserPool,
      apiClient: {} as ReporterApiClient,
    });
    expect(srv).toBeInstanceOf(http.Server);
  });
});
