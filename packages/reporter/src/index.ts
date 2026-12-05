import {
  flush,
  init as initOtel,
  shutdown as shutdownOtel,
} from '@couchbase-traces/otel-node';

import { ReporterApiClient } from './apiClient';
import { SandboxedBrowserPool } from './browserPool';
import { loadReporterConfig } from './config';
import { createReporterHttpServer } from './server';
import { ReporterWorker } from './worker';

async function main(): Promise<void> {
  initOtel({
    serviceName: process.env.OTEL_SERVICE_NAME || 'cbt-oss-reporter',
  });

  const config = loadReporterConfig();
  const apiClient = new ReporterApiClient({
    apiUrl: config.apiUrl,
    reporterToken: config.reporterToken,
    workerId: config.workerId,
  });
  const pool = new SandboxedBrowserPool({
    recycleAfterRenders: config.recycleAfterRenders,
    executablePath: config.chromiumExecutablePath,
  });
  const worker = new ReporterWorker(config, apiClient, pool);
  const server = createReporterHttpServer({ config, worker, pool, apiClient });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, '0.0.0.0', () => resolve());
  });

  console.log(
    `[reporter] listening on :${config.port} (workerId=${config.workerId}, concurrency=${config.concurrency})`,
  );
  worker.start();

  let shuttingDown = false;
  const handleSignal = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[reporter] received ${signal}, draining active renders...`);
    void (async () => {
      await worker.stop();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await flush().catch(() => undefined);
      await shutdownOtel().catch(() => undefined);
      process.exit(0);
    })();
  };

  process.on('SIGTERM', () => handleSignal('SIGTERM'));
  process.on('SIGINT', () => handleSignal('SIGINT'));
}

main().catch(err => {
  console.error('[reporter] fatal startup error:', err);
  void flush().finally(() => process.exit(1));
});
