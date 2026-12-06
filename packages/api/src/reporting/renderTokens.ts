import crypto from 'node:crypto';

import { z } from 'zod';

import { getMetadataStore } from '@/metadata';
import { CasConflictError } from '@/metadata/errors';
import type { MetaKv } from '@/metadata/types';

import { getReportingConfig } from './config';

export const RENDER_TOKEN_KEY_PREFIX = 'render_tok::';

export const RenderTokenDocSchema = z.object({
  type: z.literal('render_token'),
  jobId: z.string().min(1),
  userId: z.string().min(1),
  teamId: z.string().min(1),
  dashboardId: z.string().min(1),
  createdAt: z.string(),
  expiresAt: z.string(),
});

export type RenderTokenDoc = z.infer<typeof RenderTokenDocSchema>;

export function hashRenderToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function renderTokenStorageKey(rawToken: string): string {
  return `${RENDER_TOKEN_KEY_PREFIX}${hashRenderToken(rawToken)}`;
}

/**
 * Mints a short-lived (default 120s), single-use render token stored by SHA-256
 * digest in `cbt_meta.app.system`. Only the digest is stored at rest.
 */
export async function mintRenderToken(
  params: {
    jobId: string;
    userId: string;
    teamId: string;
    dashboardId: string;
    ttlSeconds?: number;
    now?: Date;
  },
  kv: MetaKv = getMetadataStore().kv,
): Promise<{ token: string; expiresAt: string }> {
  const cfg = getReportingConfig();
  const ttlSeconds = Math.max(
    1,
    Math.min(params.ttlSeconds ?? cfg.renderTokenTtlSeconds, 300),
  );
  const now = params.now ?? new Date();
  const expiry = new Date(now.getTime() + ttlSeconds * 1000);
  const token = crypto.randomBytes(32).toString('base64url');
  const doc: RenderTokenDoc = RenderTokenDocSchema.parse({
    type: 'render_token',
    jobId: params.jobId,
    userId: params.userId,
    teamId: params.teamId,
    dashboardId: params.dashboardId,
    createdAt: now.toISOString(),
    expiresAt: expiry.toISOString(),
  });

  await kv.insert('system', renderTokenStorageKey(token), doc, { expiry });
  return { token, expiresAt: doc.expiresAt };
}

/**
 * Atomically consumes a single-use render token via CAS `remove`.
 * Returns `null` if the token is malformed, unknown, expired, or replayed.
 */
export async function consumeRenderToken(
  rawToken: string,
  opts?: { kv?: MetaKv; now?: Date },
): Promise<RenderTokenDoc | null> {
  if (
    typeof rawToken !== 'string' ||
    rawToken.length < 16 ||
    rawToken.length > 256
  ) {
    return null;
  }
  const kv = opts?.kv ?? getMetadataStore().kv;
  const nowMs = (opts?.now ?? new Date()).getTime();
  const key = renderTokenStorageKey(rawToken);
  const existing = await kv.get<unknown>('system', key);
  if (!existing) {
    return null;
  }

  const parsed = RenderTokenDocSchema.safeParse(existing.value);
  if (!parsed.success) {
    await kv.remove('system', key).catch(() => false);
    return null;
  }

  const expiresMs = Date.parse(parsed.data.expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    await kv.remove('system', key, { cas: existing.cas }).catch(() => false);
    return null;
  }

  try {
    const removed = await kv.remove('system', key, { cas: existing.cas });
    if (!removed) return null;
    return parsed.data;
  } catch (err) {
    if (err instanceof CasConflictError) {
      return null;
    }
    throw err;
  }
}
