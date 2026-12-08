/**
 * The Couchbase Traces API's and Next.js server's own OpenTelemetry setup.
 * Behavior is specified in docs/telemetry.md.
 */
export type { OtelNodeOptions } from './config';
export { init } from './init';
export { flush, shutdown } from './lifecycle';
