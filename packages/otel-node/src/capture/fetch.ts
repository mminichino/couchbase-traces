import { subscribe, unsubscribe } from 'node:diagnostics_channel';

import type { Span } from '@opentelemetry/api';

import { warnOnce } from '../diagnostics';
import { BodyCapture, type BodyMeta, responseHasNoBody } from './body';

/** The parts of undici's request and response objects this module reads. */
type UndiciRequest = {
  method: string;
  headers: string | (string | string[])[];
  contentLength: number | null;
  contentType: string | null;
};
type UndiciResponse = { statusCode: number; headers: Buffer[] };

type Hooks = {
  requestHook: (span: Span, request: UndiciRequest) => void;
  responseHook: (
    span: Span,
    info: { request: UndiciRequest; response: UndiciResponse },
  ) => void;
};

export type FetchCapture = Hooks & { unsubscribe: () => void };

type Exchange = {
  span: Span;
  request: BodyCapture;
  response: BodyCapture;
  status?: number;
  responseHeaders?: Map<string, string>;
};

const MIN_NODE = [24, 4];

export function fetchBodyCaptureSupported(version = process.versions.node) {
  const [major, minor] = version.split('.').map(Number);
  return major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
}

function guarded(action: () => void): void {
  try {
    action();
  } catch (err) {
    warnOnce('fetch-capture', 'fetch body capture failed and was skipped', err);
  }
}

/** Header lists arrive as `name: value\r\n` text or as a flat array. */
function headerMap(raw: unknown): Map<string, string> {
  const map = new Map<string, string>();
  if (typeof raw === 'string') {
    for (const line of raw.split('\r\n')) {
      const at = line.indexOf(':');
      if (at > 0)
        map.set(
          line.slice(0, at).trim().toLowerCase(),
          line.slice(at + 1).trim(),
        );
    }
  } else if (Array.isArray(raw)) {
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const value = raw[i + 1];
      map.set(
        String(raw[i]).toLowerCase(),
        Array.isArray(value) ? value.join(', ') : String(value),
      );
    }
  }
  return map;
}

export function captureFetchBodies(): FetchCapture | undefined {
  if (!fetchBodyCaptureSupported()) {
    warnOnce(
      'fetch-capture-node',
      'HTTP body capture for fetch needs Node.js 24.4 or newer; fetch bodies ' +
        'will not be recorded.',
    );
    return undefined;
  }

  const exchanges = new WeakMap<object, Exchange>();

  const finish = (request: object) => {
    const exchange = exchanges.get(request);
    if (!exchange) return;
    exchanges.delete(request);
    const sent = request as UndiciRequest;
    const sentHeaders = headerMap(sent.headers);
    const requestMeta: BodyMeta = {
      contentType: sent.contentType ?? sentHeaders.get('content-type'),
      contentEncoding: sentHeaders.get('content-encoding'),
      contentLength:
        sent.contentLength != null
          ? String(sent.contentLength)
          : sentHeaders.get('content-length'),
      complete: true,
    };
    exchange.span.setAttributes(
      exchange.request.attributes('request', requestMeta),
    );
    if (!responseHasNoBody(sent.method, exchange.status)) {
      const headers = exchange.responseHeaders;
      exchange.span.setAttributes(
        exchange.response.attributes('response', {
          contentType: headers?.get('content-type'),
          contentEncoding: headers?.get('content-encoding'),
          contentLength: headers?.get('content-length'),
          complete: exchange.status !== undefined,
        }),
      );
    }
  };

  type Message = { request?: object; chunk?: unknown };
  const onSent = (message: unknown) =>
    guarded(() => {
      const { request, chunk } = message as Message;
      if (request) exchanges.get(request)?.request.add(chunk);
    });
  const onReceived = (message: unknown) =>
    guarded(() => {
      const { request, chunk } = message as Message;
      if (request) exchanges.get(request)?.response.add(chunk);
    });
  // Runs before the instrumentation's own handler (we subscribe first), so the
  // attributes land on the span before it ends.
  const onDone = (message: unknown) =>
    guarded(() => {
      const { request } = message as Message;
      if (request) finish(request);
    });

  subscribe('undici:request:bodyChunkSent', onSent);
  subscribe('undici:request:bodyChunkReceived', onReceived);
  subscribe('undici:request:trailers', onDone);
  subscribe('undici:request:error', onDone);

  return {
    requestHook(span, request) {
      guarded(() => {
        exchanges.set(request, {
          span,
          request: new BodyCapture(),
          response: new BodyCapture(),
        });
      });
    },
    responseHook(_span, { request, response }) {
      guarded(() => {
        const exchange = exchanges.get(request);
        if (!exchange) return;
        exchange.status = response.statusCode;
        exchange.responseHeaders = headerMap(response.headers.map(String));
      });
    },
    unsubscribe() {
      unsubscribe('undici:request:bodyChunkSent', onSent);
      unsubscribe('undici:request:bodyChunkReceived', onReceived);
      unsubscribe('undici:request:trailers', onDone);
      unsubscribe('undici:request:error', onDone);
    },
  };
}
