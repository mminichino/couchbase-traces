import { CouchbaseQueryError } from '@couchbase-traces/common-utils/dist/couchbase/errors';
import {
  assertSafeRawStatement,
  containsCurlCall,
} from '@couchbase-traces/common-utils/dist/couchbase/explainKeyspaces';
import { getServiceMapQueryCouchbase } from '@couchbase-traces/common-utils/dist/couchbase/serviceMap';
import { checkSqlFragment } from '@couchbase-traces/common-utils/dist/couchbase/sqlFragment';
import { getMetadata } from '@couchbase-traces/common-utils/dist/dataLayer';
import { hasFeature } from '@couchbase-traces/common-utils/dist/rbac';
import {
  SourceKind,
  type TTraceSource,
} from '@couchbase-traces/common-utils/dist/types';
import express from 'express';
import { performance } from 'perf_hooks';
import { z } from 'zod';

import { DataClient } from '@/query';
import {
  authorizeRawSqlpp,
  compileSourceSecurityContext,
  denyQueryAccess,
  hasSourcePrivilege,
  runCachedExplain,
  verifyPlanKeyspaces,
  withInternalMetadataBypass,
} from '@/rbac';
import { recordOperationOutcome } from '@/utils/instrumentation';
import { idSchema } from '@/utils/zod';

import couchbaseSessionsListRouter from './couchbaseSessionsList';
import {
  browserAttribution,
  loadTeamConnection,
  parseAndAuthorizeStreamBody,
  sendCouchbaseError,
  streamCouchbaseExecution,
} from './couchbaseStream';

const router = express.Router();

const serviceMapBodySchema = z.object({
  sourceId: idSchema,
  dateRange: z.tuple([z.coerce.date(), z.coerce.date()]),
  traceId: z.string().optional(),
  samplingFactor: z.number().positive().default(1),
  where: z.string().optional(),
  whereLanguage: z.enum(['sql', 'lucene']).optional(),
  serviceNames: z.array(z.string()).optional(),
  queryId: z.string().max(64).optional(),
  attribution: z.record(z.unknown()).optional(),
});

router.post('/service-map', async (req, res, next) => {
  const startedAt = performance.now();
  const record = (outcome: 'success' | 'error') =>
    recordOperationOutcome({
      operation: 'couchbase.service_map',
      outcome,
      durationMs: performance.now() - startedAt,
    });
  try {
    const parsedCtx = await parseAndAuthorizeStreamBody(
      req,
      res,
      serviceMapBodySchema,
    );
    if (!parsedCtx) return;
    const { teamId, body, eff, teamSources, authCtx } = parsedCtx;
    const source = teamSources.find(
      s => String(s._id) === String(body.sourceId),
    );
    if (
      !source ||
      source.kind !== SourceKind.Trace ||
      !hasSourcePrivilege(eff, source, 'read')
    ) {
      return await denyQueryAccess({
        reason: 'Access denied to trace source',
        authCtx,
        targetType: 'source',
        targetId: body.sourceId,
      });
    }
    const conn = await loadTeamConnection(
      res,
      teamId,
      String(source.connection),
    );
    if (conn == null) return;

    const needsRaw =
      body.whereLanguage === 'sql' &&
      Boolean(body.where) &&
      (containsCurlCall(body.where!) ||
        !checkSqlFragment(body.where!, 'boolean').ok);
    if (needsRaw && !hasFeature(eff, 'rawQuery', 'read')) {
      return await denyQueryAccess({
        reason: 'Missing required privilege: rawQuery (read)',
        authCtx,
        targetType: 'source',
        targetId: body.sourceId,
      });
    }

    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abort.abort();
    });

    const metadata = getMetadata(new DataClient({}));
    const traceSource: TTraceSource = {
      ...source,
      id: String(source._id),
      connection: String(source.connection),
    };
    const securityContext = await compileSourceSecurityContext({
      eff,
      source: traceSource,
      unrestrictedMetadata: metadata,
    });
    let query: { sql: string; params: Record<string, unknown> };
    try {
      query = await withInternalMetadataBypass(() =>
        getServiceMapQueryCouchbase({
          source: traceSource,
          dateRange: body.dateRange,
          traceId: body.traceId,
          metadata,
          samplingFactor: body.traceId ? 1 : body.samplingFactor,
          where: body.where,
          whereLanguage: body.whereLanguage,
          serviceNames: body.serviceNames,
          renderOptions: { securityContext },
        }),
      );
    } catch (err) {
      if (
        err instanceof CouchbaseQueryError &&
        err.code === 'PERMISSION_DENIED'
      ) {
        return await denyQueryAccess({
          reason: err.message,
          statement: err.query,
          authCtx,
          targetType: 'source',
          targetId: body.sourceId,
        });
      }
      throw err;
    }

    if (needsRaw) {
      await authorizeRawSqlpp({
        teamId,
        effectivePrivileges: eff,
        connectionId: String(source.connection),
        conn,
        teamSources,
        statement: query.sql,
        parameters: query.params,
        authCtx,
      });
    } else {
      const { explainTarget, leading } = assertSafeRawStatement(query.sql);
      const plan = await runCachedExplain({
        conn,
        statement: query.sql,
        explainTarget,
        leading,
        parameters: query.params,
      });
      await verifyPlanKeyspaces({
        plan,
        eff,
        connectionId: String(source.connection),
        teamSources,
        requireUnrestricted: false,
        statement: query.sql,
        authCtx,
      });
    }

    await streamCouchbaseExecution({
      res,
      next,
      teamId,
      connectionId: String(source.connection),
      conn,
      inputs: {
        query: query.sql,
        query_params: query.params,
        format: 'JSON',
        timeoutMs: 60_000,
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

router.use(couchbaseSessionsListRouter);

export default router;
