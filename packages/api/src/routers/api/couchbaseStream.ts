import { ColumnTypeSchema } from '@couchbase-traces/common-utils/dist/couchbase/columnType';
import {
  type CouchbaseErrorCode,
  CouchbaseQueryError,
  httpStatusForCode,
  type SerializedQueryError,
} from '@couchbase-traces/common-utils/dist/couchbase/errors';
import {
  type CouchbaseConnectionConfig,
  executeQuery,
} from '@couchbase-traces/common-utils/dist/couchbase/node';
import { appendQueryCapture } from '@couchbase-traces/common-utils/dist/couchbase/queryCapture';
import {
  COUCHBASE_FORMATS,
  type CouchbaseQueryInputs,
  type Frame,
} from '@couchbase-traces/common-utils/dist/couchbase/types';
import { getCurrentQueryAttribution } from '@couchbase-traces/common-utils/dist/dataLayer/node';
import {
  parseQueryAttribution,
  type QueryAttribution,
} from '@couchbase-traces/common-utils/dist/query/attribution';
import {
  type EffectivePrivileges,
  SUPERUSER_EFFECTIVE_PRIVILEGES,
} from '@couchbase-traces/common-utils/dist/rbac';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';

import * as config from '@/config';
import {
  getConnectionById,
  toCouchbaseConnectionConfig,
} from '@/controllers/connection';
import { getSources } from '@/controllers/sources';
import { getTeamQuerySettings } from '@/controllers/teamQuerySettings';
import { getNonNullUserWithTeam } from '@/middleware/auth';
import {
  type QueryAuthContext,
  resolveRequestEffectivePrivileges,
} from '@/rbac';
import logger from '@/utils/logger';

export const commonStreamOptionsShape = {
  format: z.enum(COUCHBASE_FORMATS).optional(),
  columns: z.array(z.string()).optional(),
  columnTypes: z.record(ColumnTypeSchema).optional(),
  timeoutMs: z.number().int().positive().optional(),
  scanConsistency: z.enum(['not_bounded', 'request_plus']).optional(),
  queryId: z.string().max(64).optional(),
  attribution: z.record(z.unknown()).optional(),
};

export async function parseAndAuthorizeStreamBody<T extends z.ZodTypeAny>(
  req: Request,
  res: Response,
  schema: T,
): Promise<{
  teamId: string;
  body: z.infer<T>;
  eff: EffectivePrivileges;
  teamSources: Awaited<ReturnType<typeof getSources>>;
  authCtx: QueryAuthContext;
} | null> {
  const teamId = getNonNullUserWithTeam(req).teamId.toString();
  if (bodyTooLarge(req)) {
    sendCouchbaseError(res, 'PARSING_FAILED', 'Request body exceeds 1 MB');
    return null;
  }
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    sendCouchbaseError(res, 'PARSING_FAILED', zodMessage(parsed.error));
    return null;
  }
  const [eff, teamSources] = await Promise.all([
    resolveReqPrivileges(req),
    getSources(teamId),
  ]);
  return {
    teamId,
    body: parsed.data,
    eff,
    teamSources,
    authCtx: reqAuthContext(req, teamId, eff),
  };
}

export const MAX_BODY_BYTES = 1024 * 1024;
export const MAX_STATEMENT_BYTES = 256 * 1024;
export const MAX_PARAMETERS = 1000;

export function sendCouchbaseError(
  res: Response,
  code: CouchbaseErrorCode,
  message: string,
  status = httpStatusForCode(code),
) {
  const error: SerializedQueryError = { code, message, sqlppCode: null };
  return res.status(status).json({ success: false, error });
}

export function zodMessage(err: z.ZodError) {
  return err.issues
    .map(i => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message))
    .join('; ');
}

export function bodyTooLarge(req: Request) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared)) return declared > MAX_BODY_BYTES;
  return Buffer.byteLength(JSON.stringify(req.body ?? null)) > MAX_BODY_BYTES;
}

