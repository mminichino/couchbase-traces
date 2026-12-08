import type { ColumnMeta } from '@/couchbase/columnType';

import type { QueryAttribution } from './attribution';

/** JSON query result envelope (legacy store `JSON` format compatibility). */
export type ResponseJSON<T = unknown> = {
  data: T[];
  query_id?: string;
  totals?: T;
  extremes?: Record<string, unknown>;
  meta?: Array<ColumnMeta>;
  statistics?: {
    elapsed: number;
    rows_read: number;
    bytes_read: number;
  };
  rows?: number;
  rows_before_limit_at_least?: number;
};

export type { ColumnMeta } from '@/couchbase/columnType';

export type ScanConsistency = 'not_bounded' | 'request_plus';

export interface QueryInputs<Format extends string = 'JSON'> {
  query: string;
  format?: Format;
  abort_signal?: AbortSignal;
  query_params?: Record<string, unknown>;
  connectionId?: string;
  queryId?: string;
  attribution?: QueryAttribution;
  scanConsistency?: ScanConsistency;
}
