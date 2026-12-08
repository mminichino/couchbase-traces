import type { NodeSDK } from '@opentelemetry/sdk-node';

type State = {
  sdk?: NodeSDK;
  stopCapture?: () => void;
  shutdown?: Promise<void>;
  handlersInstalled?: boolean;
};

const KEY = Symbol.for('@couchbase-traces/otel-node');

/**
 * One state object per process. A bundler can load this package twice (the
 * Next.js instrumentation hook and the server bundle), and both copies must
 * agree on whether the SDK runs.
 */
export function getState(): State {
  const holder = globalThis as Record<symbol, State | undefined>;
  return (holder[KEY] ??= {});
}
