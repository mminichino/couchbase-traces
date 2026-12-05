import {
  mergeQueryAttribution,
  type QueryAttribution,
} from '@/query/attribution';

import {
  CouchbaseQueryError,
  deserialize,
  isSerializedQueryError,
} from './errors';
import { DEFAULT_MAX_BUFFERED_BYTES, fromFrames } from './resultset';
import { buildClientContextId } from './settings';
import type {
  CouchbaseFormat,
  CouchbaseQueryConfigInputs,
  CouchbaseQueryConfigRequestBody,
  CouchbaseQueryInputs,
  CouchbaseQueryRequestBody,
  CouchbaseResultSet,
  DataClient,
  Frame,
  RemoteMetadataClient,
  RemoteMetadataOp,
} from './types';

export const COUCHBASE_QUERY_PATH = '/api/couchbase/query';
export const COUCHBASE_QUERY_CONFIG_PATH = '/api/couchbase/query-config';
export const COUCHBASE_METADATA_PATH = '/api/couchbase/metadata';
export const COUCHBASE_SERVICE_MAP_PATH = '/api/couchbase/service-map';
export const COUCHBASE_SESSIONS_LIST_PATH = '/api/couchbase/sessions-list';

/** Drops `undefined` values and sends `bigint` as a decimal string. */
export function normalizeParameters(
  params: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (params == null) return undefined;
  return Object.fromEntries(
    Object.entries(params)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v]),
  );
}

export function buildQueryRequestBody(
  inputs: CouchbaseQueryInputs<CouchbaseFormat>,
  queryId: string,
  attribution: QueryAttribution | undefined,
): CouchbaseQueryRequestBody {
  const maxExec = Number(inputs.query_settings?.max_execution_time);
  const timeoutMs =
    inputs.timeoutMs ??
    (Number.isFinite(maxExec) && maxExec > 0 ? maxExec * 1000 : undefined);
  return {
    connectionId: inputs.connectionId!,
    statement: inputs.query,
    parameters: normalizeParameters(inputs.query_params),
    format: inputs.format ?? 'JSON',
    columns: inputs.columns,
    columnTypes: inputs.columnTypes,
    timeoutMs,
    scanConsistency: inputs.scanConsistency,
    queryContext: inputs.queryContext,
    sourceSettings: inputs.sourceSettings,
    queryId,
    attribution,
  };
}

function parseFrame(line: string): Frame {
  const frame: Frame = JSON.parse(line);
  return frame;
}

/** Parses newline-delimited JSON frames from a response body. */
export async function* readNdjsonFrames(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<Frame> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line !== '') yield parseFrame(line);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim() !== '') yield parseFrame(buffer);
  } finally {
    try {
      await reader.cancel();
    } catch {
      // already closed
    }
    reader.releaseLock();
  }
}

function combineSignals(signals: (AbortSignal | undefined)[]): AbortSignal {
  const present = signals.filter((s): s is AbortSignal => s != null);
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(present);
  const controller = new AbortController();
  for (const s of present) {
    if (s.aborted) {
      controller.abort(s.reason);
      break;
    }
    s.addEventListener('abort', () => controller.abort(s.reason), {
      once: true,
    });
  }
  return controller.signal;
}

async function throwHttpError(
  res: Response,
  statement: string,
): Promise<never> {
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  const err: unknown =
    body != null && typeof body === 'object'
      ? (Reflect.get(body, 'error') ?? Reflect.get(body, 'message'))
      : undefined;
  if (isSerializedQueryError(err)) throw deserialize(err, statement);
  const code = res.status === 403 ? 'PERMISSION_DENIED' : 'INTERNAL';
  throw new CouchbaseQueryError(
    code,
    typeof err === 'string' ? err : res.statusText || `HTTP ${res.status}`,
    statement,
  );
}

export class CouchbaseClient implements DataClient, RemoteMetadataClient {
  readonly requestTimeoutMs: number = 3600000;
  private readonly attribution?: QueryAttribution;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl?: string;
  private readonly headers?: () =>
    | Record<string, string>
    | Promise<Record<string, string>>;
  private readonly maxBufferedBytes: number;

  constructor(
    opts: {
      application?: string;
      requestTimeout?: number;
      attribution?: QueryAttribution;
      fetchImpl?: typeof fetch;
      baseUrl?: string;
      headers?: () => Record<string, string> | Promise<Record<string, string>>;
      maxBufferedBytes?: number;
    } = {},
  ) {
    if (opts.requestTimeout != null && opts.requestTimeout >= 0) {
      this.requestTimeoutMs = opts.requestTimeout;
    }
    this.attribution = opts.attribution;
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
    this.baseUrl = opts.baseUrl;
    this.headers = opts.headers;
    this.maxBufferedBytes = opts.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES;
  }

