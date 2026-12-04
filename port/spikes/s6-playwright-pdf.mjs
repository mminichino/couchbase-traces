#!/usr/bin/env node
/**
 * Spike S6: Headless Playwright Chromium PDF & PNG Dashboard Rendering
 *
 * Renders a synthetic 20-tile observability dashboard (SVG charts + tables) in
 * both print-optimized light layout (A4 PDF) and dark preserve-layout (PNG + PDF),
 * measuring cold browser launch, warm render latency, output sizes, and RSS.
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';

const require = createRequire(
  new URL('../../packages/app/package.json', import.meta.url),
);
const { chromium } = require('@playwright/test');

function buildDashboardHtml(theme) {
  const bg = theme === 'dark' ? '#141517' : '#ffffff';
  const cardBg = theme === 'dark' ? '#1a1b1e' : '#f8f9fa';
  const fg = theme === 'dark' ? '#e9ecef' : '#212529';
  const tiles = Array.from({ length: 20 }, (_, i) => {
    const bars = Array.from(
      { length: 24 },
      (__, j) =>
        `<rect x="${j * 14}" y="${80 - ((i * 7 + j * 13) % 70)}" width="10" height="${(i * 7 + j * 13) % 70}" fill="#228be6" rx="2" />`,
    ).join('');
    return `
      <div class="tile">
        <div class="tile-title">Tile ${i + 1} — p95 latency by service</div>
        <svg viewBox="0 0 340 90" width="100%" height="90">${bars}</svg>
      </div>`;
  }).join('\n');

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    body { margin: 0; padding: 24px; background: ${bg}; color: ${fg}; font-family: system-ui, -apple-system, sans-serif; }
    h1 { font-size: 20px; margin: 0 0 16px; }
    .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; }
    .tile { background: ${cardBg}; border: 1px solid rgba(128,128,128,0.25); border-radius: 6px; padding: 12px; break-inside: avoid; }
    .tile-title { font-size: 13px; font-weight: 600; margin-bottom: 8px; }
  </style>
</head>
<body data-cbt-render-ready="true">
  <h1>Production Overview — 2026-05-01 00:00Z to 01:00Z (UTC)</h1>
  <div class="grid">${tiles}</div>
</body>
</html>`;
}

function measureChromiumTreeRssMb() {
  try {
    const out = execFileSync('ps', ['-axo', 'rss=,comm='], {
      encoding: 'utf8',
    });
    let totalKb = 0;
    for (const line of out.trim().split('\n')) {
      if (/headless[-_]shell/i.test(line)) {
        const kb = parseInt(line.trim().split(/\s+/)[0], 10);
        if (Number.isFinite(kb)) totalKb += kb;
      }
    }
    return +(totalKb / 1024).toFixed(1);
  } catch {
    return null;
  }
}

async function main() {
  const tLaunch0 = performance.now();
  const browser = await chromium.launch({
    headless: true,
    args: ['--disable-dev-shm-usage', '--no-sandbox'],
  });
  const launchMs = +(performance.now() - tLaunch0).toFixed(1);

  try {
    // 1. Print-layout A4 PDF
    const tPdf0 = performance.now();
    const ctx1 = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    });
    const page1 = await ctx1.newPage();
    await page1.setContent(buildDashboardHtml('light'), {
      waitUntil: 'networkidle',
    });
    await page1.waitForSelector('[data-cbt-render-ready="true"]');
    const pdfBuf = await page1.pdf({
      format: 'A4',
      printBackground: true,
      margin: { top: '12mm', bottom: '12mm', left: '10mm', right: '10mm' },
    });
    const printPdfMs = +(performance.now() - tPdf0).toFixed(1);
    const rssDuringRenderMb = measureChromiumTreeRssMb();
    await ctx1.close();

    // 2. Preserve-layout dark PNG + Landscape PDF (warm browser)
    const tPng0 = performance.now();
    const ctx2 = await browser.newContext({
      viewport: { width: 1600, height: 1200 },
      deviceScaleFactor: 2,
    });
    const page2 = await ctx2.newPage();
    await page2.setContent(buildDashboardHtml('dark'), {
      waitUntil: 'networkidle',
    });
    await page2.waitForSelector('[data-cbt-render-ready="true"]');
    const pngBuf = await page2.screenshot({ fullPage: true, type: 'png' });
    const preservePngMs = +(performance.now() - tPng0).toFixed(1);
    await ctx2.close();

    console.log(
      JSON.stringify(
        {
          playwrightVersion: require('@playwright/test/package.json').version,
          coldBrowserLaunchMs: launchMs,
          printPdf20Tiles: {
            renderMs: printPdfMs,
            bytes: pdfBuf.byteLength,
            pdfHeader: pdfBuf.subarray(0, 8).toString('ascii'),
          },
          preservePng20TilesWarm: {
            renderMs: preservePngMs,
            bytes: pngBuf.byteLength,
          },
          chromiumProcessesRssMb: rssDuringRenderMb,
        },
        null,
        2,
      ),
    );
  } finally {
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