export async function loadTeamConnection(
  res: Response,
  teamId: string,
  connectionId: string,
): Promise<CouchbaseConnectionConfig | null> {
  const connection = await getConnectionById(teamId, connectionId, true);
  if (connection == null) {
    sendCouchbaseError(res, 'CONNECTION_NOT_FOUND', 'Connection not found');
    return null;
  }
  return toCouchbaseConnectionConfig(connection);
}

export function browserAttribution(raw: unknown): QueryAttribution | undefined {
  const parsed = parseQueryAttribution(raw);
  if (!parsed) return undefined;
  const scope = getCurrentQueryAttribution();
  return { ...parsed, label: scope?.label, trace: scope?.trace };
}

export async function resolveReqPrivileges(
  req: Request,
): Promise<EffectivePrivileges> {
  return (
    req.effectivePrivileges ??
    (await resolveRequestEffectivePrivileges(req)) ??
    SUPERUSER_EFFECTIVE_PRIVILEGES
  );
}

export function reqAuthContext(
  req: Request,
  teamId: string,
  eff: EffectivePrivileges,
): QueryAuthContext {
  const authHeader = req.headers.authorization;
  const isBearer =
    typeof authHeader === 'string' &&
    authHeader.toLowerCase().startsWith('bearer ');
  return {
    teamId,
    effectivePrivileges: eff,
    actorId: req.user?._id ? String(req.user._id) : null,
    actorEmail: req.user?.email ?? null,
    actorType: isBearer ? 'org_key' : 'user',
    ip: req.ip ?? null,
    userAgent: req.get('user-agent') ?? null,
  };
}

function writeFrame(res: Response, frame: Frame) {
  res.write(`${JSON.stringify(frame)}\n`);
  (res as Response & { flush?: () => void }).flush?.();
}

export async function streamCouchbaseExecution(args: {
  res: Response;
  next: NextFunction;
  teamId: string;
  connectionId: string;
  conn: CouchbaseConnectionConfig;
  inputs: CouchbaseQueryInputs<any>;
  abort: AbortController;
  record: (outcome: 'success' | 'error') => void;
}): Promise<void> {
  const { res, next, teamId, connectionId, conn, inputs, abort, record } = args;
  let iterator: AsyncIterator<Frame> | null = null;
  try {
    appendQueryCapture({
      statement: inputs.query,
      parameters: inputs.query_params ?? null,
      connectionId,
      queryContext: inputs.queryContext ?? null,
    });
    const team = await getTeamQuerySettings(teamId);
    iterator = executeQuery({
      conn,
      inputs,
      team,
      signal: abort.signal,
      frameRows: config.COUCHBASE_FRAME_ROWS,
      logger,
    })[Symbol.asyncIterator]();

    const first = await iterator.next();
    if (!first.done && first.value.type === 'error') {
      record('error');
      const { error } = first.value;
      res.status(httpStatusForCode(error.code)).json({ success: false, error });
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.flushHeaders();

    let failed = false;
    if (!first.done) writeFrame(res, first.value);
    for (;;) {
      if (abort.signal.aborted) break;
      const nextFrame = await iterator.next();
      if (nextFrame.done) break;
      if (nextFrame.value.type === 'error') failed = true;
      writeFrame(res, nextFrame.value);
    }
    record(failed || abort.signal.aborted ? 'error' : 'success');
    res.end();
  } catch (e) {
    record('error');
    if (res.headersSent) {
      if (!abort.signal.aborted) {
        logger.error({ err: e }, 'Couchbase query stream failed');
        writeFrame(res, {
          type: 'error',
          error: { code: 'INTERNAL', message: 'Query failed', sqlppCode: null },
        });
      }
      res.end();
      return;
    }
    if (e instanceof CouchbaseQueryError) {
      sendCouchbaseError(res, e.code, e.message);
      return;
    }
    next(e);
  } finally {
    await iterator?.return?.(undefined);
  }
}
