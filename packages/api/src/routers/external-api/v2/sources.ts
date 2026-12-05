import { validateSourceForConnectionKind } from '@couchbase-traces/common-utils/dist/couchbase/source';
import {
  mapGranularityToInternalFormat,
  toExternalSource,
} from '@couchbase-traces/common-utils/dist/externalSource';
import {
  SourceKind,
  SourceSchemaNoId,
} from '@couchbase-traces/common-utils/dist/types';
import express from 'express';
import { z } from 'zod';

import {
  getConnectionById,
  validateConnectionId,
} from '@/controllers/connection';
import {
  createSource,
  deleteSource,
  getSource,
  getSources,
  updateSource,
} from '@/controllers/sources';
import { SourceDocument } from '@/metadata/schemas/source';
import { getQueryAuthContext } from '@/rbac/queryAuthContext';
import { resolveRequestEffectivePrivileges } from '@/rbac/resolve';
import { canSeeSource, denyQueryAccess } from '@/rbac/sourceAccess';
import {
  requireExternalTeamJson,
  validateIdParam,
} from '@/routers/external-api/v2/utils/routes';
import { processRequestWithEnhancedErrors as validateRequest } from '@/utils/enhancedErrors';
import logger from '@/utils/logger';
import { idSchema } from '@/utils/zod';

// Maps external short-form granularities (e.g. "5m") in the request body to
// the internal SQL interval format (e.g. "5 minute") expected by SourceSchema.
// Runs before body validation so external clients can use the same format the
// API returns.
function mapRequestGranularitiesToInternalFormat(
  req: express.Request,
  _res: express.Response,
  next: express.NextFunction,
) {
  const body = req.body;
  if (body != null && typeof body === 'object') {
    if (
      body.metadataMaterializedViews != null &&
      typeof body.metadataMaterializedViews.granularity === 'string'
    ) {
      body.metadataMaterializedViews.granularity =
        mapGranularityToInternalFormat(
          body.metadataMaterializedViews.granularity,
        );
    }
  }
  next();
}

// Runs after body validation so req.body is the parsed shape.
async function requireValidConnectionId(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction,
) {
  try {
    const result = await validateConnectionId(
      req.body?.connection,
      req.user?.team,
    );
    if (!result.ok) {
      return res.status(result.status).json({ message: result.message });
    }
    next();
  } catch (e) {
    next(e);
  }
}

// Applies the per-connection-kind source rules (Couchbase fields).
async function requireValidSourceForConnection(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction,
) {
  try {
    const teamId = req.user?.team;
    const connection =
      teamId != null
        ? await getConnectionById(teamId.toString(), req.body.connection)
        : null;
    const message = validateSourceForConnectionKind(
      req.body,
      connection?.kind ?? 'couchbase',
    );
    if (message) return res.status(400).json({ message });
    next();
  } catch (e) {
    next(e);
  }
}

// PromQL is a preview feature: without it enabled, a PromQL source cannot be
// queried. Runs after body validation so req.body is the parsed shape.
function rejectPromqlSourceWhenDisabled(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction,
) {
  if (req.body?.kind === SourceKind.Promql) {
    return res
      .status(400)
      .json({ message: 'PromQL sources are no longer supported.' });
  }
  next();
}

function formatExternalSource(source: SourceDocument) {
  // Round-trip through JSON so dates become ISO strings, as on the wire.
  const json = JSON.stringify(source);

  const parseResult = toExternalSource(JSON.parse(json));
  if (parseResult.success) return parseResult.data;

  // If parsing fails, log the error and return undefined
  logger.error(
    { source, error: parseResult.error },
    'Failed to parse source using SourceSchema:',
  );

  return undefined;
}

