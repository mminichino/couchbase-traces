import { createHash, randomBytes } from 'node:crypto';

import { z } from 'zod';

import { CasConflictError } from '@/metadata/errors';
import type { MetaKv } from '@/metadata/types';

export const OIDC_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes

const OidcStateDocSchema = z.object({
  providerId: z.string().min(1),
  codeVerifier: z.string().min(1),
  nonce: z.string().min(1),
  redirectUri: z.string().url(),
  returnTo: z.string(),
  createdAtMs: z.number().int(),
  expiresAtMs: z.number().int(),
});

export type OidcStateDoc = z.infer<typeof OidcStateDocSchema>;

export function oidcStateKey(rawState: string): string {
  const digest = createHash('sha256').update(rawState).digest('hex');
  return `oidc_state::${digest}`;
}

export function generateRandomTokenUrlSafe(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export async function createOidcAuthState(
  kv: MetaKv,
  input: {
    providerId: string;
    codeVerifier: string;
    nonce: string;
    redirectUri: string;
    returnTo: string;
    nowMs?: number;
  },
): Promise<string> {
  const rawState = generateRandomTokenUrlSafe(32);
  const nowMs = input.nowMs ?? Date.now();
  const expiresAtMs = nowMs + OIDC_STATE_TTL_MS;
  const doc: OidcStateDoc = {
    providerId: input.providerId,
    codeVerifier: input.codeVerifier,
    nonce: input.nonce,
    redirectUri: input.redirectUri,
    returnTo: input.returnTo,
    createdAtMs: nowMs,
    expiresAtMs,
  };
  await kv.insert('system', oidcStateKey(rawState), doc, {
    expiry: new Date(expiresAtMs),
  });
  return rawState;
}

/**
 * Atomically reads and deletes an OIDC transaction state document using CAS
 * so concurrent or replayed callbacks with the same `state` fail closed.
 */
export async function consumeSystemEphemeralDoc<T>(
  kv: MetaKv,
  key: string,
  schema: z.ZodType<T>,
): Promise<T | null> {
  const got = await kv.get<unknown>('system', key);
  if (!got) return null;

  try {
    const removed = await kv.remove('system', key, { cas: got.cas });
    if (!removed) return null;
  } catch (err) {
    if (err instanceof CasConflictError) return null;
    throw err;
  }

  const parsed = schema.safeParse(got.value);
  return parsed.success ? parsed.data : null;
}

export async function consumeOidcAuthState(
  kv: MetaKv,
  rawState: string,
  expectedProviderId: string,
  nowMs = Date.now(),
): Promise<OidcStateDoc | null> {
  if (!rawState || rawState.length > 512) return null;
  const stateDoc = await consumeSystemEphemeralDoc(
    kv,
    oidcStateKey(rawState),
    OidcStateDocSchema,
  );
  if (!stateDoc) return null;
  if (stateDoc.providerId !== expectedProviderId) return null;
  if (stateDoc.expiresAtMs <= nowMs) return null;

  return stateDoc;
}
