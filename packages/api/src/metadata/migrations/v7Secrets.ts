import { CasConflictError } from '@/metadata/errors';
import { pageCollection } from '@/metadata/migrations/paging';
import type { MetadataStore } from '@/metadata/types';
import {
  isSecretEncryptionActive,
  isUnencryptedSecret,
  sealSecret,
} from '@/utils/secretEnvelope';

type Doc = Record<string, unknown>;

/** Secret-bearing fields per collection, as dotted paths into the document. */
export const SECRET_FIELD_PATHS: Record<
  'connections' | 'webhooks' | 'auth_providers',
  readonly string[]
> = {
  connections: ['password', 'tlsCaCertificate', 'monitorPassword'],
  webhooks: ['secret', 'previousSecret'],
  auth_providers: [
    'oidc.clientSecretCiphertext',
    'oidc.privateKeyJwtCiphertext',
    'saml.spSigningKeyCiphertext',
    'saml.spSecondarySigningKeyCiphertext',
  ],
};

/** Collections the sweep covers, with a field every real document carries. */
const SWEEP_TARGETS = [
  {
    collection: 'connections',
    present: 'team',
    paths: SECRET_FIELD_PATHS.connections,
  },
  {
    collection: 'webhooks',
    present: 'team',
    paths: SECRET_FIELD_PATHS.webhooks,
  },
  {
    collection: 'auth_providers',
    present: 'order',
    paths: SECRET_FIELD_PATHS.auth_providers,
  },
] as const;

const isDoc = (value: unknown): value is Doc =>
  value != null && typeof value === 'object';

function getPath(doc: Doc, path: string): unknown {
  let cur: unknown = doc;
  for (const part of path.split('.')) {
    if (!isDoc(cur)) return undefined;
    cur = Reflect.get(cur, part);
  }
  return cur;
}

function setPath(doc: Doc, path: string, value: string): void {
  const parts = path.split('.');
  const leaf = parts.pop();
  if (leaf === undefined) return;
  let cur: unknown = doc;
  for (const part of parts) {
    if (!isDoc(cur)) return;
    cur = Reflect.get(cur, part);
  }
  if (isDoc(cur)) Reflect.set(cur, leaf, value);
}

function needsSealing(doc: Doc, paths: readonly string[]): boolean {
  return paths.some(path => isUnencryptedSecret(getPath(doc, path)));
}

/**
 * Seals every plain-text or `v1:none:` secret in one document, in place.
 * Returns how many fields changed.
 */
async function sealDoc(doc: Doc, paths: readonly string[]): Promise<number> {
  let changed = 0;
  for (const path of paths) {
    const value = getPath(doc, path);
    if (!isUnencryptedSecret(value)) continue;
    setPath(doc, path, (await sealSecret(value)) as string);
    changed += 1;
  }
  return changed;
}

/**
 * C3: re-encrypts every connection, webhook and SSO secret that is still
 * plain text or a `v1:none:` pseudo-envelope. Idempotent, so it serves both
 * as the v7 migration and as the every-startup sweep that catches secrets
 * written while no key was configured. The caller guarantees a key is set.
 *
 * Each document is replaced with its CAS, so a concurrent writer (or another
 * pod running the same sweep) wins and the next startup picks up any miss.
 */
export async function reencryptStoredSecrets(
  store: Pick<MetadataStore, 'kv' | 'find'>,
): Promise<{ scanned: number; fieldsEncrypted: number; docsUpdated: number }> {
  const stats = { scanned: 0, fieldsEncrypted: 0, docsUpdated: 0 };
  // Without a key the only available "encryption" is the `v1:none:` wrapper,
  // which would just relabel plain text. Leave rows for the sweep that runs
  // once a key is configured.
  if (!isSecretEncryptionActive()) return stats;
  for (const { collection: c, paths, present } of SWEEP_TARGETS) {
    for await (const page of pageCollection<Doc>(store.find, c, {
      present: [present],
    })) {
      for (const row of page) {
        stats.scanned += 1;
        if (!needsSealing(row.value, paths)) continue;
        const current = await store.kv.get<Doc>(c, row.key);
        if (!current) continue;
        const fresh = structuredClone(current.value);
        const freshChanged = await sealDoc(fresh, paths);
        if (freshChanged === 0) continue;
        try {
          await store.kv.replace(c, row.key, fresh, {
            cas: current.cas,
            preserveExpiry: true,
          });
          stats.fieldsEncrypted += freshChanged;
          stats.docsUpdated += 1;
        } catch (err) {
          if (!(err instanceof CasConflictError)) throw err;
        }
      }
    }
  }
  return stats;
}
