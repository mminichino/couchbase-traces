import {
  getNodeAutoInstrumentations,
  type InstrumentationConfigMap,
} from '@opentelemetry/auto-instrumentations-node';
import { getBooleanFromEnv } from '@opentelemetry/core';
import type { Instrumentation } from '@opentelemetry/instrumentation';
import { ConsoleInstrumentation } from '@opentelemetry/instrumentation-console';

import { captureFetchBodies } from './capture/fetch';
import { createHttpBodyHooks } from './capture/http';
import type { OtelNodeOptions } from './config';
import { warn, warnOnce } from './diagnostics';

const HTTP = '@opentelemetry/instrumentation-http' as const;
const UNDICI = '@opentelemetry/instrumentation-undici' as const;
const ROUTER = '@opentelemetry/instrumentation-router' as const;
const CONSOLE = '@opentelemetry/instrumentation-console';

const DEFAULT_SANITIZED = [
  'authorization',
  'cookie',
  'set-cookie',
  'proxy-authorization',
  'x-api-key',
];

const csv = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);

/** Names as OTEL_NODE_*_INSTRUMENTATIONS write them: `http` or the full package. */
function instrumentationNames(variable: string): string[] {
  return csv(process.env[variable]).map(name =>
    name.startsWith('@') ? name : `@opentelemetry/instrumentation-${name}`,
  );
}

/** Env names, then the caller's, lower-cased, with sanitized names dropped. */
function headerList(
  envName: string,
  fromCaller: string[] | undefined,
  sanitized: Set<string>,
): string[] {
  const merged = [...csv(process.env[envName]), ...(fromCaller ?? [])]
    .map(name => name.toLowerCase())
    .filter(name => {
      if (!sanitized.has(name)) return true;
      warnOnce(
        `sanitized-${name}`,
        `Header "${name}" is on the sanitize list and will not be captured.`,
      );
      return false;
    });
  return [...new Set(merged)];
}

const HEADER_ENV = 'OTEL_INSTRUMENTATION_HTTP_CAPTURE_HEADERS_';

/** Runs our hook first, then the caller's. */
function chain<Args extends unknown[]>(
  ours: (...args: Args) => void,
  theirs: ((...args: Args) => void) | undefined,
): (...args: Args) => void {
  return (...args) => {
    ours(...args);
    theirs?.(...args);
  };
}

export type BuiltInstrumentations = {
  instrumentations: Instrumentation[];
  config: InstrumentationConfigMap;
  /** Detaches the fetch body subscriptions. */
  unsubscribe?: () => void;
};

export function composeInstrumentationConfig(
  caller: InstrumentationConfigMap | undefined,
  bodyCapture: boolean,
): { map: InstrumentationConfigMap; unsubscribe?: () => void } {
  const map: InstrumentationConfigMap = { ...caller };
  let unsubscribe: (() => void) | undefined;

  // The router instrumentation duplicates what express already reports.
  if (
    !instrumentationNames('OTEL_NODE_ENABLED_INSTRUMENTATIONS').includes(ROUTER)
  ) {
    map[ROUTER] = { enabled: false, ...map[ROUTER] };
  }

  const sanitized = new Set(
    process.env.OTEL_INSTRUMENTATION_HTTP_CAPTURE_HEADERS_SANITIZE_FIELDS ===
    undefined
      ? DEFAULT_SANITIZED
      : csv(
          process.env.OTEL_INSTRUMENTATION_HTTP_CAPTURE_HEADERS_SANITIZE_FIELDS,
        ).map(name => name.toLowerCase()),
  );
  const http = { ...map[HTTP] };
  const mine = http.headersToSpanAttributes;
  const lists = {
    server: {
      requestHeaders: headerList(
        `${HEADER_ENV}SERVER_REQUEST`,
        mine?.server?.requestHeaders,
        sanitized,
      ),
      responseHeaders: headerList(
        `${HEADER_ENV}SERVER_RESPONSE`,
        mine?.server?.responseHeaders,
        sanitized,
      ),
    },
    client: {
      requestHeaders: headerList(
        `${HEADER_ENV}CLIENT_REQUEST`,
        mine?.client?.requestHeaders,
        sanitized,
      ),
      responseHeaders: headerList(
        `${HEADER_ENV}CLIENT_RESPONSE`,
        mine?.client?.responseHeaders,
        sanitized,
      ),
    },
  };
  http.headersToSpanAttributes = lists;

  const undici = { ...map[UNDICI] };
  const undiciLists = {
    requestHeaders: lists.client.requestHeaders,
    responseHeaders: lists.client.responseHeaders,
  };
  undici.headersToSpanAttributes =
    undiciLists.requestHeaders.length || undiciLists.responseHeaders.length
      ? undiciLists
      : {};

  if (bodyCapture) {
    const hooks = createHttpBodyHooks();
    http.requestHook = chain(hooks.requestHook, http.requestHook);
    http.responseHook = chain(hooks.responseHook, http.responseHook);
    http.applyCustomAttributesOnSpan = chain(
      hooks.applyCustomAttributesOnSpan,
      http.applyCustomAttributesOnSpan,
    );
    const fetchCapture = captureFetchBodies();
    if (fetchCapture) {
      undici.requestHook = chain(fetchCapture.requestHook, undici.requestHook);
      undici.responseHook = chain(
        fetchCapture.responseHook,
        undici.responseHook,
      );
      unsubscribe = fetchCapture.unsubscribe;
    }
  }

  map[HTTP] = http;
  map[UNDICI] = undici;
  return { map, unsubscribe };
}

function consoleExporterSelected(): boolean {
  return [
    'OTEL_TRACES_EXPORTER',
    'OTEL_METRICS_EXPORTER',
    'OTEL_LOGS_EXPORTER',
  ].some(name => csv(process.env[name]).includes('console'));
}

function consoleInstrumentationEnabled(): boolean {
  if (
    instrumentationNames('OTEL_NODE_DISABLED_INSTRUMENTATIONS').includes(
      CONSOLE,
    )
  ) {
    return false;
  }
  if (!process.env.OTEL_NODE_ENABLED_INSTRUMENTATIONS) return true;
  return instrumentationNames('OTEL_NODE_ENABLED_INSTRUMENTATIONS').includes(
    CONSOLE,
  );
}

export function buildInstrumentations(
  options: OtelNodeOptions,
): BuiltInstrumentations {
  const capture = getBooleanFromEnv('CBT_CAPTURE_HTTP_BODY') ?? false;
  const { map, unsubscribe } = composeInstrumentationConfig(
    options.instrumentations,
    capture,
  );
  const instrumentations = getNodeAutoInstrumentations(map);

  if (consoleExporterSelected()) {
    warn(
      'Console capture is off: a console exporter is selected and would ' +
        'feed its own output back into the logs.',
    );
  } else if (consoleInstrumentationEnabled()) {
    instrumentations.push(new ConsoleInstrumentation());
  }

  instrumentations.push(...(options.additionalInstrumentations ?? []));
  return { instrumentations, config: map, unsubscribe };
}