/**
 * @openapi
 * components:
 *   schemas:
 *     QuerySetting:
 *       type: object
 *       required:
 *         - setting
 *         - value
 *       properties:
 *         setting:
 *           type: string
 *           description: SQL++ query option name. Couchbase sources accept scan_consistency, timeout_ms, max_parallelism, scan_cap, pipeline_batch, and pipeline_cap.
 *           example: max_parallelism
 *         value:
 *           type: string
 *           description: Setting value
 *           example: "4"
 *     SourceFrom:
 *       type: object
 *       required:
 *         - databaseName
 *         - tableName
 *       properties:
 *         databaseName:
 *           type: string
 *           description: Couchbase bucket name.
 *           example: otel
 *         scopeName:
 *           type: string
 *           description: Couchbase scope name. Required for sources on a Couchbase connection; must be absent otherwise. `databaseName` is the bucket and `tableName` the collection.
 *           example: _default
 *         tableName:
 *           type: string
 *           description: Couchbase collection name.
 *           example: otel_logs
 *     MetricSourceFrom:
 *       type: object
 *       required:
 *         - databaseName
 *       properties:
 *         databaseName:
 *           type: string
 *           description: Couchbase bucket name.
 *           example: otel
 *         scopeName:
 *           type: string
 *           description: Couchbase scope name. Required for sources on a Couchbase connection; must be absent otherwise. `databaseName` is the bucket and `tableName` the collection.
 *           example: _default
 *         tableName:
 *           type: string
 *           description: source table name
 *           nullable: true
 *           example: otel_metrics_gauge
 *     MetricTables:
 *       type: object
 *       description: Mapping of metric data types to table names. At least one must be specified.
 *       properties:
 *         gauge:
 *           type: string
 *           description: Table containing gauge metrics data
 *           example: otel_metrics_gauge
 *         histogram:
 *           type: string
 *           description: Table containing histogram metrics data
 *           example: otel_metrics_histogram
 *         sum:
 *           type: string
 *           description: Table containing sum metrics data
 *           example: otel_metrics_sum
 *         summary:
 *           type: string
 *           description: Table containing summary metrics data. Note - not yet fully supported by Couchbase Traces
 *           example: otel_metrics_summary
 *         exponential histogram:
 *           type: string
 *           description: Table containing exponential histogram metrics data. Note - not yet fully supported by Couchbase Traces
 *           example: otel_metrics_exponential_histogram
 *     HighlightedAttributeExpression:
 *       type: object
 *       required:
 *         - sqlExpression
 *       properties:
 *         sqlExpression:
 *           type: string
 *           description: SQL expression for the attribute
 *           example: SpanAttributes['http.status_code']
 *         luceneExpression:
 *           type: string
 *           description: An optional, Lucene version of the sqlExpression expression. If provided, it is used when searching for this attribute value.
 *           nullable: true
 *           example: http.status_code
 *         alias:
 *           type: string
 *           description: Optional alias for the attribute
 *           nullable: true
 *           example: HTTP Status Code
 *     LogSource:
 *       type: object
 *       required:
 *         - name
 *         - kind
 *         - connection
 *         - from
 *         - defaultTableSelectExpression
 *         - timestampValueExpression
 *       properties:
 *         id:
 *           type: string
 *           readOnly: true
 *           description: Unique source ID. Server-generated; ignored if sent in create/update requests.
 *           example: 507f1f77bcf86cd799439011
 *         name:
 *           type: string
 *           description: Display name for the source.
 *           example: Logs
 *         section:
 *           type: string
 *           maxLength: 256
 *           description: Optional grouping label used to organize sources in the source selector. Sources that share a section value are displayed together.
 *           example: Billing
 *         disabled:
 *           type: boolean
 *           description: When true, the source is hidden from source selectors in the UI. Defaults to false.
 *           nullable: true
 *           example: false
 *         kind:
 *           type: string
 *           enum: [log]
 *           description: Source kind discriminator. Must be "log" for log sources.
 *           example: log
 *         connection:
 *           type: string
 *           description: ID of the Couchbase connection used by this source.
 *           example: 507f1f77bcf86cd799439012
 *         from:
 *           $ref: '#/components/schemas/SourceFrom'
 *           description: Database and table location of the source data.
 *         querySettings:
 *           type: array
 *           description: Optional SQL query settings applied when querying this source.
 *           items:
 *             $ref: '#/components/schemas/QuerySetting'
 *           nullable: true
 *         timestampFormat:
 *           type: string
 *           enum: [iso8601, epoch_millis]
 *           description: Couchbase only, and required there. How the timestamp field is stored.
 *           example: iso8601
 *         searchIndexName:
 *           type: string
 *           maxLength: 255
 *           description: Couchbase only. Optional Search index used for full-text queries.
 *           example: logs_fts
 *         defaultTableSelectExpression:
 *           type: string
 *           description: Default columns selected in search results (this can be customized per search later)
 *           example: Timestamp, ServiceName, SeverityText, Body
 *         timestampValueExpression:
 *           type: string
 *           description: DateTime column or expression that is part of your table's primary key.
 *           example: Timestamp
 *         serviceNameExpression:
 *           type: string
 *           description: Expression to extract the service name from log rows.
 *           nullable: true
 *           example: ServiceName
 *         serviceVersionExpression:
 *           type: string
 *           description: Expression identifying the running release of a service. Defaults to the OpenTelemetry service.version resource attribute when unset. Where services carry the release on different attributes, fall back across them with coalesce(nullIf(a, ''), nullIf(b, '')).
 *           nullable: true
 *           example: ResourceAttributes['service.version']
 *         severityTextExpression:
 *           type: string
 *           description: Expression to extract the severity/log level text.
 *           nullable: true
 *           example: SeverityText
 *         severityNumberExpression:
 *           type: string
 *           description: Expression for the numeric OpenTelemetry SeverityNumber (1-24).
 *           nullable: true
 *           example: SeverityNumber
 *         bodyExpression:
 *           type: string
 *           description: Expression to extract the log message body.
 *           nullable: true
 *           example: Body
 *         eventNameExpression:
 *           type: string
 *           description: Expression for the OpenTelemetry log EventName.
 *           nullable: true
 *           example: EventName
 *         eventAttributesExpression:
 *           type: string
 *           description: Expression to extract event-level attributes.
 *           nullable: true
 *           example: LogAttributes
 *         resourceAttributesExpression:
 *           type: string
 *           description: Expression to extract resource-level attributes.
 *           nullable: true
 *           example: ResourceAttributes
 *         displayedTimestampValueExpression:
 *           type: string
 *           description: This DateTime column is used to display and order search results.
 *           nullable: true
 *           example: TimestampTime
 *         orderByExpression:
 *           type: string
 *           description: Custom ORDER BY expression that overrides the default ordering. Leave empty to use the auto-detected default.
 *           example: Timestamp DESC
 *         metricSourceId:
 *           type: string
 *           description: Couchbase Traces Source for metrics associated with logs. Optional
 *           nullable: true
 *           example: 507f1f77bcf86cd799439013
 *         traceSourceId:
 *           type: string
 *           description: Couchbase Traces Source for traces associated with logs. Optional
 *           nullable: true
 *           example: 507f1f77bcf86cd799439014
 *         traceIdExpression:
 *           type: string
 *           description: Expression to extract the trace ID for correlating logs with traces.
 *           nullable: true
 *           example: TraceId
 *         spanIdExpression:
 *           type: string
 *           description: Expression to extract the span ID for correlating logs with traces.
 *           nullable: true
 *           example: SpanId
 *         implicitColumnExpression:
 *           type: string
 *           description: Column used for full text search if no property is specified in a Lucene-based search. Typically the message body of a log.
 *           nullable: true
 *           example: Body
 *         knownColumnsListExpression:
 *           type: string
 *           description: For Distributed table sources whose target tables have non-matching column sets. A list of columns supported across all target tables, used instead of SELECT * when fetching full row data. Leave blank to select all columns.
 *           nullable: true
 *           example: Timestamp, Body, ServiceName
 *         useTextIndexForImplicitColumn:
 *           type: string
 *           enum: [auto, enabled, disabled]
 *           description: Kept from earlier releases; Couchbase sources ignore it. Lucene terms on the implicit column use the source's Search index when it has one (SEARCH()), and a LIKE match otherwise.
 *           nullable: true
 *           example: auto
 *         highlightedTraceAttributeExpressions:
 *           type: array
 *           description: Expressions defining trace-level attributes which are displayed in the trace view for the selected trace.
 *           items:
 *             $ref: '#/components/schemas/HighlightedAttributeExpression'
 *           nullable: true
 *         highlightedRowAttributeExpressions:
 *           type: array
 *           description: Expressions defining row-level attributes which are displayed in the row side panel for the selected row.
 *           items:
 *             $ref: '#/components/schemas/HighlightedAttributeExpression'
 *           nullable: true
 *         metadataMaterializedViews:
 *           type: object
 *           description: Configure materialized views for fast field discovery and value autocomplete.
 *           nullable: true
 *           properties:
 *             keyRollupTable:
 *               type: string
 *               description: source table name for the key rollup (field discovery).
 *               example: otel_logs_key_rollup_15m
 *             kvRollupTable:
 *               type: string
 *               description: source table name for the key-value rollup (value autocomplete).
 *               example: otel_logs_kv_rollup_15m
 *             granularity:
 *               type: string
 *               description: The time granularity of the rollup tables.
 *               example: 15m
 *     TraceSource:
 *       type: object
 *       required:
 *         - name
 *         - kind
 *         - connection
 *         - from
 *         - defaultTableSelectExpression
 *         - timestampValueExpression
 *         - durationExpression
 *         - durationPrecision
 *         - traceIdExpression
 *         - spanIdExpression
 *         - parentSpanIdExpression
 *         - spanNameExpression
 *         - spanKindExpression
 *       properties:
 *         id:
 *           type: string
 *           readOnly: true
 *           description: Unique source ID. Server-generated; ignored if sent in create/update requests.
 *           example: 507f1f77bcf86cd799439021
 *         name:
 *           type: string
 *           description: Display name for the source.
 *           example: Traces
 *         section:
 *           type: string
 *           maxLength: 256
 *           description: Optional grouping label used to organize sources in the source selector. Sources that share a section value are displayed together.
 *           example: Billing
 *         disabled:
 *           type: boolean
 *           description: When true, the source is hidden from source selectors in the UI. Defaults to false.
 *           nullable: true
 *           example: false
 *         kind:
 *           type: string
 *           enum: [trace]
 *           description: Source kind discriminator. Must be "trace" for trace sources.
 *           example: trace
 *         connection:
 *           type: string
 *           description: ID of the Couchbase connection used by this source.
 *           example: 507f1f77bcf86cd799439012
 *         from:
 *           $ref: '#/components/schemas/SourceFrom'
 *           description: Database and table location of the source data.
 *         querySettings:
 *           type: array
 *           description: Optional SQL query settings applied when querying this source.
 *           items:
 *             $ref: '#/components/schemas/QuerySetting'
 *           nullable: true
 *         timestampFormat:
 *           type: string
 *           enum: [iso8601, epoch_millis]
 *           description: Couchbase only, and required there. How the timestamp field is stored.
 *           example: iso8601
 *         searchIndexName:
 *           type: string
 *           maxLength: 255
 *           description: Couchbase only. Optional Search index used for full-text queries.
 *           example: logs_fts
 *         defaultTableSelectExpression:
 *           type: string
 *           description: Default columns selected in search results (this can be customized per search later)
 *           example: Timestamp, SpanName, ServiceName, Duration
 *         timestampValueExpression:
 *           type: string
 *           description: DateTime column or expression defines the start of the span
 *           example: Timestamp
 *         durationExpression:
 *           type: string
 *           description: Expression to extract span duration.
 *           example: Duration
 *         durationPrecision:
 *           type: integer
 *           minimum: 0
 *           maximum: 9
 *           default: 3
 *           description: Number of decimal digits in the duration value (e.g., 3 for milliseconds, 6 for microseconds, 9 for nanoseconds).
 *         traceIdExpression:
 *           type: string
 *           description: Expression to extract the trace ID.
 *           example: TraceId
 *         spanIdExpression:
 *           type: string
 *           description: Expression to extract the span ID.
 *           example: SpanId
 *         parentSpanIdExpression:
 *           type: string
 *           description: Expression to extract the parent span ID.
 *           example: ParentSpanId
 *         spanNameExpression:
 *           type: string
 *           description: Expression to extract the span name.
 *           example: SpanName
 *         spanKindExpression:
 *           type: string
 *           description: Expression to extract the span kind (e.g., client, server, internal).
 *           example: SpanKind
 *         logSourceId:
 *           type: string
 *           description: Couchbase Traces Source for logs associated with traces. Optional
 *           nullable: true
 *           example: 507f1f77bcf86cd799439011
 *         sessionSourceId:
 *           type: string
 *           description: Couchbase Traces Source for sessions associated with traces. Optional
 *           nullable: true
 *           example: 507f1f77bcf86cd799439031
 *         metricSourceId:
 *           type: string
 *           description: Couchbase Traces Source for metrics associated with traces. Optional
 *           nullable: true
 *           example: 507f1f77bcf86cd799439041
 *         statusCodeExpression:
 *           type: string
 *           description: Expression to extract the span status code.
 *           nullable: true
 *           example: StatusCode
 *         statusMessageExpression:
 *           type: string
 *           description: Expression to extract the span status message.
 *           nullable: true
 *           example: StatusMessage
 *         serviceNameExpression:
 *           type: string
 *           description: Expression to extract the service name from trace rows.
 *           nullable: true
 *           example: ServiceName
 *         serviceVersionExpression:
 *           type: string
 *           description: Expression identifying the running release of a service. Defaults to the OpenTelemetry service.version resource attribute when unset. Where services carry the release on different attributes, fall back across them with coalesce(nullIf(a, ''), nullIf(b, '')).
 *           nullable: true
 *           example: ResourceAttributes['service.version']
 *         sampleRateExpression:
 *           type: string
 *           description: Column or expression for upstream sampling weight (1/N). When set, aggregations (count, avg, sum, quantile) are corrected for sampling. Percentiles use quantileTDigestWeighted, which is an approximation. Leave empty if spans are not sampled.
 *           example: SampleRate
 *         resourceAttributesExpression:
 *           type: string
 *           description: Expression to extract resource-level attributes.
 *           nullable: true
 *           example: ResourceAttributes
 *         eventAttributesExpression:
 *           type: string
 *           description: Expression to extract event-level attributes.
 *           nullable: true
 *           example: SpanAttributes
 *         spanEventsValueExpression:
 *           type: string
 *           description: Expression to extract span events. Used to capture events associated with spans. Expected to be Nested ( Timestamp DateTime64(9), Name LowCardinality(String), Attributes Map(LowCardinality(String), String)
 *           nullable: true
 *           example: Events
 *         spanLinksValueExpression:
 *           type: string
 *           description: Expression to extract span links. Used to capture links from a span to spans in other traces. Expected to be Nested ( TraceId String, SpanId String, TraceState String, Attributes Map(LowCardinality(String), String) )
 *           example: Links
 *         implicitColumnExpression:
 *           type: string
 *           description: Column used for full text search if no property is specified in a Lucene-based search. Typically the message body of a log.
 *           nullable: true
 *           example: SpanName
 *         knownColumnsListExpression:
 *           type: string
 *           description: For Distributed table sources whose target tables have non-matching column sets. A list of columns supported across all target tables, used instead of SELECT * when fetching full row data. Leave blank to select all columns.
 *           nullable: true
 *           example: Timestamp, Body, ServiceName
 *         useTextIndexForImplicitColumn:
 *           type: string
 *           enum: [auto, enabled, disabled]
 *           description: Kept from earlier releases; Couchbase sources ignore it. Lucene terms on the implicit column use the source's Search index when it has one (SEARCH()), and a LIKE match otherwise.
 *           nullable: true
 *           example: auto
 *         highlightedTraceAttributeExpressions:
 *           type: array
 *           description: Expressions defining trace-level attributes which are displayed in the trace view for the selected trace.
 *           items:
 *             $ref: '#/components/schemas/HighlightedAttributeExpression'
 *           nullable: true
 *         highlightedRowAttributeExpressions:
 *           type: array
 *           description: Expressions defining row-level attributes which are displayed in the row side panel for the selected row
 *           items:
 *             $ref: '#/components/schemas/HighlightedAttributeExpression'
 *           nullable: true
 *         displayedTimestampValueExpression:
 *           type: string
 *           description: This DateTime column is used to display and order search results.
 *           example: Timestamp
 *         orderByExpression:
 *           type: string
 *           description: Custom ORDER BY expression that overrides the default ordering. Leave empty to use the auto-detected default.
 *           example: Timestamp DESC
 *         metadataMaterializedViews:
 *           type: object
 *           description: Configure materialized views for fast field discovery and value autocomplete.
 *           nullable: true
 *           properties:
 *             keyRollupTable:
 *               type: string
 *               description: source table name for the key rollup (field discovery).
 *               example: otel_traces_key_rollup_15m
 *             kvRollupTable:
 *               type: string
 *               description: source table name for the key-value rollup (value autocomplete).
 *               example: otel_traces_kv_rollup_15m
 *             granularity:
 *               type: string
 *               description: The time granularity of the rollup tables.
 *               example: 15m
 *     MetricSource:
 *       type: object
 *       required:
 *         - name
 *         - kind
 *         - connection
 *         - from
 *         - metricTables
 *         - timestampValueExpression
 *         - resourceAttributesExpression
 *       properties:
 *         id:
 *           type: string
 *           readOnly: true
 *           description: Unique source ID. Server-generated; ignored if sent in create/update requests.
 *           example: 507f1f77bcf86cd799439041
 *         name:
 *           type: string
 *           description: Display name for the source.
 *           example: Metrics
 *         section:
 *           type: string
 *           maxLength: 256
 *           description: Optional grouping label used to organize sources in the source selector. Sources that share a section value are displayed together.
 *           example: Billing
 *         disabled:
 *           type: boolean
 *           description: When true, the source is hidden from source selectors in the UI. Defaults to false.
 *           nullable: true
 *           example: false
 *         kind:
 *           type: string
 *           enum: [metric]
 *           description: Source kind discriminator. Must be "metric" for metric sources.
 *           example: metric
 *         connection:
 *           type: string
 *           description: ID of the Couchbase connection used by this source.
 *           example: 507f1f77bcf86cd799439012
 *         from:
 *           $ref: '#/components/schemas/MetricSourceFrom'
 *           description: Database and optional table location of the metric source data.
 *         querySettings:
 *           type: array
 *           description: Optional SQL query settings applied when querying this source.
 *           items:
 *             $ref: '#/components/schemas/QuerySetting'
 *           nullable: true
 *         timestampFormat:
 *           type: string
 *           enum: [iso8601, epoch_millis]
 *           description: Couchbase only, and required there. How the timestamp field is stored.
 *           example: iso8601
 *         searchIndexName:
 *           type: string
 *           maxLength: 255
 *           description: Couchbase only. Optional Search index used for full-text queries.
 *           example: logs_fts
 *         metricTables:
 *           $ref: '#/components/schemas/MetricTables'
 *           description: Mapping of metric data types to their respective table names.
 *         timestampValueExpression:
 *           type: string
 *           description: DateTime column or expression that is part of your table's primary key.
 *           example: TimeUnix
 *         resourceAttributesExpression:
 *           type: string
 *           description: Column containing resource attributes for metrics
 *           example: ResourceAttributes
 *         logSourceId:
 *           type: string
 *           description: Couchbase Traces Source for logs associated with metrics. Optional
 *           nullable: true
 *           example: 507f1f77bcf86cd799439011
 *         minAutoGranularity:
 *           type: string
 *           description: Floor for the auto-inferred chart granularity. Set it to the scrape/report interval of the metrics so a short time range does not produce buckets smaller than that interval (sparse, steppy series). Only constrains "Auto" granularity; an explicit granularity picked on a tile is never overridden. Omit for no minimum. Uses the SQL interval format (a positive integer followed by second, minute, hour, or day), not the short form of the materialized view granularity fields.
 *           pattern: '^\d+ (second|minute|hour|day)$'
 *           example: 1 minute
 *     SessionSource:
 *       type: object
 *       required:
 *         - name
 *         - kind
 *         - connection
 *         - from
 *         - traceSourceId
 *       properties:
 *         id:
 *           type: string
 *           readOnly: true
 *           description: Unique source ID. Server-generated; ignored if sent in create/update requests.
 *           example: 507f1f77bcf86cd799439031
 *         name:
 *           type: string
 *           description: Display name for the source.
 *           example: Sessions
 *         section:
 *           type: string
 *           maxLength: 256
 *           description: Optional grouping label used to organize sources in the source selector. Sources that share a section value are displayed together.
 *           example: Billing
 *         disabled:
 *           type: boolean
 *           description: When true, the source is hidden from source selectors in the UI. Defaults to false.
 *           nullable: true
 *           example: false
 *         kind:
 *           type: string
 *           enum: [session]
 *           description: Source kind discriminator. Must be "session" for session sources.
 *           example: session
 *         connection:
 *           type: string
 *           description: ID of the Couchbase connection used by this source.
 *           example: 507f1f77bcf86cd799439012
 *         from:
 *           $ref: '#/components/schemas/SourceFrom'
 *           description: Database and table location of the source data.
 *         querySettings:
 *           type: array
 *           description: Optional SQL query settings applied when querying this source.
 *           items:
 *             $ref: '#/components/schemas/QuerySetting'
 *           nullable: true
 *         timestampFormat:
 *           type: string
 *           enum: [iso8601, epoch_millis]
 *           description: Couchbase only, and required there. How the timestamp field is stored.
 *           example: iso8601
 *         searchIndexName:
 *           type: string
 *           maxLength: 255
 *           description: Couchbase only. Optional Search index used for full-text queries.
 *           example: logs_fts
 *         timestampValueExpression:
 *           type: string
 *           description: DateTime column or expression that is part of your table's primary key.
 *           nullable: true
 *           example: TimestampTime
 *         traceSourceId:
 *           type: string
 *           description: Couchbase Traces Source for traces associated with sessions.
 *           example: 507f1f77bcf86cd799439021
 *         resourceAttributesExpression:
 *           type: string
 *           description: Expression to extract resource-level attributes.
 *           example: ResourceAttributes
 *     PromqlSource:
 *       type: object
 *       description: A source queried with PromQL. Creating or updating a PromQL source is rejected. PromQL sources are no longer supported.
 *       required:
 *         - name
 *         - kind
 *         - connection
 *         - from
 *         - timestampValueExpression
 *       properties:
 *         id:
 *           type: string
 *           readOnly: true
 *           description: Unique source ID. Server-generated; ignored if sent in create/update requests.
 *           example: 507f1f77bcf86cd799439051
 *         name:
 *           type: string
 *           description: Display name for the source.
 *           example: Prometheus Metrics
 *         section:
 *           type: string
 *           maxLength: 256
 *           description: Optional grouping label used to organize sources in the source selector. Sources that share a section value are displayed together.
 *           example: Billing
 *         disabled:
 *           type: boolean
 *           description: When true, the source is hidden from source selectors in the UI. Defaults to false.
 *           nullable: true
 *           example: false
 *         kind:
 *           type: string
 *           enum: [promql]
 *           description: Source kind discriminator. Must be "promql" for PromQL sources.
 *           example: promql
 *         connection:
 *           type: string
 *           description: ID of the connection used by this source. PromQL sources are no longer supported, so writes that use this kind are rejected with 400.
 *           example: 507f1f77bcf86cd799439012
 *         from:
 *           $ref: '#/components/schemas/SourceFrom'
 *           description: Placeholder location, still required by the schema (empty strings are not accepted; use values such as "default"). PromQL sources are no longer supported.
 *         querySettings:
 *           type: array
 *           description: Optional SQL query settings applied when querying this source.
 *           items:
 *             $ref: '#/components/schemas/QuerySetting'
 *           nullable: true
 *         timestampFormat:
 *           type: string
 *           enum: [iso8601, epoch_millis]
 *           description: Couchbase only, and required there. How the timestamp field is stored.
 *           example: iso8601
 *         searchIndexName:
 *           type: string
 *           maxLength: 255
 *           description: Couchbase only. Optional Search index used for full-text queries.
 *           example: logs_fts
 *         timestampValueExpression:
 *           type: string
 *           description: Required by the API for all source kinds; not used by PromQL queries.
 *           example: timestamp
 *         minAutoGranularity:
 *           type: string
 *           description: Floor for the auto-inferred chart granularity, and the scrape interval that `$__rate_interval` is computed from. Set it to the Prometheus scrape interval so a short time range does not produce buckets smaller than that interval. Only constrains "Auto" granularity; an explicit granularity picked on a tile is never overridden. Omit for no minimum. Uses the SQL interval format (a positive integer followed by second, minute, hour, or day), not the short form of the materialized view granularity fields.
 *           pattern: '^\d+ (second|minute|hour|day)$'
 *           example: 1 minute
 *     Source:
 *       oneOf:
 *         - $ref: '#/components/schemas/LogSource'
 *         - $ref: '#/components/schemas/TraceSource'
 *         - $ref: '#/components/schemas/MetricSource'
 *         - $ref: '#/components/schemas/SessionSource'
 *         - $ref: '#/components/schemas/PromqlSource'
 *       discriminator:
 *         propertyName: kind
 *         mapping:
 *           log: '#/components/schemas/LogSource'
 *           trace: '#/components/schemas/TraceSource'
 *           metric: '#/components/schemas/MetricSource'
 *           session: '#/components/schemas/SessionSource'
 *           promql: '#/components/schemas/PromqlSource'
 *     SourcesListResponse:
 *       type: object
 *       properties:
 *         data:
 *           type: array
 *           description: List of source objects.
 *           items:
 *             $ref: '#/components/schemas/Source'
 *     SourceResponseEnvelope:
 *       type: object
 *       properties:
 *         data:
 *           $ref: '#/components/schemas/Source'
 *           description: The source object.
 */

