import { CouchbaseQueryError } from '@couchbase-traces/common-utils/dist/couchbase/errors';
import type { CouchbaseQueryInputs } from '@couchbase-traces/common-utils/dist/couchbase/types';
import { getMetadata } from '@couchbase-traces/common-utils/dist/dataLayer';
import type {
  ChartConfigWithOptDateRange,
  QuerySettings,
} from '@couchbase-traces/common-utils/dist/types';
import express from 'express';
import { performance } from 'perf_hooks';
import { z } from 'zod';

import { DataClient } from '@/query';
import { authorizeAndRenderChartConfig } from '@/rbac';
import { recordOperationOutcome } from '@/utils/instrumentation';
import { idSchema } from '@/utils/zod';

import {
  browserAttribution,
  commonStreamOptionsShape,
  loadTeamConnection,
  parseAndAuthorizeStreamBody,
  sendCouchbaseError,
  streamCouchbaseExecution,
} from './couchbaseStream';

const QUERY_CONFIG_OPERATION = 'couchbase.query_config';
const settingSchema = z.object({ setting: z.string(), value: z.string() });

function isChartConfigPayload(v: unknown): v is ChartConfigWithOptDateRange {
  return Boolean(
    v &&
      typeof v === 'object' &&
      'connection' in v &&
      typeof v.connection === 'string' &&
      idSchema.safeParse(v.connection).success,
  );
}

const queryConfigBodySchema = z.object({
  config: z.custom<ChartConfigWithOptDateRange>(
    isChartConfigPayload,
    'Invalid chart config payload',
  ),
  querySettings: z.custom<QuerySettings>(
    v =>
      v === undefined ||
      (Array.isArray(v) &&
        v.length <= 10 &&
        v.every(item => settingSchema.safeParse(item).success)),
    'Invalid querySettings',
  ),
  explain: z.boolean().optional(),
  ...commonStreamOptionsShape,
});

const router = express.Router();

router.post('/query-config', async (req, res, next) => {
  const startedAt = performance.now();
  const record = (outcome: 'success' | 'error') =>
    recordOperationOutcome({
      operation: QUERY_CONFIG_OPERATION,
      outcome,
      durationMs: performance.now() - startedAt,
    });
  try {
    const parsedCtx = await parseAndAuthorizeStreamBody(
      req,
      res,
      queryConfigBodySchema,
    );
    if (!parsedCtx) return;
    const { teamId, body, eff, teamSources, authCtx } = parsedCtx;
    const connectionId = body.config.connection;
    const conn = await loadTeamConnection(res, teamId, connectionId);
    if (conn == null) return;

    const metadata = getMetadata(new DataClient({}));
    const { rendered, hints, source } = await authorizeAndRenderChartConfig({
      teamId,
      effectivePrivileges: eff,
      config: body.config,
      querySettings: body.querySettings,
      metadata,
      conn,
      teamSources,
      authCtx,
    });

    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abort.abort();
    });

    const inputs: CouchbaseQueryInputs<any> = {
      query: body.explain ? `EXPLAIN ${rendered.sql}` : rendered.sql,
      query_params: rendered.params,
      format: body.format ?? 'JSON',
      columns: body.explain ? undefined : (body.columns ?? hints.columns),
      columnTypes: body.explain
        ? undefined
        : (body.columnTypes ?? hints.columnTypes),
      timeoutMs: body.timeoutMs,
      scanConsistency: body.scanConsistency,
      sourceSettings: body.querySettings ?? source?.querySettings ?? undefined,
      queryId: body.queryId,
      attribution: browserAttribution(body.attribution),
    };
    await streamCouchbaseExecution({
      res,
      next,
      teamId,
      connectionId,
      conn,
      inputs,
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
