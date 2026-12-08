/**
 * Couchbase seeding uses the same row objects as the VALUES-tuple generators.
 * Callers should use the exported builders rather than parsing tuple strings.
 */
import type { E2eSeedRow } from './seed-data';
import {
  buildE2eCustomServiceLogRows,
  buildE2eMainLogRows,
  buildE2eTraceRows,
} from './seed-data';

export type { E2eSeedRow };

export function parseValuesTuples(
  table: 'e2e_otel_logs' | 'e2e_otel_traces' | 'e2e_custom_service_name',
  count: number,
  startMs: number,
  endMs: number,
): E2eSeedRow[] {
  switch (table) {
    case 'e2e_otel_logs':
      return buildE2eMainLogRows(count, startMs, endMs);
    case 'e2e_otel_traces':
      return buildE2eTraceRows(count, startMs, endMs);
    case 'e2e_custom_service_name':
      return buildE2eCustomServiceLogRows(count, startMs, endMs);
    default:
      throw new Error(`Unsupported E2E table: ${table}`);
  }
}