  resolveApiUrl(apiPath: string): string {
    const origin =
      this.baseUrl ??
      (typeof window !== 'undefined' ? window.origin : undefined) ??
      '';
    if (origin.endsWith('/api') || origin.endsWith('/api/')) {
      const stripped = apiPath.startsWith('/api/') ? apiPath.slice(4) : apiPath;
      return `${origin.replace(/\/+$/, '')}${stripped}`;
    }
    return `${origin}${apiPath}`;
  }

  private async streamEndpoint<F extends CouchbaseFormat>(args: {
    apiPath: string;
    payload: unknown;
    statement: string;
    format: CouchbaseFormat;
    queryId: string;
    abortSignal?: AbortSignal;
  }): Promise<CouchbaseResultSet<F>> {
    const timeoutSignal =
      this.requestTimeoutMs > 0
        ? AbortSignal.timeout(this.requestTimeoutMs)
        : undefined;
    const signal = combineSignals([args.abortSignal, timeoutSignal]);
    const abortError = () =>
      timeoutSignal?.aborted && !args.abortSignal?.aborted
        ? new CouchbaseQueryError(
            'TIMEOUT',
            `Request timed out after ${this.requestTimeoutMs} ms`,
            args.statement,
          )
        : new CouchbaseQueryError(
            'CANCELED',
            'Query was canceled',
            args.statement,
          );

    const extraHeaders =
      this.headers != null ? await Promise.resolve(this.headers()) : {};
    let res: Response;
    try {
      res = await this.fetchImpl(this.resolveApiUrl(args.apiPath), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', ...extraHeaders },
        body: JSON.stringify(args.payload),
        signal,
      });
    } catch (e) {
      if (signal.aborted) throw abortError();
      throw new CouchbaseQueryError(
        'SERVICE_UNAVAILABLE',
        e instanceof Error ? e.message : String(e),
        args.statement,
        { cause: e },
      );
    }

    if (!res.ok) await throwHttpError(res, args.statement);

    const responseBody = res.body;
    async function* frames(): AsyncGenerator<Frame> {
      try {
        if (responseBody == null) {
          const text = await res.text();
          for (const line of text.split('\n')) {
            if (line.trim() !== '') yield parseFrame(line);
          }
          return;
        }
        yield* readNdjsonFrames(responseBody);
      } catch (e) {
        if (signal.aborted) throw abortError();
        throw e;
      }
    }

