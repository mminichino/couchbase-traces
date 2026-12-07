import { parseConnStr } from '@couchbase-traces/common-utils/dist/couchbase/connstr';

type StoredCouchbaseConnection = {
  host: string;
  password?: string;
  tlsCaCertificate?: string;
};

type RequestedTarget = {
  host: string;
  password?: string;
  tlsCaCertificate?: string;
};

export type ResolvedTestCredentials =
  | { ok: true; password?: string; tlsCaCertificate?: string }
  | { ok: false; message: string };

export const TARGET_CHANGED_MESSAGE =
  'The host or certificate differs from the saved connection. Enter the password to test it.';

/** Order-insensitive, case-insensitive form of a connection string, or null if unparsable. */
function canonicalHost(host: string): string | null {
  try {
    const p = parseConnStr(host);
    return JSON.stringify({
      scheme: p.scheme,
      hosts: p.hosts.map(h => `${h.host.toLowerCase()}:${h.port ?? ''}`).sort(),
      params: Object.entries(p.params).sort(([a], [b]) => a.localeCompare(b)),
    });
  } catch {
    return null;
  }
}

const normalizePem = (pem: string | undefined): string =>
  (pem ?? '').replace(/\r\n/g, '\n').trim();

/** True when the requested host matches the stored connection's host. */
export function sameCouchbaseHost(requested: string, stored: string): boolean {
  const a = canonicalHost(requested);
  return a !== null && a === canonicalHost(stored);
}

/**
 * Decides which password and CA certificate a connection test may use.
 *
 * The stored password is only reused when the requested host matches the
 * stored host and the request either omits the CA or sends the stored one.
 * Otherwise the caller must supply a password; without one the test is refused
 * so a saved credential never goes to a host the user typed in.
 */
export function resolveTestCredentials(
  requested: RequestedTarget,
  stored: StoredCouchbaseConnection,
): ResolvedTestCredentials {
  const hostMatches = sameCouchbaseHost(requested.host, stored.host);
  const caMatches =
    requested.tlsCaCertificate === undefined ||
    normalizePem(requested.tlsCaCertificate) ===
      normalizePem(stored.tlsCaCertificate);
  const mayReuse = hostMatches && caMatches;

  if (requested.password === undefined && !mayReuse) {
    return { ok: false, message: TARGET_CHANGED_MESSAGE };
  }
  return {
    ok: true,
    password: requested.password ?? stored.password,
    tlsCaCertificate:
      requested.tlsCaCertificate ??
      (hostMatches ? stored.tlsCaCertificate : undefined),
  };
}
