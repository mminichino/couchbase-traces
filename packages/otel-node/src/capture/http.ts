import type { ClientRequest, IncomingMessage, ServerResponse } from 'node:http';

import type { Span } from '@opentelemetry/api';

import { warnOnce } from '../diagnostics';
import {
  BodyCapture,
  type BodyDirection,
  type BodyMeta,
  responseHasNoBody,
} from './body';

type Hooks = {
  requestHook: (span: Span, request: ClientRequest | IncomingMessage) => void;
  responseHook: (
    span: Span,
    response: IncomingMessage | ServerResponse,
  ) => void;
  applyCustomAttributesOnSpan: (
    span: Span,
    request: ClientRequest | IncomingMessage,
    response: IncomingMessage | ServerResponse,
  ) => void;
};

type Side = {
  direction: BodyDirection;
  capture: BodyCapture;
  complete: boolean;
  header: (name: string) => string | undefined;
};

type Exchange = {
  request?: Side;
  response?: Side;
  method?: string;
  status?: () => number | undefined;
};

/** Runs capture code so that a failure in it can never reach the app. */
function guarded(action: () => void): void {
  try {
    action();
  } catch (err) {
    warnOnce('http-capture', 'HTTP body capture failed and was skipped', err);
  }
}

const text = (value: unknown): string | undefined => {
  if (Array.isArray(value)) return value.join(', ');
  if (value === undefined || value === null) return undefined;
  return String(value);
};

/** Watches bytes a producer writes without changing what it writes. */
function observeWrites(target: ClientRequest | ServerResponse, side: Side) {
  const { write, end } = target;
  const record = (chunk: unknown, encoding: unknown) =>
    guarded(() =>
      side.capture.add(
        chunk,
        typeof encoding === 'string' ? encoding : undefined,
      ),
    );
  target.write = function patchedWrite(this: unknown, ...args: unknown[]) {
    record(args[0], args[1]);
    return Reflect.apply(write, this, args);
  } as typeof target.write;
  target.end = function patchedEnd(this: unknown, ...args: unknown[]) {
    if (typeof args[0] !== 'function') record(args[0], args[1]);
    guarded(() => (side.complete = true));
    return Reflect.apply(end, this, args);
  } as typeof target.end;
}

/**
 * Watches 'data' events on a stream somebody else reads. Only the emit call
 * is wrapped, so no listener is added and the stream's mode stays untouched.
 */
function observeReads(target: IncomingMessage, side: Side) {
  const { emit } = target;
  target.emit = function patchedEmit(
    this: IncomingMessage,
    ...args: unknown[]
  ) {
    guarded(() => {
      if (args[0] === 'data') {
        side.capture.add(args[1], this.readableEncoding ?? undefined);
      } else if (args[0] === 'end') {
        side.complete = true;
      }
    });
    return Reflect.apply(emit, this, args);
  } as typeof target.emit;
}

function readSide(direction: BodyDirection, message: IncomingMessage): Side {
  const side: Side = {
    direction,
    capture: new BodyCapture(),
    complete: false,
    header: name => text(message.headers[name]),
  };
  observeReads(message, side);
  return side;
}

function writeSide(
  direction: BodyDirection,
  target: ClientRequest | ServerResponse,
  extraHeaders: () => Record<string, unknown> | undefined,
): Side {
  const side: Side = {
    direction,
    capture: new BodyCapture(),
    complete: false,
    header: name => {
      const extra = extraHeaders();
      if (extra) {
        const key = Object.keys(extra).find(k => k.toLowerCase() === name);
        if (key !== undefined) return text(extra[key]);
      }
      return text(target.getHeader(name));
    },
  };
  observeWrites(target, side);
  return side;
}

function sideAttributes(side: Side): Record<string, string | number> {
  const meta: BodyMeta = {
    contentType: side.header('content-type'),
    contentEncoding: side.header('content-encoding'),
    contentLength: side.header('content-length'),
    complete: side.complete,
  };
  return side.capture.attributes(side.direction, meta);
}

/**
 * Hooks for the HTTP instrumentation that record request and response bodies
 * on `node:http` client and server spans.
 */
export function createHttpBodyHooks(): Hooks {
  const exchanges = new WeakMap<Span, Exchange>();
  const exchangeFor = (span: Span): Exchange => {
    let exchange = exchanges.get(span);
    if (!exchange) exchanges.set(span, (exchange = {}));
    return exchange;
  };

  return {
    requestHook(span, request) {
      guarded(() => {
        const exchange = exchangeFor(span);
        exchange.method = request.method;
        if ('headers' in request && 'httpVersion' in request) {
          // Server span: the request is read by the app.
          exchange.request = readSide('request', request);
        } else {
          exchange.request = writeSide('request', request, () => undefined);
        }
      });
    },

    responseHook(span, response) {
      guarded(() => {
        const exchange = exchangeFor(span);
        if ('writeHead' in response) {
          // Server span: the app writes the response. Headers passed straight
          // to writeHead never reach getHeader, so remember them here.
          let passed: Record<string, unknown> | undefined;
          const { writeHead } = response;
          response.writeHead = function patchedWriteHead(
            this: unknown,
            ...args: unknown[]
          ) {
            guarded(() => {
              const candidate = args.find(
                arg =>
                  arg !== null &&
                  typeof arg === 'object' &&
                  !Array.isArray(arg),
              );
              if (candidate) passed = candidate as Record<string, unknown>;
            });
            return Reflect.apply(writeHead, this, args);
          } as typeof response.writeHead;
          exchange.response = writeSide('response', response, () => passed);
          exchange.status = () => response.statusCode;
        } else {
          exchange.response = readSide('response', response);
          exchange.status = () => response.statusCode;
        }
      });
    },

    applyCustomAttributesOnSpan(span) {
      guarded(() => {
        const exchange = exchanges.get(span);
        if (!exchange) return;
        exchanges.delete(span);
        if (exchange.request) {
          span.setAttributes(sideAttributes(exchange.request));
        }
        if (
          exchange.response &&
          !responseHasNoBody(exchange.method, exchange.status?.())
        ) {
          span.setAttributes(sideAttributes(exchange.response));
        }
      });
    },
  };
}
