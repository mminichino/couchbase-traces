import { renderChartConfig } from '@couchbase-traces/common-utils/dist/core/renderChartConfig';
import { CouchbaseQueryError } from '@couchbase-traces/common-utils/dist/couchbase/errors';
import { assertSafeRawStatement } from '@couchbase-traces/common-utils/dist/couchbase/explainKeyspaces';
import { assembleSessionsListQueryCouchbase } from '@couchbase-traces/common-utils/dist/couchbase/sessionsList';
import { disjointSqlParamsTuple } from '@couchbase-traces/common-utils/dist/couchbase/sqlpp';
import { getMetadata } from '@couchbase-traces/common-utils/dist/dataLayer';
import { hasFeature } from '@couchbase-traces/common-utils/dist/rbac';
import type { BuilderChartConfigWithDateRange } from '@couchbase-traces/common-utils/dist/types';
import express from 'express';
import { performance } from 'perf_hooks';
import { z } from 'zod';

import { DataClient } from '@/query';
import {
  chartConfigNeedsRawExplain,
  denyQueryAccess,
  hasSourcePrivilege,
  rehydrateChartConfigDates,
  runCachedExplain,
  verifyBuilderSources,
  verifyPlanKeyspaces,
  withInternalMetadataBypass,
} from '@/rbac';
import { recordOperationOutcome } from '@/utils/instrumentation';
import { idSchema } from '@/utils/zod';

import {
  browserAttribution,
  loadTeamConnection,
  parseAndAuthorizeStreamBody,
  sendCouchbaseError,
  streamCouchbaseExecution,
} from './couchbaseStream';

function isBuilderPart(v: unknown): v is BuilderChartConfigWithDateRange {
  return Boolean(v && typeof v === 'object' && 'from' in v && 'select' in v);
}

const builderPartSchema = z.custom<BuilderChartConfigWithDateRange>(
  isBuilderPart,
  'Invalid builder chart config',
);

const sessionsListBodySchema = z.object({
  traceSourceId: idSchema,
  sessionSourceId: idSchema,
  hasWhere: z.boolean(),
  spans: builderPartSchema,
  recordings: builderPartSchema.optional(),
  sessionIdsWithRecordings: builderPartSchema.optional(),
  otelSessionIdsWithRecordings: builderPartSchema.optional(),
  sessionIdsWithUserActivity: builderPartSchema.optional(),
  queryId: z.string().max(64).optional(),
  attribution: z.record(z.unknown()).optional(),
});

const router = express.Router();

router.post('/sessions-list', async (req, res, next) => {
  const startedAt = performance.now();
  const record = (outcome: 'success' | 'error') =>
    recordOperationOutcome({
      operation: 'couchbase.sessions_list',
      outcome,
      durationMs: performance.now() - startedAt,
    });
  try {
    const parsedCtx = await parseAndAuthorizeStreamBody(
      req,
      res,
      sessionsListBodySchema,
    );
    if (!parsedCtx) return;
    const { teamId, body, eff, teamSources, authCtx } = parsedCtx;
    const traceSource = teamSources.find(
      s => String(s._id) === String(body.traceSourceId),
    );
    const sessionSource = teamSources.find(
      s => String(s._id) === String(body.sessionSourceId),
    );
    if (
      !traceSource ||
      !sessionSource ||
      !hasSourcePrivilege(eff, traceSource, 'read') ||
      !hasSourcePrivilege(eff, sessionSource, 'read')
    ) {
      return await denyQueryAccess({
        reason: 'Access denied to session or trace source',
        authCtx,
      });
    }

    const conn = await loadTeamConnection(
      res,
      teamId,
      String(traceSource.connection),
    );
    if (conn == null) return;

    const spansCfg = rehydrateChartConfigDates({
      ...body.spans,
      source: body.traceSourceId,
    });
    if (
      chartConfigNeedsRawExplain(spansCfg) &&
      !hasFeature(eff, 'rawQuery', 'read')
    ) {
      return await denyQueryAccess({
        reason: 'Missing required privilege: rawQuery (read)',
        authCtx,
      });
    }

    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abort.abort();
    });

    const metadata = getMetadata(new DataClient({}));
    const renderRequiredPart = async (
      rawCfg: BuilderChartConfigWithDateRange,
      sourceId: string,
    ) => {
      const cfg = rehydrateChartConfigDates({
        ...rawCfg,
        source: sourceId,
      });
      const check = verifyBuilderSources({ config: cfg, eff, teamSources });
      if (check.errorReason) {
        return denyQueryAccess({ reason: check.errorReason, authCtx });
      }
      return withInternalMetadataBypass(() =>
        renderChartConfig(cfg, metadata, undefined),
      );
    };
    const renderPart = async (
      rawCfg: BuilderChartConfigWithDateRange | undefined,
      sourceId: string,
    ) => (rawCfg ? renderRequiredPart(rawCfg, sourceId) : undefined);

    const [
      spans,
      recordings,
      sessionIdsWithRecordings,
      otelSessionIdsWithRecordings,
      sessionIdsWithUserActivity,
    ] = disjointSqlParamsTuple(
      await Promise.all([
        renderRequiredPart(body.spans, body.traceSourceId),
        renderPart(body.recordings, body.sessionSourceId),
        renderPart(body.sessionIdsWithRecordings, body.sessionSourceId),
        renderPart(body.otelSessionIdsWithRecordings, body.sessionSourceId),
        renderPart(body.sessionIdsWithUserActivity, body.traceSourceId),
      ]),
    );

    const finalQuery = assembleSessionsListQueryCouchbase({
      spans,
      recordings,
      sessionIdsWithRecordings,
      otelSessionIdsWithRecordings,
      sessionIdsWithUserActivity,
      hasWhere: body.hasWhere,
    });

    const { explainTarget, leading } = assertSafeRawStatement(finalQuery.sql);
    const plan = await runCachedExplain({
      conn,
      statement: finalQuery.sql,
      explainTarget,
      leading,
      parameters: finalQuery.params,
    });
    await verifyPlanKeyspaces({
      plan,
      eff,
      connectionId: String(traceSource.connection),
      teamSources,
      requireUnrestricted: false,
      statement: finalQuery.sql,
      authCtx,
    });

    await streamCouchbaseExecution({
      res,
      next,
      teamId,
      connectionId: String(traceSource.connection),
      conn,
      inputs: {
        query: finalQuery.sql,
        query_params: finalQuery.params,
        format: 'JSON',
        queryId: body.queryId,
        attribution: browserAttribution(body.attribution),
      },
      abort,
      record,
    });
  } catch (e) {
    record('error');
    if (e instanceof CouchbaseQueryError) {
      return sendCouchbaseError(res, e.code, e.message);
    }
    next(e);
  }
});

export default router;
