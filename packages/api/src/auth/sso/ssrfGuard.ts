import dns from 'node:dns/promises';
import net from 'node:net';

import { IPV6_BRACKET_RE, isPrivateIp } from '@/utils/validators';

export class SsoSsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsoSsrfError';
  }
}

type Env = Record<string, string | undefined>;

/** Resolves a hostname to every address it currently maps to. */
export type HostResolver = (hostname: string) => Promise<string[]>;

export const defaultHostResolver: HostResolver = async hostname =>
  (await dns.lookup(hostname, { all: true })).map(r => r.address);

export function isInternalIdpAllowed(env: Env = process.env): boolean {
  return env.CBT_SSO_ALLOW_INTERNAL_IDP === 'true';
}

/** Fail-closed wrapper over the shared `isPrivateIp`: anything unparsable is blocked. */
export function isPrivateOrReservedIp(ip: string): boolean {
  return net.isIP(ip) === 0 || isPrivateIp(ip);
}

/**
 * Synchronous half of the IdP URL check: protocol, embedded credentials, and
 * internal hostnames or IP literals. Returns the parsed URL and whether the
 * caller still has to resolve and validate the hostname's addresses.
 */
export function checkIdpUrl(
  rawUrl: string,
  env: Env = process.env,
): { url: URL; needsResolution: boolean } {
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
    return { url: parsed, needsResolution: false };
  }

  if (parsed.protocol !== 'https:') {
    throw new SsoSsrfError(
      'IdP URL must use https: unless CBT_SSO_ALLOW_INTERNAL_IDP=true is set',
    );
  }

  const hostname = parsed.hostname.replace(IPV6_BRACKET_RE, '');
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
    return { url: parsed, needsResolution: false };
  }

  return { url: parsed, needsResolution: true };
}

/** Throws unless every address is public; returns the addresses unchanged. */
export function assertPublicAddresses(
  hostname: string,
  addresses: string[],
): string[] {
  if (addresses.length === 0) {
    throw new SsoSsrfError(
      `No DNS records found for IdP hostname "${hostname}"`,
    );
  }
  for (const address of addresses) {
    if (isPrivateOrReservedIp(address)) {
      throw new SsoSsrfError(
        `Blocked IdP hostname "${hostname}" resolving to private/reserved IP ${address}`,
      );
    }
  }
  return addresses;
}

/** Resolves a hostname once; no address validation. */
export async function resolveAddresses(
  hostname: string,
  resolver: HostResolver = defaultHostResolver,
): Promise<string[]> {
  let addresses: string[];
  try {
    addresses = await resolver(hostname);
  } catch {
    throw new SsoSsrfError(`Unable to resolve IdP hostname "${hostname}"`);
  }
  if (addresses.length === 0) {
    throw new SsoSsrfError(
      `No DNS records found for IdP hostname "${hostname}"`,
    );
  }
  return addresses;
}

/** Resolves a hostname once and rejects it if any address is private or reserved. */
export async function resolvePublicAddresses(
  hostname: string,
  resolver: HostResolver = defaultHostResolver,
): Promise<string[]> {
  return assertPublicAddresses(
    hostname,
    await resolveAddresses(hostname, resolver),
  );
}

/**
 * Validates that an IdP endpoint URL uses HTTP(S) and does not point to a
 * loopback, private, link-local, or cloud-metadata address unless
 * `CBT_SSO_ALLOW_INTERNAL_IDP=true` is explicitly configured.
 *
 * This is an early check for clear error messages. The connection itself is
 * made by `ssrfSafeFetch`, which resolves again and pins the address it
 * validated, so this check alone is not a defence against DNS rebinding.
 */
export async function assertSafeIdpUrl(
  rawUrl: string,
  env: Env = process.env,
  resolver: HostResolver = defaultHostResolver,
): Promise<URL> {
  const { url, needsResolution } = checkIdpUrl(rawUrl, env);
  if (needsResolution) {
    await resolvePublicAddresses(
      url.hostname.replace(IPV6_BRACKET_RE, ''),
      resolver,
    );
  }
  return url;
}
