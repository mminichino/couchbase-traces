import { createHash } from 'node:crypto';

import type { CacheItem, CacheProvider } from '@node-saml/node-saml';
import { z } from 'zod';

import { CasConflictError, DuplicateKeyError } from '@/metadata/errors';
import type { MetaKv } from '@/metadata/types';

import {
  consumeSystemEphemeralDoc,
  generateRandomTokenUrlSafe,
} from './stateStore';

export const SAML_REQUEST_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const SAML_MIN_REPLAY_TTL_MS = 10 * 60 * 1000; // minimum 10 minutes

const SamlCacheDocSchema = z.object({
  value: z.string(),
  createdAtMs: z.number().int(),
  expiresAtMs: z.number().int(),
});

const SamlRelayStateDocSchema = z.object({
  providerId: z.string().min(1),
  returnTo: z.string(),
  createdAtMs: z.number().int(),
  expiresAtMs: z.number().int(),
});

export type SamlRelayStateDoc = z.infer<typeof SamlRelayStateDocSchema>;

export function samlRequestCacheKey(providerId: string, reqId: string): string {
  const digest = createHash('sha256').update(reqId).digest('hex');
  return `saml_req::${providerId}::${digest}`;
}

export function samlReplayCacheKey(
  providerId: string,
  assertionKey: string,
): string {
  const digest = createHash('sha256').update(assertionKey).digest('hex');
  return `saml_jti::${providerId}::${digest}`;
}

export function samlRelayStateKey(rawRelayState: string): string {
  const digest = createHash('sha256').update(rawRelayState).digest('hex');
  return `saml_relay::${digest}`;
}

/**
 * Couchbase `cbt_meta.app.system` implementation of `@node-saml/node-saml` `CacheProvider`.
 * - Request IDs (`InResponseTo`) are stored with TTL and consumed atomically via CAS (`consumeAsync`).
 * - Assertion IDs (`rejectReplayedAssertions`) are recorded atomically via `kv.insert` (`saveIfAbsentAsync`)
 *   with Couchbase document expiry so replays across any API replica fail closed.
 */
export class CouchbaseSamlCacheProvider implements CacheProvider {
  constructor(
    private readonly kv: MetaKv,
    private readonly providerId: string,
    private readonly requestTtlMs = SAML_REQUEST_TTL_MS,
    private readonly nowFn: () => number = Date.now,
  ) {}

  async saveAsync(key: string, value: string): Promise<CacheItem | null> {
    if (!key) return null;
    const nowMs = this.nowFn();
    const expiresAtMs = nowMs + this.requestTtlMs;
    const doc = { value, createdAtMs: nowMs, expiresAtMs };
    await this.kv.upsert(
      'system',
      samlRequestCacheKey(this.providerId, key),
      doc,
      {
        expiry: new Date(expiresAtMs),
      },
    );
    return { value, createdAt: nowMs };
  }

  async getAsync(key: string): Promise<string | null> {
    if (!key) return null;
    const got = await this.kv.get<unknown>(
      'system',
      samlRequestCacheKey(this.providerId, key),
    );
    if (!got) return null;
    const parsed = SamlCacheDocSchema.safeParse(got.value);
    if (!parsed.success) return null;
    if (parsed.data.expiresAtMs <= this.nowFn()) return null;
    return parsed.data.value;
  }

  async removeAsync(key: string | null): Promise<string | null> {
    if (!key) return null;
    const kvKey = samlRequestCacheKey(this.providerId, key);
    await this.kv.remove('system', kvKey);
    return key;
  }

  async consumeAsync(key: string): Promise<string | null> {
    if (!key) return null;
    const kvKey = samlRequestCacheKey(this.providerId, key);
    const got = await this.kv.get<unknown>('system', kvKey);
    if (!got) return null;
    try {
      const removed = await this.kv.remove('system', kvKey, { cas: got.cas });
      if (!removed) return null;
    } catch (err) {
      if (err instanceof CasConflictError) return null;
      throw err;
    }
    const parsed = SamlCacheDocSchema.safeParse(got.value);
    if (!parsed.success) return null;
    if (parsed.data.expiresAtMs <= this.nowFn()) return null;
    return parsed.data.value;
  }

  async saveIfAbsentAsync(
    key: string,
    value: string,
    expiresAtMs: number,
  ): Promise<boolean> {
    if (!key) return false;
    const nowMs = this.nowFn();
    const effectiveExpiresAtMs = Math.max(
      expiresAtMs,
      nowMs + SAML_MIN_REPLAY_TTL_MS,
    );
    const kvKey = samlReplayCacheKey(this.providerId, key);
    const doc = {
      value,
      createdAtMs: nowMs,
      expiresAtMs: effectiveExpiresAtMs,
    };

    try {
      await this.kv.insert('system', kvKey, doc, {
        expiry: new Date(effectiveExpiresAtMs),
      });
      return true;
    } catch (err) {
      if (!(err instanceof DuplicateKeyError)) {
        throw err;
      }
      const existing = await this.kv.get<unknown>('system', kvKey);
      if (!existing) return false;
      const parsed = SamlCacheDocSchema.safeParse(existing.value);
      if (parsed.success && parsed.data.expiresAtMs <= nowMs) {
        try {
          await this.kv.replace('system', kvKey, doc, {
            cas: existing.cas,
            expiry: new Date(effectiveExpiresAtMs),
          });
          return true;
        } catch (casErr) {
          if (casErr instanceof CasConflictError) return false;
          throw casErr;
        }
      }
      return false;
    }
  }
}

export async function createSamlRelayState(
  kv: MetaKv,
  input: {
    providerId: string;
    returnTo: string;
    nowMs?: number;
  },
): Promise<string> {
  const token = generateRandomTokenUrlSafe(24);
  const nowMs = input.nowMs ?? Date.now();
  const expiresAtMs = nowMs + SAML_REQUEST_TTL_MS;
  const doc: SamlRelayStateDoc = {
    providerId: input.providerId,
    returnTo: input.returnTo,
    createdAtMs: nowMs,
    expiresAtMs,
  };
  await kv.insert('system', samlRelayStateKey(token), doc, {
    expiry: new Date(expiresAtMs),
  });
  return token;
}

export async function consumeSamlRelayState(
  kv: MetaKv,
  rawToken: string | undefined,
  expectedProviderId: string,
  nowMs = Date.now(),
): Promise<SamlRelayStateDoc | null> {
  if (!rawToken || rawToken.length > 512) return null;
  const relayDoc = await consumeSystemEphemeralDoc(
    kv,
    samlRelayStateKey(rawToken),
    SamlRelayStateDocSchema,
  );
  if (!relayDoc) return null;
  if (relayDoc.providerId !== expectedProviderId) return null;
  if (relayDoc.expiresAtMs <= nowMs) return null;
  return relayDoc;
}
