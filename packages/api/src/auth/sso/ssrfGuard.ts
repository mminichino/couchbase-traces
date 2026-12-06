import dns from 'node:dns/promises';
import net from 'node:net';

export class SsoSsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsoSsrfError';
  }
}

export function isInternalIdpAllowed(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.CBT_SSO_ALLOW_INTERNAL_IDP === 'true';
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.toLowerCase().replace(/^::ffff:/, '');
  const version = net.isIP(normalized);
  if (version === 4) {
    const octets = normalized.split('.').map(Number);
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local & cloud metadata 169.254.169.254
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (version === 6) {
    if (
      normalized === '::' ||
      normalized === '::1' ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') ||
      normalized.startsWith('fea') ||
      normalized.startsWith('feb')
    ) {
      return true;
    }
    return false;
  }
  return true;
}

/**
 * Validates that an IdP endpoint URL uses HTTP(S) and does not point to a
 * loopback, private, link-local, or cloud-metadata address unless
 * `CBT_SSO_ALLOW_INTERNAL_IDP=true` is explicitly configured.
 */
export async function assertSafeIdpUrl(
  rawUrl: string,
  env: Record<string, string | undefined> = process.env,
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsoSsrfError(`Invalid IdP URL: ${rawUrl}`);
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new SsoSsrfError(
      `Unsupported IdP URL protocol "${parsed.protocol}" (expected https: or http:)`,
    );
  }

  if (parsed.username || parsed.password) {
    throw new SsoSsrfError('IdP URL must not embed credentials');
  }

  if (isInternalIdpAllowed(env)) {
    return parsed;
  }

  if (parsed.protocol !== 'https:') {
    throw new SsoSsrfError(
      'IdP URL must use https: unless CBT_SSO_ALLOW_INTERNAL_IDP=true is set',
    );
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.internal')
  ) {
    throw new SsoSsrfError(
      `Blocked internal IdP hostname "${hostname}" (set CBT_SSO_ALLOW_INTERNAL_IDP=true for private IdPs)`,
    );
  }

  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new SsoSsrfError(
        `Blocked private/reserved IdP IP "${hostname}" (set CBT_SSO_ALLOW_INTERNAL_IDP=true for private IdPs)`,
      );
    }
    return parsed;
  }

  let records: Array<{ address: string }>;
  try {
    records = await dns.lookup(hostname, { all: true });
  } catch {
    throw new SsoSsrfError(`Unable to resolve IdP hostname "${hostname}"`);
  }

  if (records.length === 0) {
    throw new SsoSsrfError(
      `No DNS records found for IdP hostname "${hostname}"`,
    );
  }

  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new SsoSsrfError(
        `Blocked IdP hostname "${hostname}" resolving to private/reserved IP ${rec.address}`,
      );
    }
  }

  return parsed;
}

export async function ssrfSafeFetch(
  rawUrl: string,
  init?: RequestInit,
): Promise<Response> {
  let currentUrl = rawUrl;
  for (let hop = 0; hop < 4; hop++) {
    const safeUrl = await assertSafeIdpUrl(currentUrl);
    const resp = await fetch(safeUrl.toString(), {
      ...init,
      redirect: 'manual',
      signal: init?.signal ?? AbortSignal.timeout(10_000),
    });
    if (
      resp.status >= 300 &&
      resp.status < 400 &&
      resp.headers.get('location')
    ) {
      const nextLoc = resp.headers.get('location')!;
      currentUrl = new URL(nextLoc, safeUrl).toString();
      continue;
    }
    return resp;
  }
  throw new SsoSsrfError('Too many HTTP redirects while fetching IdP URL');
}