    return fromFrames<F>(frames(), args.format, args.queryId, {
      maxBufferedBytes: this.maxBufferedBytes,
      statement: args.statement,
    });
  }

  async query<F extends CouchbaseFormat>(
    inputs: CouchbaseQueryInputs<F>,
  ): Promise<CouchbaseResultSet<F>> {
    const statement = inputs.query;
    if (!inputs.connectionId) {
      throw new CouchbaseQueryError(
        'CONNECTION_NOT_FOUND',
        'A connection id is required for Couchbase queries',
        statement,
      );
    }
    const format: CouchbaseFormat = inputs.format ?? 'JSON';
    const attribution = mergeQueryAttribution(
      this.attribution,
      inputs.attribution,
    );
    const queryId = buildClientContextId(inputs.queryId, attribution);
    return this.streamEndpoint({
      apiPath: COUCHBASE_QUERY_PATH,
      payload: buildQueryRequestBody(inputs, queryId, attribution),
      statement,
      format,
      queryId,
      abortSignal: inputs.abort_signal,
    });
  }

  async queryConfig<F extends CouchbaseFormat = 'JSON'>(
    inputs: CouchbaseQueryConfigInputs<F>,
  ): Promise<CouchbaseResultSet<F>> {
    if (!inputs.config?.connection) {
      throw new CouchbaseQueryError(
        'CONNECTION_NOT_FOUND',
        'A connection id is required for Couchbase queries',
        '',
      );
    }
    const format: CouchbaseFormat = inputs.format ?? 'JSON';
    const attribution = mergeQueryAttribution(this.attribution, {
      source: inputs.config.source,
      ...inputs.attribution,
    });
    const queryId = buildClientContextId(inputs.queryId, attribution);
    const payload: CouchbaseQueryConfigRequestBody = {
      config: inputs.config,
      querySettings: inputs.querySettings,
      explain: inputs.explain,
      format,
      columns: inputs.columns,
      columnTypes: inputs.columnTypes,
      timeoutMs: inputs.timeoutMs,
      scanConsistency: inputs.scanConsistency,
      queryId,
      attribution,
    };
    return this.streamEndpoint({
      apiPath: COUCHBASE_QUERY_CONFIG_PATH,
      payload,
      statement: '',
      format,
      queryId,
      abortSignal: inputs.abort_signal,
    });
  }

  async queryServiceMap(inputs: {
    sourceId: string;
    dateRange: [Date, Date];
    traceId?: string;
    samplingFactor: number;
    where?: string;
    whereLanguage?: 'sql' | 'lucene';
    serviceNames?: string[];
    abort_signal?: AbortSignal;
    attribution?: QueryAttribution;
  }): Promise<CouchbaseResultSet<'JSON'>> {
    const attribution = mergeQueryAttribution(this.attribution, {
      source: inputs.sourceId,
      ...inputs.attribution,
    });
    const queryId = buildClientContextId(undefined, attribution);
    return this.streamEndpoint({
      apiPath: COUCHBASE_SERVICE_MAP_PATH,
      payload: {
        sourceId: inputs.sourceId,
        dateRange: inputs.dateRange,
        traceId: inputs.traceId,
        samplingFactor: inputs.samplingFactor,
        where: inputs.where,
        whereLanguage: inputs.whereLanguage,
        serviceNames: inputs.serviceNames,
        queryId,
        attribution,
      },
      statement: '',
      format: 'JSON',
      queryId,
      abortSignal: inputs.abort_signal,
    });
  }

  async querySessionsList(inputs: {
    traceSourceId: string;
    sessionSourceId: string;
    hasWhere: boolean;
    spans: unknown;
    recordings?: unknown;
    sessionIdsWithRecordings?: unknown;
    otelSessionIdsWithRecordings?: unknown;
    sessionIdsWithUserActivity?: unknown;
    abort_signal?: AbortSignal;
    attribution?: QueryAttribution;
  }): Promise<CouchbaseResultSet<'JSON'>> {
    const attribution = mergeQueryAttribution(this.attribution, {
      source: inputs.sessionSourceId,
      ...inputs.attribution,
    });
    const queryId = buildClientContextId(undefined, attribution);
    return this.streamEndpoint({
      apiPath: COUCHBASE_SESSIONS_LIST_PATH,
      payload: {
        traceSourceId: inputs.traceSourceId,
        sessionSourceId: inputs.sessionSourceId,
        hasWhere: inputs.hasWhere,
        spans: inputs.spans,
        recordings: inputs.recordings,
        sessionIdsWithRecordings: inputs.sessionIdsWithRecordings,
        otelSessionIdsWithRecordings: inputs.otelSessionIdsWithRecordings,
        sessionIdsWithUserActivity: inputs.sessionIdsWithUserActivity,
        queryId,
        attribution,
      },
      statement: '',
      format: 'JSON',
      queryId,
      abortSignal: inputs.abort_signal,
    });
  }

  async requestJson(
    apiPath: string,
    init: {
      method?: 'GET' | 'POST';
      body?: unknown;
      signal?: AbortSignal;
    } = {},
  ): Promise<unknown> {
    const timeoutSignal =
      this.requestTimeoutMs > 0
        ? AbortSignal.timeout(this.requestTimeoutMs)
        : undefined;
    const signal = combineSignals([init.signal, timeoutSignal]);
    const extraHeaders =
      this.headers != null ? await Promise.resolve(this.headers()) : {};
    const res = await this.fetchImpl(this.resolveApiUrl(apiPath), {
      method: init.method ?? 'GET',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...extraHeaders },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal,
    });
    if (!res.ok) await throwHttpError(res, apiPath);
    return res.json();
  }

  async metadataRequest(
    op: RemoteMetadataOp,
    payload: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (op === 'listKeyspaces') {
      const connectionId = String(payload.connectionId ?? '');
      return this.requestJson(
        `/api/connections/${encodeURIComponent(connectionId)}/keyspaces`,
        { method: 'GET', signal },
      );
    }
    if (op === 'serverVersion') {
      const connectionId = String(payload.connectionId ?? '');
      return this.requestJson(
        `/api/connections/${encodeURIComponent(connectionId)}/version`,
        { method: 'GET', signal },
      );
    }
    return this.requestJson(COUCHBASE_METADATA_PATH, {
      method: 'POST',
      body: { op, ...payload },
      signal,
    });
  }

  async close(): Promise<void> {
    // stateless: every query is its own request
  }
}
