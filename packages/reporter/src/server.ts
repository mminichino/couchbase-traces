import http from 'node:http';

import type { ReporterApiClient } from './apiClient';
import type { SandboxedBrowserPool } from './browserPool';
import type { ReporterConfig } from './config';
import type { ReporterWorker } from './worker';

export function createReporterHttpServer(deps: {
  config: ReporterConfig;
  worker: ReporterWorker;
  pool: SandboxedBrowserPool;
  apiClient: ReporterApiClient;
}): http.Server {
  return http.createServer((req, res) => {
    const url = req.url?.split('?')[0] ?? '/';

    if ((req.method === 'GET' || req.method === 'HEAD') && url === '/health') {
      const body = JSON.stringify({
        data: 'OK',
        version: deps.config.codeVersion,
        workerId: deps.config.workerId,
        activeRenders: deps.worker.activeRenders,
        rendersCompleted: deps.worker.rendersCompleted,
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && url === '/ready') {
      void (async () => {
        const [browserOk, apiOk] = await Promise.all([
          deps.pool.verifyReady(),
          deps.apiClient.checkApiHealth(),
        ]);
        const ok = browserOk && apiOk;
        const body = JSON.stringify({
          ready: ok,
          browser: browserOk,
          api: apiOk,
          version: deps.config.codeVersion,
        });
        res.writeHead(ok ? 200 : 503, { 'Content-Type': 'application/json' });
        res.end(req.method === 'HEAD' ? undefined : body);
      })();
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });
}
