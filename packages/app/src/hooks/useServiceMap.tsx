import { errorStatusPredicateSql } from '@couchbase-traces/common-utils/dist/core/spanPredicates';
import { TTraceSource } from '@couchbase-traces/common-utils/dist/types';
import { useQuery } from '@tanstack/react-query';

import { useDataClient } from '@/query';

export type SpanAggregationRow = {
  serverServiceName: string;
  clientServiceName?: string;
  // True for node-level (rolled-up across all callers) rows, false for
  // edge-level (a specific client→server call) rows. Derived from GROUPING()
  // over the client service in the GROUPING SETS query.
  isNodeLevel: boolean;
  requestCount: number;
  errorCount: number;
  // Latency percentiles in raw duration units. Undefined when the source has
  // no duration expression. Convert with rawDurationToMs for display.
  p50?: number;
  p95?: number;
  p99?: number;
};

export function serviceMapErrorCountSql(): string {
  return `countIf(${errorStatusPredicateSql('ServerSpans.statusCode')})`;
}

export type IncomingRequestStats = {
  totalRequests: number;
  errorCount: number;
  errorPercentage: number;
  // Latency percentiles in raw duration units. Convert with
  // rawDurationToMs(value, source.durationPrecision) for display.
  p50: number;
  p95: number;
  p99: number;
  // Whether latency percentiles are available (source has a duration column).
  hasLatency: boolean;
};

export type ServiceAggregation = {
  serviceName: string;
  incomingRequests: IncomingRequestStats;
  incomingRequestsByClient: Map<string, IncomingRequestStats>;
  // Total requests this service makes to others (sum of edges where it is the
  // client). Combined with incoming traffic to size the node by total
  // throughput.
  outgoingRequests: number;
};

function emptyStats(): IncomingRequestStats {
  return {
    totalRequests: 0,
    errorCount: 0,
    errorPercentage: 0,
    p50: 0,
    p95: 0,
    p99: 0,
    hasLatency: false,
  };
}

function statsFromRow(row: SpanAggregationRow): IncomingRequestStats {
  return {
    totalRequests: row.requestCount,
    errorCount: row.errorCount,
    errorPercentage:
      row.requestCount > 0 ? (row.errorCount / row.requestCount) * 100 : 0,
    p50: row.p50 ?? 0,
    p95: row.p95 ?? 0,
    p99: row.p99 ?? 0,
    hasLatency: row.p50 != null,
  };
}

export function aggregateServiceMapData(data: SpanAggregationRow[]) {
  const services = new Map<string, ServiceAggregation>();

  const ensureService = (name: string): ServiceAggregation => {
    let service = services.get(name);
    if (!service) {
      service = {
        serviceName: name,
        incomingRequests: emptyStats(),
        incomingRequestsByClient: new Map(),
        outgoingRequests: 0,
      };
      services.set(name, service);
    }
    return service;
  };

  for (const row of data) {
    const service = ensureService(row.serverServiceName);

    if (row.isNodeLevel) {
      // Rolled-up totals across all callers for this service.
      service.incomingRequests = statsFromRow(row);
    } else if (row.clientServiceName) {
      // Per-caller (edge) stats. Ensure the caller exists as a node too.
      ensureService(row.clientServiceName);
      service.incomingRequestsByClient.set(
        row.clientServiceName,
        statsFromRow(row),
      );
    }
    // Edge-level rows with no client service come from uninstrumented callers;
    // they're already included in the node-level totals, so no edge is drawn.
  }

  // Roll each edge's volume up to its caller's outgoing total.
  for (const service of services.values()) {
    for (const [clientName, stats] of service.incomingRequestsByClient) {
      const client = services.get(clientName);
      if (client) {
        client.outgoingRequests += stats.totalRequests;
      }
    }
  }

  return services;
}

/** One query result row as a SpanAggregationRow, for either store. */
export function spanAggregationRowFromJson(
  row: Record<string, unknown>,
): SpanAggregationRow {
  // legacy store quantiles(...) returns [p50, p95, p99]; Couchbase
  // projects named p50/p95/p99 columns.
  const quantiles = Array.isArray(row.quantiles)
    ? (row.quantiles as unknown[])
    : undefined;
  const p50 =
    quantiles != null
      ? Number(quantiles[0])
      : row.p50 != null
        ? Number(row.p50)
        : undefined;
  const p95 =
    quantiles != null
      ? Number(quantiles[1])
      : row.p95 != null
        ? Number(row.p95)
        : undefined;
  const p99 =
    quantiles != null
      ? Number(quantiles[2])
      : row.p99 != null
        ? Number(row.p99)
        : undefined;
  return {
    serverServiceName: row.serverServiceName as string,
    // serviceName is a non-nullable LowCardinality(String), so
    // rolled-up node-level rows and unmatched LEFT JOINs come back as
    // '' rather than null — normalize those to undefined (no edge).
    clientServiceName: (row.clientServiceName as string) || undefined,
    isNodeLevel: Number(row.isNodeLevel) === 1,
    requestCount: Number.parseInt(String(row.requestCount), 10),
    errorCount: Number.parseInt(String(row.errorCount), 10),
    p50: Number.isFinite(p50) ? p50 : undefined,
    p95: Number.isFinite(p95) ? p95 : undefined,
    p99: Number.isFinite(p99) ? p99 : undefined,
  };
}

export default function useServiceMap({
  source,
  dateRange,
  traceId,
  samplingFactor,
  where,
  whereLanguage,
  serviceNames,
}: {
  source: TTraceSource;
  dateRange: [Date, Date];
  traceId?: string;
  samplingFactor: number;
  where?: string;
  whereLanguage?: 'sql' | 'lucene';
  serviceNames?: string[];
}) {
  const client = useDataClient();

  return useQuery({
    queryKey: [
      'serviceMapData',
      traceId,
      source,
      dateRange,
      samplingFactor,
      where,
      whereLanguage,
      serviceNames,
    ],
    queryFn: async ({ signal }) => {
      const data = await client
        .queryServiceMap({
          sourceId: source.id,
          dateRange,
          traceId,
          samplingFactor,
          where,
          whereLanguage,
          serviceNames,
          abort_signal: signal,
        })
        .then(res => res.json<Record<string, unknown>>())
        .then(data => data.data.map(spanAggregationRowFromJson));

      return aggregateServiceMapData(data);
    },
    // Prevent refetching and updating the map layout
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: 1,
  });
}