const router = express.Router();

/**
 * @openapi
 * /api/v2/sources:
 *   get:
 *     summary: List Sources
 *     description: Retrieves a list of all sources for the authenticated team
 *     operationId: listSources
 *     tags: [Sources]
 *     responses:
 *       '200':
 *         description: Successfully retrieved sources
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/SourcesListResponse'
 *       '401':
 *         description: Unauthorized
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               message: "Unauthorized access. API key is missing or invalid."
 *       '403':
 *         description: Forbidden
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.get('/', async (req, res, next) => {
  try {
    const teamId = req.user?.team;
    if (teamId == null) {
      return res.status(403).json({ message: 'Forbidden' });
    }

    const eff = await resolveRequestEffectivePrivileges(req);
    const sources: SourceDocument[] = await getSources(teamId.toString());
    const visible = eff ? sources.filter(s => canSeeSource(eff, s)) : sources;

    return res.json({
      data: visible.map(formatExternalSource).filter(s => s !== undefined),
    });
  } catch (e) {
    next(e);
  }
});

/**
 * @openapi
 * /api/v2/sources/{id}:
 *   get:
 *     summary: Get Source
 *     description: Retrieves a specific source by ID
 *     operationId: getSource
 *     tags: [Sources]
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *         description: Source ID
 *         example: "507f1f77bcf86cd799439011"
 *     responses:
 *       '200':
 *         description: Successfully retrieved source
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/SourceResponseEnvelope'
 *       '401':
 *         description: Unauthorized
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               message: "Unauthorized access. API key is missing or invalid."
 *       '403':
 *         description: Forbidden
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       '404':
 *         description: Source not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               message: "Source not found"
 */
