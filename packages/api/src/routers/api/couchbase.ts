import {
  ConnStrError,
  parseConnStr,
} from '@couchbase-traces/common-utils/dist/couchbase/connstr';
import { CouchbaseQueryError } from '@couchbase-traces/common-utils/dist/couchbase/errors';
import {
  setCouchbaseLogger,
  testConnection,
  testKeyspace,
} from '@couchbase-traces/common-utils/dist/couchbase/node';
import { assertAllowedStatement } from '@couchbase-traces/common-utils/dist/couchbase/statement';
import type { CouchbaseQueryInputs } from '@couchbase-traces/common-utils/dist/couchbase/types';
import express from 'express';
import { performance } from 'perf_hooks';
import { z } from 'zod';

import { getConnectionById } from '@/controllers/connection';
import { getSources } from '@/controllers/sources';
import { getNonNullUserWithTeam } from '@/middleware/auth';
import {
  authorizeRawSqlpp,
  computeScopeWarningForTestResult,
  denyQueryAccess,
  isMetaBucketName,
} from '@/rbac';
import { recordOperationOutcome } from '@/utils/instrumentation';
import logger from '@/utils/logger';
import { IPV6_BRACKET_RE, isPrivateIp } from '@/utils/validators';
import { idSchema } from '@/utils/zod';

import couchbaseAppQueriesRouter from './couchbaseAppQueries';
import couchbaseMetadataRouter from './couchbaseMetadata';
import couchbaseQueryConfigRouter from './couchbaseQueryConfig';
import {
  bodyTooLarge,
  browserAttribution,
  commonStreamOptionsShape,
  loadTeamConnection,
  MAX_PARAMETERS,
  MAX_STATEMENT_BYTES,
  reqAuthContext,
  resolveReqPrivileges,
  sendCouchbaseError,
  streamCouchbaseExecution,
  zodMessage,
} from './couchbaseStream';
import { resolveTestCredentials } from './couchbaseTestCredentials';

const QUERY_OPERATION = 'couchbase.query';
const CONNECTION_TEST_OPERATION = 'couchbase.connection_test';
const CONNECTION_TEST_TIMEOUT_MS = 5000;

setCouchbaseLogger(logger);

const router = express.Router();

function checkHost(host: string): string | null {
  let parsed;
  try {
    parsed = parseConnStr(host);
  } catch (e) {
    return e instanceof ConnStrError ? e.message : 'Invalid connection string';
  }
  if (
    parsed.hosts.some(h => isPrivateIp(h.host.replace(IPV6_BRACKET_RE, '')))
  ) {
    return 'Invalid host';
  }
  return null;
}

const testBodySchema = z.object({
  host: z.string(),
  username: z.string().optional(),
  password: z.string().optional(),
  wanProfile: z.boolean().optional(),
  tlsCaCertificate: z.string().optional(),
  connectionId: idSchema.optional(),
});

router.post('/test', async (req, res, next) => {
  const startedAt = performance.now();
  const record = (outcome: 'success' | 'error') =>
    recordOperationOutcome({
      operation: CONNECTION_TEST_OPERATION,
      outcome,
      durationMs: performance.now() - startedAt,
    });
  try {
    const { teamId } = getNonNullUserWithTeam(req);
    const parsed = testBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return sendCouchbaseError(
        res,
        'INVALID_CONNECTION',
        zodMessage(parsed.error),
      );
    }
    const body = parsed.data;
    const hostError = checkHost(body.host);
    if (hostError)
      return sendCouchbaseError(res, 'INVALID_CONNECTION', hostError, 400);

    let { password, tlsCaCertificate } = body;
    if (
      body.connectionId &&
      (password === undefined || tlsCaCertificate === undefined)
    ) {
      const stored = await getConnectionById(
        teamId.toString(),
        body.connectionId,
        true,
      );
      if (stored == null) {
        return sendCouchbaseError(
          res,
          'CONNECTION_NOT_FOUND',
          'Connection not found',
        );
      }
      if (stored.kind === 'couchbase') {
        // The saved password only goes to the saved host and CA (M9).
        const creds = resolveTestCredentials(body, stored);
        if (!creds.ok) {
          return sendCouchbaseError(
            res,
            'INVALID_CONNECTION',
            creds.message,
            400,
          );
        }
        password = creds.password;
        tlsCaCertificate = creds.tlsCaCertificate;
      }
    }

    const result = await testConnection(
      {
        host: body.host,
        username: body.username ?? '',
        password,
        wanProfile: body.wanProfile,
        tlsCaCertificate,
      },
      CONNECTION_TEST_TIMEOUT_MS,
      { includeKeyspaces: true },
    );
    record(result.success ? 'success' : 'error');
    if (!result.success) return res.json(result);
    const scopeWarning = await computeScopeWarningForTestResult({
      teamId: teamId.toString(),
      connectionId: body.connectionId,
      accessibleKeyspaces: result.accessibleKeyspaces,
    });
    return res.json(
      scopeWarning ? { success: true, scopeWarning } : { success: true },
    );
  } catch (e) {
    record('error');
    next(e);
  }
});

