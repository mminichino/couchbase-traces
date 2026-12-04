import type { ClientRequest, IncomingMessage, ServerResponse } from 'http';

import logger from '@/utils/logger';

type ParsedRequest = Pick<IncomingMessage, 'headers'> & {
  _cbtProxyBody?: Buffer;
  // Set by body-parser before it reads the stream.
  _body?: boolean;
};

type ProxyRequest = Pick<
  ClientRequest,
  'getHeader' | 'setHeader' | 'removeHeader' | 'write' | 'destroy'
>;

export function captureProxyBody(
  req: IncomingMessage & ParsedRequest & { path?: string },
  _res: ServerResponse,
  body: Buffer,
) {
  if (/^\/evalstore-proxy(?:\/|$)/i.test(req.path ?? '')) {
    // verify receives inflated bytes before parsing can change their values.
    req._cbtProxyBody = body;
  }
}

export function writeProxyBody(proxyReq: ProxyRequest, req: ParsedRequest) {
  const body = req._cbtProxyBody;
  if (body === undefined) {
    // No parser consumed this stream, so let the proxy pipe the original bytes.
    if (!req._body) return;

    // A drained stream would leave upstream waiting on the original length.
    const err = new Error('proxy body was parsed but not captured');
    logger.error({ err }, 'Unable to forward proxy body');
    proxyReq.destroy(err);
    return;
  }

  try {
    proxyReq.removeHeader('content-encoding');
    if (proxyReq.getHeader('transfer-encoding')) {
      proxyReq.removeHeader('content-length');
    } else {
      proxyReq.setHeader('content-length', body.length);
    }
    proxyReq.write(body);
  } catch (err) {
    logger.error({ err }, 'Unable to forward proxy body');
    proxyReq.destroy(
      err instanceof Error ? err : new Error('Unable to forward proxy body'),
    );
  }
}
