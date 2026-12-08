import type { Attributes } from '@opentelemetry/api';
import { ConsoleInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/console';
import { ErrorsInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/errors';
import { FetchInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/fetch';
import { NavigationInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/navigation';
import { NavigationTimingInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/navigation-timing';
import { ResourceTimingInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/resource-timing';
import { UserActionInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/user-action';
import { WebVitalsInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/web-vitals';
import { XhrInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/xhr';
import { startBrowserSdk } from '@opentelemetry/browser-sdk';
import { browserDetector } from '@opentelemetry/browser-sdk/browser-detector';
import { LongTaskInstrumentation } from '@opentelemetry/instrumentation-long-task';
import { detectResources } from '@opentelemetry/resources';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace';

import {
  createLogDecorator,
  createSpanDecorator,
  setAttributes,
  setUser,
} from '@/telemetry/attributes';
import { resolveEndpoints } from '@/telemetry/endpoints';
import {
  exceptionAttributes,
  firstError,
  serializeConsoleArgs,
} from '@/telemetry/exceptions';
import { JsonLogExporter, JsonSpanExporter } from '@/telemetry/exporters';
import { ReplayExporter } from '@/telemetry/replay/exporter';
import { Recorder } from '@/telemetry/replay/recorder';
import { watchResourceErrors } from '@/telemetry/resourceErrors';
import { Sessions, trackActivity } from '@/telemetry/session';
import type { Destination } from '@/telemetry/transport';

export { setAttributes, setUser };
export type { TelemetryUser } from '@/telemetry/attributes';

type Instrumentations = NonNullable<
  Parameters<typeof startBrowserSdk>[0]
>['instrumentations'];

export const VERSION = process.env.NEXT_PUBLIC_APP_VERSION ?? '0.0.0';
const PAGE_FLAG = Symbol.for('couchbase-traces.browser-telemetry');
const BATCH = { maxExportBatchSize: 64, scheduledDelayMillis: 5000 };

type ConsoleLevel = 'error' | 'warn' | 'info' | 'debug';
const CONSOLE_METHODS = {
  error: ['error'],
  warn: ['warn', 'error'],
  info: ['info', 'warn', 'error'],
  debug: ['log', 'info', 'warn', 'error', 'debug'],
} as const satisfies Record<ConsoleLevel, readonly string[]>;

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

let sessions: Sessions | undefined;

/** The current session id, or null before `init`. Not counted as activity. */
export function getSessionId(): string | null {
  return sessions ? sessions.current().id : null;
}

/** Ends the session and starts another; user and attributes carry over. */
export function startNewSession(): void {
  sessions?.startNew();
}

function resourceAttributes(options: BrowserTelemetryOptions): Attributes {
  const detected = detectResources({ detectors: [browserDetector] }).attributes;
  return {
    ...detected,
    ...options.resourceAttributes,
    'telemetry.distro.name': 'couchbase-traces-browser',
    'telemetry.distro.version': VERSION,
    'service.name': options.serviceName,
    ...(options.serviceVersion
      ? { 'service.version': options.serviceVersion }
      : {}),
  };
}

function instrumentations(
  options: BrowserTelemetryOptions,
  ignore: string[],
  pendingConsoleError: { current?: Error },
): NonNullable<Instrumentations> {
  const list: NonNullable<Instrumentations> = [
    new NavigationTimingInstrumentation({ enabled: false }),
    new NavigationInstrumentation({ enabled: false }),
    new FetchInstrumentation({ enabled: false, ignoreUrls: ignore }),
    new XhrInstrumentation({ enabled: false, ignoreUrls: ignore }),
    new UserActionInstrumentation({ enabled: false }),
    new WebVitalsInstrumentation({ enabled: false }),
    new ResourceTimingInstrumentation({ enabled: false, ignoreUrls: ignore }),
    new LongTaskInstrumentation({ enabled: false }),
    new ErrorsInstrumentation({
      enabled: false,
      applyCustomAttributes: error => exceptionAttributes(error),
    }),
  ];
  const level = options.console === undefined ? 'error' : options.console;
  if (level !== false) {
    list.push(
      new ConsoleInstrumentation({
        enabled: false,
        logMethods: [...CONSOLE_METHODS[level]],
        messageSerializer: args => {
          pendingConsoleError.current = firstError(args);
          return serializeConsoleArgs(args);
        },
      }),
    );
  }
  return list;
}

/** Starts RUM, tracing and session replay. Only the first call on a page counts. */
export function init(options: BrowserTelemetryOptions): void {
  if (typeof document === 'undefined') return;
  if (Reflect.get(window, PAGE_FLAG) === true) {
    console.warn('[telemetry] init was already called on this page');
    return;
  }

  const urls = resolveEndpoints(options);
  if ((!urls.traces && !urls.logs) || !options.serviceName) {
    console.error(
      '[telemetry] not started: set serviceName and a collector endpoint',
    );
    return;
  }
  Reflect.set(window, PAGE_FLAG, true);

  try {
    const headers: Record<string, string> = options.apiKey
      ? { authorization: options.apiKey }
      : {};
    const attributes = resourceAttributes(options);
    sessions = new Sessions();
    trackActivity(sessions, window);
    const sessionId = () => sessions!.current().id;

    const pendingConsoleError: { current?: Error } = {};
    const spanProcessors = [createSpanDecorator(sessionId)];
    const logProcessors = [
      createLogDecorator(sessionId, record => {
        const error = pendingConsoleError.current;
        if (record.eventName !== 'browser.console' || !error) return undefined;
        pendingConsoleError.current = undefined;
        return exceptionAttributes(error);
      }),
    ];
    const destination = (url: string, label: string): Destination => ({
      url,
      headers,
      label,
    });
    if (urls.traces) {
      spanProcessors.push(
        new BatchSpanProcessor({
          exporter: new JsonSpanExporter(destination(urls.traces, 'traces')),
          ...BATCH,
        }),
      );
    }
    if (urls.logs) {
      logProcessors.push(
        new BatchLogRecordProcessor({
          exporter: new JsonLogExporter(destination(urls.logs, 'logs')),
          ...BATCH,
        }),
      );
    }

    const ignore = [urls.traces, urls.logs].filter(
      (url): url is string => url !== undefined,
    );
    startBrowserSdk({
      resourceAttributes: attributes,
      instrumentations: instrumentations(options, ignore, pendingConsoleError),
      traces: { processors: spanProcessors },
      logs: { processors: logProcessors },
    });
    watchResourceErrors(window);

    if (options.replay !== false && urls.logs) {
      const exporter = new ReplayExporter(
        destination(urls.logs, 'session replay'),
        () => attributes,
      );
      exporter.start();
      new Recorder({
        sessions,
        sink: exporter,
        maskAllText: options.maskAllText ?? true,
        maskAllInputs: options.maskAllInputs ?? true,
      }).start();
      const flush = () => void exporter.flush();
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flush();
      });
      window.addEventListener('pagehide', flush);
    }
  } catch (err) {
    console.error('[telemetry] failed to start', err);
  }
}
