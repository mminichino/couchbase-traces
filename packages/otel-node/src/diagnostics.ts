import { diag, DiagConsoleLogger } from '@opentelemetry/api';

const PREFIX = 'otel-node:';
const warned = new Set<string>();

/**
 * Reports through the OpenTelemetry diag channel. With no logger registered
 * (the SDK has not started, or OTEL_LOG_LEVEL is unset) warnings and errors
 * would vanish, so they go to the console instead.
 */
function emit(level: 'warn' | 'error', message: string, args: unknown[]) {
  const registered = (
    globalThis as Record<symbol, { diag?: unknown } | undefined>
  )[Symbol.for('opentelemetry.js.api.1')]?.diag;
  if (registered === undefined) {
    const fallback = new DiagConsoleLogger();
    fallback[level](`${PREFIX} ${message}`, ...args);
    return;
  }
  diag[level](`${PREFIX} ${message}`, ...args);
}

export function warn(message: string, ...args: unknown[]): void {
  emit('warn', message, args);
}

/** Warns once per key for the life of the process. */
export function warnOnce(key: string, message: string, ...args: unknown[]) {
  if (warned.has(key)) return;
  warned.add(key);
  warn(message, ...args);
}

export function error(message: string, ...args: unknown[]): void {
  emit('error', message, args);
}

export function debug(message: string, ...args: unknown[]): void {
  diag.debug(`${PREFIX} ${message}`, ...args);
}
