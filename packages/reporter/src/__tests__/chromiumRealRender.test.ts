import fs from 'node:fs';
import http from 'node:http';

import type { ClaimedRenderJob } from '@couchbase-traces/common-utils/dist/reporting/types';
import { chromium } from 'playwright-core';

import { SandboxedBrowserPool } from '../browserPool';
import { renderDashboardArtifact } from '../renderer';

function hasChromiumInstalled(): boolean {
  try {
    return fs.existsSync(chromium.executablePath());
  } catch {
    return false;
  }
}

function countPdfPages(pdfBuffer: Buffer): number {
  const latin1 = pdfBuffer.toString('latin1');
  const matches = latin1.match(/\/Type\s*\/Page\b/g);
  return matches ? matches.length : 0;
}

function readPngDimensions(pngBuffer: Buffer): {
  width: number;
  height: number;
} {
  // PNG magic (8 bytes) + chunk length (4 bytes) + "IHDR" (4 bytes) + width (4B BE) + height (4B BE)
  return {
    width: pngBuffer.readUInt32BE(16),
    height: pngBuffer.readUInt32BE(20),
  };
}

const describeWithChromium = hasChromiumInstalled() ? describe : describe.skip;

describeWithChromium(
  'Real sandboxed Chromium PDF, PNG, and SSRF isolation integration',
  () => {
    let appServer: http.Server;
    let appUrl: string;
    let foreignServer: http.Server;
    let foreignUrl: string;
    let foreignHits: string[];
    let pool: SandboxedBrowserPool;

    beforeAll(async () => {
      foreignHits = [];
      foreignServer = http.createServer((req, res) => {
        foreignHits.push(req.url ?? '/');
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('SECRET_INTERNAL_METADATA');
      });
      await new Promise<void>(resolve =>
        foreignServer.listen(0, '127.0.0.1', resolve),
      );
      const fAddr = foreignServer.address();
      if (!fAddr || typeof fAddr === 'string') {
        throw new Error('Expected foreign TCP address');
      }
      foreignUrl = `http://127.0.0.1:${fAddr.port}`;

      appServer = http.createServer((req, res) => {
        const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (parsed.pathname === '/dashboards/hijack') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html>
            <html><body>
              <script>window.location.href = ${JSON.stringify(`${foreignUrl}/hijack`)};</script>
            </body></html>`);
          return;
        }

        // Tall multi-tile dashboard with Markdown SSRF attempts + deterministic ready signal
        const tilesHtml = Array.from({ length: 8 }, (_, idx) => {
          return `<div class="tile" style="break-inside: avoid; page-break-inside: avoid; height: 280px; margin-bottom: 16px; border: 1px solid #ccc; padding: 16px; background: #f8fafc;">
            <h3>Tile ${idx + 1}: Service Latency P99</h3>
            <p>Couchbase Traces rendered tile content #${idx + 1}</p>
          </div>`;
        }).join('\n');

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><meta charset="utf-8"><title>SLO Report</title></head>
            <body style="margin: 0; padding: 24px; font-family: sans-serif;">
              <h1>Couchbase Traces — Production Overview</h1>
              <img src="${foreignUrl}/pixel.png" alt="external" />
              ${tilesHtml}
              <script>
                (async () => {
                  try {
                    await fetch(${JSON.stringify(`${foreignUrl}/ssrf-probe`)});
                  } catch (_err) {
                    // Expected: blocked by strict origin guard
                  }
                  document.documentElement.dataset.cbtRenderReady = 'true';
                  window.__cbtRenderComplete = true;
                })();
              </script>
            </body>
          </html>`);
      });

      await new Promise<void>(resolve =>
        appServer.listen(0, '127.0.0.1', resolve),
      );
      const aAddr = appServer.address();
      if (!aAddr || typeof aAddr === 'string') {
        throw new Error('Expected app TCP address');
      }
      appUrl = `http://127.0.0.1:${aAddr.port}`;

      pool = new SandboxedBrowserPool({ recycleAfterRenders: 2 });
    });

    afterAll(async () => {
      await pool.close();
      await new Promise<void>(resolve => appServer.close(() => resolve()));
      await new Promise<void>(resolve => foreignServer.close(() => resolve()));
    });

    function buildJob(params: {
      type: 'pdf' | 'png';
      dashboardId?: string;
      layout: 'print' | 'preserve';
      paperFormat?: 'A4' | 'Letter';
      landscape?: boolean;
      theme?: 'light' | 'dark';
    }): ClaimedRenderJob {
      return {
        renderToken: 'tok_real_chromium_test_0123456789abcdef',
        renderExpiresAt: '2026-12-05T01:02:00.000Z',
        ownerDisplay: 'Alice <alice@cbt.test>',
        job: {
          id: 'job-real-1',
          type: params.type,
          status: 'running',
          ownerId: 'u-1',
          team: 't-1',
          options: { includeBom: false },
          sourceObject: {
            kind: 'dashboard',
            dashboardId: params.dashboardId ?? 'multi-tile',
            dashboardName: 'Production Overview',
            dateRange: ['2026-12-05T00:00:00.000Z', '2026-12-05T01:00:00.000Z'],
            filters: [],
            tileFormat: 'csv',
            layout: params.layout,
            paperFormat: params.paperFormat ?? 'A4',
            landscape: params.landscape ?? false,
            ...(params.theme ? { theme: params.theme } : {}),
          },
          fileName: params.type === 'pdf' ? 'report.pdf' : 'report.png',
          contentType: params.type === 'pdf' ? 'application/pdf' : 'image/png',
          progress: { rowsExported: 0, bytesWritten: 0 },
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
        },
      };
    }

    it('renders multi-page Print-layout PDF and blocks embedded foreign subresources (SSRF)', async () => {
      foreignHits.length = 0;
      const res = await renderDashboardArtifact({
        pool,
        claimed: buildJob({
          type: 'pdf',
          layout: 'print',
          paperFormat: 'A4',
          landscape: false,
        }),
        appUrl,
        appOrigin: appUrl,
        renderTimeoutMs: 20_000,
      });

      expect(res.buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      expect(countPdfPages(res.buffer)).toBeGreaterThanOrEqual(2);
      // Both foreign <img> and foreign fetch() must be aborted before reaching foreignServer
      expect(res.blockedRequests).toBeGreaterThanOrEqual(2);
      expect(foreignHits).toEqual([]);
    }, 30_000);

    it('renders single-page Preserve-layout PDF and 2x high-DPI Preserve PNG across browser pool recycles', async () => {
      const pdfRes = await renderDashboardArtifact({
        pool,
        claimed: buildJob({
          type: 'pdf',
          layout: 'preserve',
          theme: 'dark',
        }),
        appUrl,
        appOrigin: appUrl,
        renderTimeoutMs: 20_000,
      });
      expect(pdfRes.buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      expect(countPdfPages(pdfRes.buffer)).toBe(1);

      // Next render crosses recycleAfterRenders=2 threshold cleanly
      const pngRes = await renderDashboardArtifact({
        pool,
        claimed: buildJob({
          type: 'png',
          layout: 'preserve',
          theme: 'light',
        }),
        appUrl,
        appOrigin: appUrl,
        renderTimeoutMs: 20_000,
      });
      expect(pngRes.buffer.subarray(0, 8)).toEqual(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      );
      const dims = readPngDimensions(pngRes.buffer);
      // 1440px viewport * 2x deviceScaleFactor = 2880px width
      expect(dims.width).toBe(2880);
      expect(dims.height).toBeGreaterThan(2000);

      // Visual snapshot stability: second PNG render of identical dashboard has 0% pixel diff
      const pngRes2 = await renderDashboardArtifact({
        pool,
        claimed: buildJob({
          type: 'png',
          layout: 'preserve',
          theme: 'light',
        }),
        appUrl,
        appOrigin: appUrl,
        renderTimeoutMs: 20_000,
      });
      expect(Buffer.compare(pngRes.buffer, pngRes2.buffer)).toBe(0);
      expect(pool.rendersCompleted).toBe(4);
    }, 30_000);

    it('aborts main-frame foreign navigation and fails the render job without hitting the foreign server', async () => {
      foreignHits.length = 0;
      await expect(
        renderDashboardArtifact({
          pool,
          claimed: buildJob({
            type: 'pdf',
            dashboardId: 'hijack',
            layout: 'print',
          }),
          appUrl,
          appOrigin: appUrl,
          renderTimeoutMs: 10_000,
        }),
      ).rejects.toMatchObject({
        name: 'RenderExecutionError',
        retryable: false,
      });
      expect(foreignHits).toEqual([]);
    }, 30_000);
  },
);
