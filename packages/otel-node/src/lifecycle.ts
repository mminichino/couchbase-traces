import { constants } from 'node:os';
import { isMainThread } from 'node:worker_threads';

import { metrics, trace } from '@opentelemetry/api';
import { logs, SeverityNumber } from '@opentelemetry/api-logs';

import { debug, warnOnce } from './diagnostics';
import { exceptionAttributes } from './exception';
import { getState } from './state';
import { DISTRO_NAME } from './version';

const DEFAULT_TIMEOUT_MS = 5000;

/** Resolves when `work` does, or when the time is up. Never rejects. */
async function bounded(work: Promise<unknown>, timeoutMillis: number) {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>(resolve => {
    timer = setTimeout(resolve, timeoutMillis);
    timer.unref();
  });
  try {
    await Promise.race([
      work.catch(err => debug('export failed', err)),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

type Flushable = {
  forceFlush?: () => Promise<void>;
  getDelegate?: () => Flushable | undefined;
};

/** Providers installed through the API are wrapped in proxies. */
function forceFlush(provider: unknown): Promise<void> {
  let target = provider as Flushable | undefined;
  for (let hops = 0; target && hops < 3; hops++) {
    if (typeof target.forceFlush === 'function') return target.forceFlush();
    target = target.getDelegate?.();
  }
  return Promise.resolve();
}

export async function flush(timeoutMillis = DEFAULT_TIMEOUT_MS): Promise<void> {
  const state = getState();
  if (state.shutdown) {
    await bounded(state.shutdown, timeoutMillis);
    return;
  }
  if (!state.sdk) return;
  await bounded(
    Promise.all([
      forceFlush(trace.getTracerProvider()),
      forceFlush(metrics.getMeterProvider()),
      forceFlush(logs.getLoggerProvider()),
    ]),
    timeoutMillis,
  );
}

export function shutdown(timeoutMillis = DEFAULT_TIMEOUT_MS): Promise<void> {
  const state = getState();
  if (state.shutdown) return state.shutdown;
  const { sdk } = state;
  if (!sdk) return Promise.resolve();
  state.stopCapture?.();
  state.shutdown = bounded(sdk.shutdown(), timeoutMillis);
  return state.shutdown;
}

type SignalName = 'SIGTERM' | 'SIGINT';

function installSignal(name: SignalName): void {
  const code = 128 + constants.signals[name];
  let first: number | undefined;
  process.on(name, () => {
    if (process.listenerCount(name) > 1) {
      // The app handles the signal; it decides when to exit.
      void flush();
      return;
    }
    const now = Date.now();
    if (first !== undefined) {
      if (now - first >= 1000) process.exit(code);
      return;
    }
    first = now;
    void shutdown().finally(() => process.exit(code));
  });
}

function logUncaught(thrown: unknown): void {
  const error = thrown instanceof Error ? thrown : undefined;
  logs.getLogger(DISTRO_NAME).emit({
    severityNumber: SeverityNumber.FATAL,
    severityText: 'FATAL',
    body: error?.message ?? String(thrown),
    attributes: {
      'exception.type': error?.name ?? typeof thrown,
      'exception.message': error?.message ?? String(thrown),
      ...(error?.stack ? { 'exception.stacktrace': error.stack } : {}),
      ...exceptionAttributes(thrown),
    },
  });
}

/** Installs flush-on-exit behavior once per process. */
export function installLifecycleHandlers(): void {
  const state = getState();
  if (state.handlersInstalled) return;
  state.handlersInstalled = true;

  process.on('beforeExit', () => {
    void shutdown();
  });
  if (!isMainThread) return;

  installSignal('SIGTERM');
  installSignal('SIGINT');
  process.on('uncaughtException', thrown => {
    try {
      logUncaught(thrown);
    } catch (err) {
      warnOnce('uncaught-log', 'Could not record an uncaught exception', err);
    }
    // Another handler means the app has its own policy.
    if (process.listenerCount('uncaughtException') > 1) {
      void flush();
      return;
    }
    const text =
      thrown instanceof Error
        ? (thrown.stack ?? thrown.message)
        : String(thrown);
    process.stderr.write(`${text}\n`);
    void shutdown().finally(() => process.exit(1));
  });
}