const testSourceBodySchema = z.object({
  connectionId: idSchema,
  bucket: z.string().min(1),
  scope: z.string().min(1),
  collection: z.string().min(1),
});

router.post('/test-source', async (req, res, next) => {
  try {
    const { teamId } = getNonNullUserWithTeam(req);
    const parsed = testSourceBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return sendCouchbaseError(
        res,
        'PARSING_FAILED',
        zodMessage(parsed.error),
      );
    }
    const { connectionId, bucket, scope, collection } = parsed.data;
    if (isMetaBucketName(bucket)) {
      const eff = await resolveReqPrivileges(req);
      return await denyQueryAccess({
        reason: 'Access to metadata bucket is forbidden',
        authCtx: reqAuthContext(req, teamId.toString(), eff),
        details: { bucket },
      });
    }
    const conn = await loadTeamConnection(res, teamId.toString(), connectionId);
    if (conn == null) return;
    return res.json(
      await testKeyspace(conn, { bucket, scope, collection }, 30_000),
    );
  } catch (e) {
    if (e instanceof CouchbaseQueryError) {
      return sendCouchbaseError(res, e.code, e.message);
    }
    next(e);
  }
});

const settingSchema = z.object({ setting: z.string(), value: z.string() });

const queryBodySchema = z.object({
  connectionId: idSchema,
  statement: z
    .string()
    .min(1)
    .refine(
      s => Buffer.byteLength(s) <= MAX_STATEMENT_BYTES,
      'Statement exceeds 256 KB',
    ),
  parameters: z
    .record(z.unknown())
    .refine(
      p => Object.keys(p).length <= MAX_PARAMETERS,
      `At most ${MAX_PARAMETERS} parameters are allowed`,
    )
    .optional(),
  ...commonStreamOptionsShape,
  queryContext: z
    .object({ bucket: z.string().min(1), scope: z.string().min(1) })
    .optional(),
  sourceSettings: z.array(settingSchema).max(10).optional(),
});

router.post('/query', async (req, res, next) => {
  const startedAt = performance.now();
  const record = (outcome: 'success' | 'error') =>
    recordOperationOutcome({
      operation: QUERY_OPERATION,
      outcome,
      durationMs: performance.now() - startedAt,
    });
  try {
    const teamId = getNonNullUserWithTeam(req).teamId.toString();
    if (bodyTooLarge(req)) {
      return sendCouchbaseError(
        res,
        'PARSING_FAILED',
        'Request body exceeds 1 MB',
      );
    }
    const parsed = queryBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return sendCouchbaseError(
        res,
        'PARSING_FAILED',
        zodMessage(parsed.error),
      );
    }
    const body = parsed.data;
    const conn = await loadTeamConnection(res, teamId, body.connectionId);
    if (conn == null) return;

    assertAllowedStatement(body.statement);

    const [eff, teamSources] = await Promise.all([
      resolveReqPrivileges(req),
      getSources(teamId),
    ]);
    await authorizeRawSqlpp({
      teamId,
      effectivePrivileges: eff,
      connectionId: body.connectionId,
      conn,
      teamSources,
      statement: body.statement,
      parameters: body.parameters,
      queryContext: body.queryContext,
      authCtx: reqAuthContext(req, teamId, eff),
    });

    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abort.abort();
    });

    const inputs: CouchbaseQueryInputs<any> = {
      query: body.statement,
      query_params: body.parameters,
      format: body.format,
      columns: body.columns,
      columnTypes: body.columnTypes,
      timeoutMs: body.timeoutMs,
      scanConsistency: body.scanConsistency,
      queryContext: body.queryContext,
      sourceSettings: body.sourceSettings,
      queryId: body.queryId,
      attribution: browserAttribution(body.attribution),
    };
    await streamCouchbaseExecution({
      res,
      next,
      teamId,
      connectionId: body.connectionId,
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

router.use(couchbaseQueryConfigRouter);
router.use(couchbaseMetadataRouter);
router.use(couchbaseAppQueriesRouter);

export default router;
