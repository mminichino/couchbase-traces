import { isRecord } from '@couchbase-traces/common-utils/dist/couchbase/cluster';
import {
  applyFilterPath,
  DataApiError,
} from '@couchbase-traces/common-utils/dist/dataApi';
import {
  applyFieldPolicyToDocument,
  type FieldPolicy,
} from '@couchbase-traces/common-utils/dist/rbac';
import type { NextFunction, Request, Response } from 'express';

import logger from '@/utils/logger';

export function sendDataApiJson(
  req: Request,
  res: Response,
  status: number,
  body: unknown,
): void {
  const filterPathRaw = req.query.filter_path;
  const filterPath =
    typeof filterPathRaw === 'string'
      ? filterPathRaw
      : Array.isArray(filterPathRaw)
        ? filterPathRaw.map(String)
        : undefined;

  const projected = applyFilterPath(body, filterPath);
  const pretty =
    req.query.pretty === 'true' ||
    req.query.pretty === '' ||
    req.query.pretty === '1';

  res.status(status).type('application/json');
  res.send(
    pretty
      ? `${JSON.stringify(projected, null, 2)}\n`
      : JSON.stringify(projected),
  );
}

export function dataApiErrorHandler(
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    next(err);
    return;
  }

  if (err instanceof DataApiError) {
    if (err.status === 401) {
      res.setHeader(
        'WWW-Authenticate',
        'Basic realm="Couchbase Traces Data API", ApiKey, Bearer',
      );
    }
    sendDataApiJson(req, res, err.status, err.toEnvelope());
    return;
  }

  // Express body-parser JSON syntax or payload-too-large errors
  if (err != null && typeof err === 'object') {
    const status =
      (err as { status?: number; statusCode?: number }).status ??
      (err as { statusCode?: number }).statusCode;
    const type = (err as { type?: string }).type;
    if (status === 413 || type === 'entity.too.large') {
      const wrapped = new DataApiError({
        status: 413,
        type: 'payload_too_large_exception',
        reason: err instanceof Error ? err.message : 'Request entity too large',
      });
      sendDataApiJson(req, res, 413, wrapped.toEnvelope());
      return;
    }
    if (status === 400 && err instanceof SyntaxError) {
      const wrapped = new DataApiError({
        status: 400,
        type: 'parsing_exception',
        reason: `Failed to parse JSON request body: ${err.message}`,
      });
      sendDataApiJson(req, res, 400, wrapped.toEnvelope());
      return;
    }
  }

  logger.error({ err, path: req.originalUrl }, 'Unhandled Data API error');
  const internal = new DataApiError({
    status: 500,
    type: 'internal_server_error',
    reason: err instanceof Error ? err.message : 'Internal server error',
  });
  sendDataApiJson(req, res, 500, internal.toEnvelope());
}

export type SourceProjectionParams = {
  enabled: boolean;
  includes?: string[];
  excludes?: string[];
};

export function parseSourceProjectionQuery(
  query: Record<string, unknown>,
): SourceProjectionParams {
  const rawSource = query._source;
  if (rawSource === 'false' || rawSource === false) {
    return { enabled: false };
  }
  const splitCsv = (v: unknown): string[] | undefined => {
    if (typeof v === 'string' && v.trim() !== '') {
      return v
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
    }
    if (Array.isArray(v)) {
      return v
        .flatMap(x => String(x).split(','))
        .map(s => s.trim())
        .filter(Boolean);
    }
    return undefined;
  };

  const includes = splitCsv(query._source_includes) ?? splitCsv(rawSource);
  const excludes = splitCsv(query._source_excludes);
  return {
    enabled: true,
    ...(includes && includes.length > 0 && rawSource !== 'true'
      ? { includes }
      : {}),
    ...(excludes && excludes.length > 0 ? { excludes } : {}),
  };
}

export function projectDocumentSource(
  doc: Record<string, unknown>,
  fieldPolicy: FieldPolicy | undefined,
  projection: SourceProjectionParams,
): Record<string, unknown> | undefined {
  if (!projection.enabled) return undefined;
  let result: Record<string, unknown> =
    fieldPolicy && !fieldPolicy.unrestricted
      ? applyFieldPolicyToDocument(doc, fieldPolicy)
      : structuredClone(doc);

  if (projection.includes && projection.includes.length > 0) {
    const filtered = applyFilterPath(result, projection.includes.join(','));
    result = isRecord(filtered) ? filtered : {};
  }
  if (projection.excludes && projection.excludes.length > 0) {
    const neg = projection.excludes.map(p => `-${p}`).join(',');
    const filtered = applyFilterPath(result, neg);
    result = isRecord(filtered) ? filtered : {};
  }
  return result;
}
