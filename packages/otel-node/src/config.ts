import type { InstrumentationConfigMap } from '@opentelemetry/auto-instrumentations-node';
import type { Instrumentation } from '@opentelemetry/instrumentation';

import { warn, warnOnce } from './diagnostics';

export type OtelNodeOptions = {
  serviceName?: string;
  endpoint?: string;
  environment?: string;
  apiKey?: string;
  httpBodyCapture?: boolean;
  instrumentations?: InstrumentationConfigMap;
  additionalInstrumentations?: Instrumentation[];
};

const blank = (value: string | undefined): boolean =>
  value === undefined || value.trim() === '';

/** Sets a variable only when the operator left it unset or blank. */
function setIfUnset(name: string, value: string): boolean {
  if (!blank(process.env[name])) return false;
  process.env[name] = value;
  return true;
}

function resourceAttributesName(): boolean {
  return (process.env.OTEL_RESOURCE_ATTRIBUTES ?? '')
    .split(',')
    .some(pair => pair.split('=')[0]?.trim() === 'service.name');
}

export function hasOtlpEndpoint(): boolean {
  return [
    'OTEL_EXPORTER_OTLP_ENDPOINT',
    'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT',
    'OTEL_EXPORTER_OTLP_METRICS_ENDPOINT',
    'OTEL_EXPORTER_OTLP_LOGS_ENDPOINT',
  ].some(name => !blank(process.env[name]));
}

/**
 * Turns options into the standard environment variables the SDK reads. The
 * operator's own settings always win.
 */
export function applyOptions(options: OtelNodeOptions): void {
  const { serviceName, endpoint, httpBodyCapture } = options;
  if (!blank(serviceName) && !resourceAttributesName()) {
    setIfUnset('OTEL_SERVICE_NAME', serviceName!.trim());
  }
  if (!blank(endpoint)) {
    setIfUnset('OTEL_EXPORTER_OTLP_ENDPOINT', endpoint!.trim());
  }
  if (httpBodyCapture !== undefined) {
    setIfUnset('CBT_CAPTURE_HTTP_BODY', String(httpBodyCapture));
  }

  const key = options.apiKey?.trim();
  if (key) {
    const value = `authorization=${encodeURIComponent(key)}`;
    if (!setIfUnset('OTEL_EXPORTER_OTLP_HEADERS', value)) {
      warn(
        'apiKey ignored: OTEL_EXPORTER_OTLP_HEADERS is already set. Put the ' +
          'authorization header there instead.',
      );
    }
    if (!hasOtlpEndpoint()) {
      warnOnce(
        'key-without-endpoint',
        'apiKey is set but no OTLP endpoint is configured, so nothing will ' +
          'be exported.',
      );
    }
  }
}