function sendExternalSourceResponse(
  res: express.Response,
  source: SourceDocument | null | undefined,
) {
  if (source == null) {
    return res.status(404).json({ message: 'Source not found' });
  }
  const data = formatExternalSource(source);
  if (data === undefined) {
    throw new Error(
      `Failed to serialize source ${source._id} for external API`,
    );
  }
  return res.json({ data });
}

router.get('/:id', validateIdParam, async (req, res, next) => {
  try {
    const teamId = requireExternalTeamJson(req, res);
    if (teamId == null) return;

    const eff = await resolveRequestEffectivePrivileges(req);
    const source = await getSource(teamId, req.params.id);
    if (source && eff && !canSeeSource(eff, source)) {
      try {
        await denyQueryAccess({
          reason: `Missing read privilege for source "${source.name}"`,
          authCtx: getQueryAuthContext() ?? { teamId },
          targetType: 'source',
          targetId: String(source._id),
        });
      } catch {
        return res.status(403).json({ message: 'Forbidden' });
      }
    }
    sendExternalSourceResponse(res, source);
  } catch (e) {
    next(e);
  }
});

/**
 * @openapi
 * /api/v2/sources:
 *   post:
 *     summary: Create Source
 *     description: |
 *       Creates a new source.
 *
 *       The request body is a source object without the `id` field. If an
 *       `id` is sent anyway it is silently ignored (stripped before
 *       validation — the request is never rejected because of it).
 *       `metadataMaterializedViews.granularity` accepts the same short format
 *       the API returns (e.g. `5m`, `15s`, `1h`, `1d`).
 *     operationId: createSource
 *     tags: [Sources]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/Source'
 *     responses:
 *       '200':
 *         description: Successfully created source
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/SourceResponseEnvelope'
 *       '400':
 *         description: Bad request
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               message: "Body validation failed: name: Required"
 *       '401':
 *         description: Unauthorized
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               message: "Unauthorized access. API key is missing or invalid."
 *       '403':
 *         description: Forbidden
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.post(
  '/',
  mapRequestGranularitiesToInternalFormat,
  validateRequest({
    body: SourceSchemaNoId,
  }),
  rejectPromqlSourceWhenDisabled,
  requireValidConnectionId,
  requireValidSourceForConnection,
  async (req, res, next) => {
    try {
      const teamId = requireExternalTeamJson(req, res);
      if (teamId == null) return;

      const source = await createSource(teamId, {
        ...req.body,
        team: teamId,
      });

      sendExternalSourceResponse(res, source);
    } catch (e) {
      next(e);
    }
  },
);

/**
 * @openapi
 * /api/v2/sources/{id}:
 *   put:
 *     summary: Update Source
 *     description: |
 *       Updates an existing source. The full source object must be provided;
 *       this is a replace, not a patch.
 *
 *       The request body is a source object without the `id` field. If an
 *       `id` is sent anyway it is silently ignored (stripped before
 *       validation — never a 400); the path parameter alone identifies the
 *       source. `metadataMaterializedViews.granularity` accepts the same
 *       short format the API returns (e.g. `5m`, `15s`, `1h`, `1d`).
 *     operationId: updateSource
 *     tags: [Sources]
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *         description: Source ID
 *         example: "507f1f77bcf86cd799439011"
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/Source'
 *     responses:
 *       '200':
 *         description: Successfully updated source
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/SourceResponseEnvelope'
 *       '400':
 *         description: Bad request
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               message: "Body validation failed: name: Required"
 *       '401':
 *         description: Unauthorized
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               message: "Unauthorized access. API key is missing or invalid."
 *       '403':
 *         description: Forbidden
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       '404':
 *         description: Source not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               message: "Source not found"
 */
