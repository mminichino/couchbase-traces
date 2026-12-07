import http from 'node:http';

// jest.setup.ts routes undici's fetch to a global mock; these tests need the real one.
jest.mock('undici', () => jest.requireActual('undici'));

import { ssrfSafeFetch } from '@/auth/sso/ssrfFetch';
import { SsoSsrfError } from '@/auth/sso/ssrfGuard';

// Real sockets against a loopback server; the internal-IdP switch lets the
// request through the address check so transport behaviour can be observed.
const INTERNAL_ENV = { CBT_SSO_ALLOW_INTERNAL_IDP: 'true' };

let server: http.Server;
let port: number;
let lastHost: string | undefined;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    lastHost = req.headers.host;
    if (req.url === '/big') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('x'.repeat(4096));
      res.end('x'.repeat(4096));
    } else if (req.url === '/stream-big') {
      res.writeHead(200);
      const timer = setInterval(() => res.write('x'.repeat(1024)), 1);
      res.on('close', () => clearInterval(timer));
    } else if (req.url === '/hang') {
      // never responds
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    }
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('test server is not listening on a TCP port');
  }
  port = address.port;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise(r => server.close(r));
});

describe('ssrfSafeFetch transport', () => {
  it('connects to the pinned address and keeps the original Host header', async () => {
    const resolver = jest.fn().mockResolvedValue(['127.0.0.1']);
    const res = await ssrfSafeFetch(
      `http://idp.rebind.test:${port}/ok`,
      undefined,
      { env: INTERNAL_ENV, resolver },
    );
    expect(await res.json()).toEqual({ ok: true });
    expect(lastHost).toBe(`idp.rebind.test:${port}`);
    expect(resolver).toHaveBeenCalledTimes(1);
  });

  it('rejects a response larger than the size limit', async () => {
    await expect(
      ssrfSafeFetch(`http://127.0.0.1:${port}/big`, undefined, {
        env: INTERNAL_ENV,
        maxBytes: 1024,
      }),
    ).rejects.toBeInstanceOf(SsoSsrfError);
  });

  it('rejects an unbounded stream once it passes the limit', async () => {
    await expect(
      ssrfSafeFetch(`http://127.0.0.1:${port}/stream-big`, undefined, {
        env: INTERNAL_ENV,
        maxBytes: 16 * 1024,
      }),
    ).rejects.toBeInstanceOf(SsoSsrfError);
  });

  it('times out a server that never answers', async () => {
    const started = Date.now();
    await expect(
      ssrfSafeFetch(`http://127.0.0.1:${port}/hang`, undefined, {
        env: INTERNAL_ENV,
        timeoutMs: 300,
      }),
    ).rejects.toBeDefined();
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('honors a caller abort signal', async () => {
    const ac = new AbortController();
    const p = ssrfSafeFetch(
      `http://127.0.0.1:${port}/hang`,
      { signal: ac.signal },
      { env: INTERNAL_ENV, timeoutMs: 5000 },
    );
    setTimeout(() => ac.abort(), 50);
    await expect(p).rejects.toBeDefined();
  });
});
