# Spike S6: Server-side PDF & PNG rendering with headless Chromium

## Questions

1. Should headless Chromium run in a dedicated `couchbase-traces-reporter` container image or inside the existing `couchbase-traces-api` / `couchbase-traces` all-in-one image?
2. What are the real cold launch time, warm render latency, output artifact sizes, and RSS memory footprint for rendering a 20-tile dashboard (charts + tables) to A4 print-layout PDF and dark-mode preserve-layout PNG?
3. How does the worker know reliably when all asynchronous tile queries and Recharts/SVG animations have settled without flaky `waitForTimeout` sleeps?

## Reproducible method

```bash
node port/spikes/s6-playwright-pdf.mjs
```

Tested with `playwright@1.57.0` (`chromium_headless_shell-1200`) rendering a 20-tile grid of SVG line charts and tabular tiles with `window.__CBT_DASHBOARD_READY__` readiness signaling.

## Empirical findings

### 1. Measured latency, artifact size, and RSS memory

| Metric | Observed value |
|---|---|
| Cold `chromium.launch({ headless: true })` | **`170.1 ms`** |
| Warm context + 20-tile **Print layout A4 PDF** (`page.pdf`, light theme, header/footer pagination) | **`590.6 ms`**, `145,270 bytes` (`142 KiB`, valid `%PDF-1.4`) |
| Warm context + 20-tile **Preserve layout PNG** (`page.screenshot({ fullPage: true })`, dark theme, `deviceScaleFactor: 2`) | **`695.2 ms`**, `221,285 bytes` (`216 KiB`) |
| Chromium headless shell process tree RSS (`ps -axo rss,comm`) | **`299.6 MiB`** (single active render context) |
| Installed Chromium headless shell + system font/lib dependencies | **`~380–450 MiB`** uncompressed image layer |

### 2. Packaging decision: separate `couchbase-traces-reporter` image vs bundled in `api`

| Criterion | Bundled in `couchbase-traces-api` | Separate `couchbase-traces-reporter` (`packages/reporter` or `docker/reporter`) |
|---|---|---|
| `api` image size & CVE surface | Adds ~420 MiB + ~80 OS graphics/font packages (`libnss3`, `libatk`, `libpango`, `libgbm`, `fonts-noto`) to every API pod | **`api` stays lean and unchanged**; Chromium libs isolated to `reporter` |
| Memory isolation & OOM blast radius | Heavy dashboard render spike could OOM-kill user API/ingestion traffic | Isolated Kubernetes Deployment (`requests: 512Mi`, `limits: 1Gi`); API stays unaffected |
| Browser security sandboxing | Chromium shares network/env secrets with API process unless stripped | Reporter holds **only** `CBT_APP_INTERNAL_URL` and `cbt_meta` queue credentials; renders in ephemeral incognito `BrowserContext` with outbound external network blocked (`page.route('**/*', ...)` allowing only `CBT_APP_INTERNAL_URL` and `CBT_API_INTERNAL_URL`!) |
| All-in-one local image (`couchbase-traces`) | Optional | Included in `docker-compose` and Helm (`reporter.enabled: true` by default); all-in-one image can supervise `reporter` or omit when `CBT_REPORTER_ENABLED=false` |

### 3. Deterministic render-readiness handshake (zero arbitrary sleeps)

In `packages/app`, dashboard tiles fetch data via TanStack Query (`useIsFetching` / per-tile loading states) and render Recharts SVGs:
1. Report print route `/dashboards/:id/render?print=1&layout=print|preserve&theme=light|dark&from=...&to=...` disables Recharts CSS/JS entry animations (`isAnimationActive={false}` when `print=1`).
2. A lightweight `DashboardRenderReadyBeacon` component tracks:
   - Dashboard metadata loaded (`!isDashboardLoading`)
   - Active TanStack Query fetches (`useIsFetching() === 0` across at least 2 consecutive animation frames after initial mount)
   - `document.fonts.ready` resolved
   - Sets `document.documentElement.dataset.cbtRenderReady = 'true'` (and records tile error count in `dataset.cbtTileErrors`).
3. The Playwright worker awaits `page.waitForSelector('html[data-cbt-render-ready="true"]', { timeout: 45_000 })`, never `waitForTimeout`.

### 4. Short-lived scoped render token

- Browser cookies or long-lived user JWTs are **never** stored in `report_jobs`.
- Instead, `report_jobs/<id>` stores `{ createdBy, team, effectiveRoleSnapshot? }`.
- Immediately before opening the ephemeral `BrowserContext`, the reporter mints a **single-use / 2-minute TTL render token** in `cbt_meta.app.system` (`render_tok::<sha256(rawToken)>`, `expiry: 120s`) scoped strictly to:
  - `userId` + `teamId`
  - `dashboardId` (only that dashboard and the sources referenced by its tiles may be queried!)
  - Read-only (`POST /api/datasources/:id/query-config`, `GET /api/dashboards/:id`, `GET /api/sources`, `GET /api/me`).
- Token is passed via an `Authorization: Bearer cbt_rt_<opaque>` header injected via Playwright `context.setExtraHTTPHeaders` (never in URL query strings where logs might capture it!) and revoked in `finally` as soon as `page.pdf()` / `page.screenshot()` completes.

## Chosen design (for Phase A8)

1. Ship a dedicated **`ghcr.io/mminichino/couchbase-traces-reporter`** image (reusing the monorepo workspace + `playwright-core` + `chromium` headless shell + `fonts-liberation` / `fonts-noto-core`), plus Helm `reporter` Deployment (`replicas: 1`, `memory: 512Mi..1Gi`, `CBT_REPORTER_CONCURRENCY=2`) and Docker Compose `reporter` service.
2. Poll/claim `report_jobs` (`kind IN ['dashboard_pdf', 'dashboard_png']`, `status = 'queued'`) using CAS optimistic locking on `cbt_meta.app.report_jobs` so multiple reporter replicas never double-execute a job.
3. Enforce strict SSRF protection in Playwright via `context.route('**/*', ...)` allowing **only** origins matching `CBT_APP_INTERNAL_URL` and `CBT_API_INTERNAL_URL` (blocking `file://`, `169.254.169.254`, `localhost` other ports, and arbitrary internet URLs embedded in markdown tiles!).
4. Support both **Print layout** (multi-page A4/Letter light-mode report with cover header, time range, filter summary, crisp 2-column chart flow, `break-inside: avoid` per tile, and page numbers) and **Preserve layout** (exact pixel grid width `1440px`, light or dark theme, exported as multi-page PDF or high-DPI PNG).

## Rejected alternatives

- **Client-side `html2canvas` + `jsPDF`:** Fails on large scrollable tables, breaks SVG foreignObjects/fonts, cannot run headlessly from API/scheduled jobs, and violates `Decision D4`.
- **Bundling Chromium into `couchbase-traces-api`:** Bloats every API pod by ~420 MiB and couples headless browser memory spikes to the ingestion/query API process.