router.put(
  '/:id',
  mapRequestGranularitiesToInternalFormat,
  validateRequest({
    params: z.object({
      id: idSchema,
    }),
    body: SourceSchemaNoId,
  }),
  rejectPromqlSourceWhenDisabled,
  requireValidConnectionId,
  requireValidSourceForConnection,
  async (req, res, next) => {
    try {
      const teamId = requireExternalTeamJson(req, res);
      if (teamId == null) return;

      const source = await updateSource(teamId, req.params.id, {
        ...req.body,
        team: teamId,
      });

      sendExternalSourceResponse(res, source);
    } catch (e) {
      next(e);
    }
  },
);

/**
 * @openapi
 * /api/v2/sources/{id}:
 *   delete:
 *     summary: Delete Source
 *     description: Deletes a source
 *     operationId: deleteSource
 *     tags: [Sources]
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *         description: Source ID
 *         example: "507f1f77bcf86cd799439011"
 *     responses:
 *       '200':
 *         description: Successfully deleted source
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/EmptyResponse'
 *             example: {}
 *       '401':
 *         description: Unauthorized
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               message: "Unauthorized access. API key is missing or invalid."
 *       '403':
 *         description: Forbidden
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       '404':
 *         description: Source not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               message: "Source not found"
 */
router.delete('/:id', validateIdParam, async (req, res, next) => {
  try {
    const teamId = requireExternalTeamJson(req, res);
    if (teamId == null) return;

    const deletedSource = await deleteSource(teamId, req.params.id);

    if (deletedSource == null) {
      return res.status(404).json({ message: 'Source not found' });
    }

    res.json({});
  } catch (e) {
    next(e);
  }
});

export default router;
