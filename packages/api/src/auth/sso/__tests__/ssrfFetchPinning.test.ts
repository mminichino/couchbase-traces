const mockFetch = jest.fn();
const agents: { opts: any; close: jest.Mock }[] = [];

jest.mock('undici', () => ({
  Agent: jest.fn().mockImplementation((opts: any) => {
    const agent = { opts, close: jest.fn().mockResolvedValue(undefined) };
    agents.push(agent);
    return agent;
  }),
  fetch: (...args: unknown[]) => mockFetch(...args),
}));

import { createPinnedLookup, ssrfSafeFetch } from '@/auth/sso/ssrfFetch';
import { SsoSsrfError } from '@/auth/sso/ssrfGuard';

const PROD_ENV = {};
const PUBLIC_IP = '93.184.216.34';

const lookupVia = (agent: { opts: any }, hostname: string) =>
  new Promise<{ address: string; family: number }[]>((resolve, reject) =>
    agent.opts.connect.lookup(hostname, { all: true }, (err: Error, a: any) =>
      err ? reject(err) : resolve(a),
    ),
  );

beforeEach(() => {
  mockFetch.mockReset();
  agents.length = 0;
});

describe('ssrfSafeFetch DNS pinning', () => {
  it('connects to the address it validated, not a later DNS answer (rebinding)', async () => {
    // Public when validated, private on any later lookup.
    const resolver = jest
      .fn()
      .mockResolvedValueOnce([PUBLIC_IP])
      .mockResolvedValue(['127.0.0.1']);
    let dialed: { address: string; family: number }[] = [];
    mockFetch.mockImplementation(async (_url: string, init: any) => {
      dialed = await lookupVia(init.dispatcher, 'idp.example.com');
      return new Response('{"ok":true}', { status: 200 });
    });

    const res = await ssrfSafeFetch(
      'https://idp.example.com/.well-known',
      undefined,
      {
        env: PROD_ENV,
        resolver,
      },
    );

    expect(await res.json()).toEqual({ ok: true });
    expect(resolver).toHaveBeenCalledTimes(1);
    expect(dialed).toEqual([{ address: PUBLIC_IP, family: 4 }]);
    expect(mockFetch.mock.calls[0][0]).toBe(
      'https://idp.example.com/.well-known',
    );
    expect(agents[0].close).toHaveBeenCalled();
  });

  it('refuses a hostname when any resolved address is private', async () => {
    const resolver = jest.fn().mockResolvedValue([PUBLIC_IP, '10.0.0.5']);
    await expect(
      ssrfSafeFetch('https://idp.example.com/', undefined, {
        env: PROD_ENV,
        resolver,
      }),
    ).rejects.toBeInstanceOf(SsoSsrfError);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('refuses a hostname that resolves to the cloud metadata address', async () => {
    const resolver = jest.fn().mockResolvedValue(['169.254.169.254']);
    await expect(
      ssrfSafeFetch('https://metadata.example.com/', undefined, {
        env: PROD_ENV,
        resolver,
      }),
    ).rejects.toThrow(/private\/reserved/);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('pins IPv6 addresses with the right family and the single-answer form', () => {
    const lookup = createPinnedLookup(['2606:4700::1111']);
    const cb = jest.fn();
    lookup('x.example.com', {}, cb);
    expect(cb).toHaveBeenCalledWith(null, '2606:4700::1111', 6);
  });
});

describe('ssrfSafeFetch redirects', () => {
  const redirect = (location: string, status = 302) =>
    new Response(null, { status, headers: { location } });

  it('refuses a redirect to 169.254.169.254', async () => {
    mockFetch.mockResolvedValueOnce(
      redirect('https://169.254.169.254/latest/meta-data/'),
    );
    await expect(
      ssrfSafeFetch('https://idp.example.com/jwks', undefined, {
        env: PROD_ENV,
        resolver: async () => [PUBLIC_IP],
      }),
    ).rejects.toBeInstanceOf(SsoSsrfError);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('revalidates a redirect hostname that resolves to a private address', async () => {
    mockFetch.mockResolvedValueOnce(redirect('https://evil.example.org/x'));
    const resolver = jest
      .fn()
      .mockResolvedValueOnce([PUBLIC_IP])
      .mockResolvedValueOnce(['192.168.1.20']);
    await expect(
      ssrfSafeFetch('https://idp.example.com/jwks', undefined, {
        env: PROD_ENV,
        resolver,
      }),
    ).rejects.toThrow(/private\/reserved/);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('refuses a redirect that downgrades to http', async () => {
    mockFetch.mockResolvedValueOnce(redirect('http://idp.example.com/jwks'));
    await expect(
      ssrfSafeFetch('https://idp.example.com/jwks', undefined, {
        env: PROD_ENV,
        resolver: async () => [PUBLIC_IP],
      }),
    ).rejects.toThrow(/https/);
  });

  it('follows a safe redirect with a fresh pinned agent', async () => {
    mockFetch
      .mockResolvedValueOnce(redirect('https://keys.example.com/jwks'))
      .mockResolvedValueOnce(new Response('{"keys":[]}', { status: 200 }));
    const res = await ssrfSafeFetch('https://idp.example.com/jwks', undefined, {
      env: PROD_ENV,
      resolver: async host =>
        host === 'keys.example.com' ? ['93.184.216.99'] : [PUBLIC_IP],
    });
    expect(await res.json()).toEqual({ keys: [] });
    expect(agents).toHaveLength(2);
    expect(await lookupVia(agents[1], 'keys.example.com')).toEqual([
      { address: '93.184.216.99', family: 4 },
    ]);
  });

  it('stops after too many redirects', async () => {
    mockFetch.mockImplementation(async () =>
      redirect('https://idp.example.com/loop'),
    );
    await expect(
      ssrfSafeFetch('https://idp.example.com/loop', undefined, {
        env: PROD_ENV,
        resolver: async () => [PUBLIC_IP],
      }),
    ).rejects.toThrow(/Too many/);
  });

  it('does not follow redirects for non-GET requests', async () => {
    mockFetch.mockResolvedValueOnce(redirect('https://169.254.169.254/', 307));
    const res = await ssrfSafeFetch(
      'https://idp.example.com/token',
      { method: 'POST', body: 'a=b' },
      { env: PROD_ENV, resolver: async () => [PUBLIC_IP] },
    );
    expect(res.status).toBe(307);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});
