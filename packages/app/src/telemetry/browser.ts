import type { Attributes } from '@opentelemetry/api';

import { setAttributes, setUser } from '@/telemetry/attributes';
import { getSessions } from '@/telemetry/registry';

export { setAttributes, setUser };
export type { TelemetryUser } from '@/telemetry/attributes';

type ConsoleLevel = 'error' | 'warn' | 'info' | 'debug';

export type BrowserTelemetryOptions = {
  /** Base collector URL; signals go to `<endpoint>/v1/traces` and `/v1/logs`. */
  endpoint?: string;
  tracesEndpoint?: string;
  logsEndpoint?: string;
  apiKey?: string;
  serviceName: string;
  serviceVersion?: string;
  resourceAttributes?: Attributes;
  /** Lowest console level sent as log records. Default `error`; false turns it off. */
  console?: ConsoleLevel | false;
  /** Session replay. Default on. */
  replay?: boolean;
  maskAllText?: boolean;
  maskAllInputs?: boolean;
};

/** The current session id, or null before `init`. Not counted as activity. */
export function getSessionId(): string | null {
  return getSessions()?.current().id ?? null;
}

/** Ends the session and starts another; user and attributes carry over. */
export function startNewSession(): void {
  getSessions()?.startNew();
}

/**
 * Starts RUM, tracing and session replay. Only the first call on a page
 * counts. The SDK loads on demand so server rendering never imports it.
 */
export function init(options: BrowserTelemetryOptions): void {
  if (typeof document === 'undefined') return;
  import('@/telemetry/browserSdk')
    .then(sdk => sdk.start(options))
    .catch(err => console.error('[telemetry] failed to start', err));
}
