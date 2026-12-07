import net from 'node:net';

import type { CustomFetch } from 'openid-client';
import { Agent, fetch as undiciFetch, type RequestInit } from 'undici';

import { IPV6_BRACKET_RE } from '@/utils/validators';

import {
  assertPublicAddresses,
  checkIdpUrl,
  defaultHostResolver,
  type HostResolver,
  resolveAddresses,
  SsoSsrfError,
} from './ssrfGuard';

export const SSRF_FETCH_TIMEOUT_MS = 10_000;
/** Discovery documents, JWKS and SAML metadata are far below this. */
export const SSRF_FETCH_MAX_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 3;
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

export type SsrfSafeFetchOptions = {
  env?: Record<string, string | undefined>;
  resolver?: HostResolver;
  timeoutMs?: number;
  maxBytes?: number;
};

export type SsrfFetchInit = Pick<
  RequestInit,
  'method' | 'headers' | 'body' | 'signal'
>;

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | { address: string; family: number }[],
  family?: number,
) => void;

/**
 * A connect-time `lookup` that ignores DNS and answers with addresses that were
 * already resolved and validated. The socket dials exactly those addresses while
 * the URL keeps the original hostname, so the Host header and TLS SNI/certificate
 * checks are unchanged and a second DNS answer cannot redirect the connection.
 */
export function createPinnedLookup(addresses: string[]) {
  const records = addresses.map(address => ({
    address,
    family: net.isIPv6(address) ? 6 : 4,
  }));
  return (
    _hostname: string,
    options: { all?: boolean },
    callback: LookupCallback,
  ) => {
    if (options?.all) return callback(null, records);
    callback(null, records[0].address, records[0].family);
  };
}

async function readCapped(
  body: AsyncIterable<Uint8Array> | null | undefined,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!body) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  // Leaving the loop early cancels the underlying stream.
  for await (const chunk of body) {
    total += chunk.byteLength;
    if (total > maxBytes) {
      throw new SsoSsrfError(`IdP response exceeds the ${maxBytes} byte limit`);
    }
    chunks.push(chunk);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function resolvePinned(
  url: URL,
  needsResolution: boolean,
  resolver: HostResolver,
): Promise<string[] | undefined> {
  const hostname = url.hostname.replace(IPV6_BRACKET_RE, '');
  // Node never calls `lookup` for IP literals; checkIdpUrl already vetted them.
  if (net.isIP(hostname)) return undefined;
  const resolved = await resolveAddresses(hostname, resolver);
  return needsResolution ? assertPublicAddresses(hostname, resolved) : resolved;
}

/**
 * `openid-client` `customFetch` adapter. Assigned to a `Configuration`, it routes
 * discovery, JWKS, token and userinfo requests through `ssrfSafeFetch`.
 */
export const oidcSafeFetch: CustomFetch = (url, options) =>
  ssrfSafeFetch(url, {
    method: options.method,
    headers: options.headers,
    body: options.body,
    signal: options.signal,
  });

/**
 * Fetches an IdP URL (OIDC discovery, JWKS, token, userinfo, SAML metadata).
 *
 * - Each hop resolves the hostname once, rejects private or reserved addresses
 *   (shared `isPrivateIp`), and connects to the validated address only.
 * - Redirects are followed manually for GET/HEAD and every hop is revalidated, so
 *   a redirect to `169.254.169.254` is refused. Other methods get the 3xx back.
 * - One deadline covers the whole call, including the body, and the body is
 *   capped; the returned `Response` is fully buffered.
 */
export async function ssrfSafeFetch(
  rawUrl: string,
  init?: SsrfFetchInit,
  opts: SsrfSafeFetchOptions = {},
): Promise<Response> {
  const env = opts.env ?? process.env;
  const resolver = opts.resolver ?? defaultHostResolver;
  const timeoutMs = opts.timeoutMs ?? SSRF_FETCH_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? SSRF_FETCH_MAX_BYTES;
  const method = (init?.method ?? 'GET').toUpperCase();
  const canFollow = method === 'GET' || method === 'HEAD';
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = init?.signal
    ? AbortSignal.any([init.signal, deadline])
    : deadline;

  let currentUrl = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const { url, needsResolution } = checkIdpUrl(currentUrl, env);
    const pinned = await resolvePinned(url, needsResolution, resolver);
    const agent = new Agent({
      connect: {
        timeout: timeoutMs,
        ...(pinned ? { lookup: createPinnedLookup(pinned) } : {}),
      },
      headersTimeout: timeoutMs,
      bodyTimeout: timeoutMs,
    });
    try {
      const resp = await undiciFetch(url.toString(), {
        ...init,
        redirect: 'manual',
        signal,
        dispatcher: agent,
      });
      const location = resp.headers.get('location');
      if (resp.status >= 300 && resp.status < 400 && location && canFollow) {
        await resp.body?.cancel().catch(() => undefined);
        try {
          currentUrl = new URL(location, url).toString();
        } catch {
          throw new SsoSsrfError('IdP redirect has an invalid Location header');
        }
        continue;
      }
      const declared = Number(resp.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > maxBytes) {
        await resp.body?.cancel().catch(() => undefined);
        throw new SsoSsrfError(
          `IdP response exceeds the ${maxBytes} byte limit`,
        );
      }
      const bytes = await readCapped(resp.body, maxBytes);
      return new Response(NULL_BODY_STATUSES.has(resp.status) ? null : bytes, {
        status: resp.status,
        statusText: resp.statusText,
        headers: [...resp.headers.entries()],
      });
    } finally {
      await agent.close().catch(() => undefined);
    }
  }
  throw new SsoSsrfError('Too many HTTP redirects while fetching IdP URL');
}
