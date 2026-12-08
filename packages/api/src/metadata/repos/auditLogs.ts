import type { AuditLogQuery } from '@couchbase-traces/common-utils/dist/rbac';
import { z } from 'zod';

import { ValidationError } from '@/metadata/errors';
import { newId } from '@/metadata/ids';
import { parseRows, type RepoDeps } from '@/metadata/repos/docs';
import {
  type AuditLogDoc,
  AuditLogDocSchema,
  type AuditLogInput,
  type IAuditLog,
  sanitizeAuditDetails,
  toAuditLog,
} from '@/metadata/schemas/auditLog';
import type { FindScalar } from '@/metadata/types';

const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;

type Cursor = { value: number; key: string };

export type AuditLogPage = {
  data: IAuditLog[];
  hasMore: boolean;
  /** Pass back as `cursor` for the next page; present only when `hasMore`. */
  nextCursor?: string;
};

function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify(c)).toString('base64url');
}

/** A cursor comes from the client, so a malformed one is a validation error. */
function decodeCursor(raw: string): Cursor {
  try {
    const v = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (typeof v?.value === 'number' && typeof v?.key === 'string') {
      return { value: v.value, key: v.key };
    }
  } catch {
    // Falls through to the error below.
  }
  throw new ValidationError('Invalid audit log cursor');
}

export class AuditLogRepository {
  private readonly now: () => Date;

  constructor(private readonly deps: RepoDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  private get kv() {
    return this.deps.kv;
  }

  async append(
    input: AuditLogInput,
    opts?: { ttlSeconds?: number },
  ): Promise<IAuditLog> {
    const nowDate = this.now();
    const id = newId(nowDate);
    const timestamp = input.timestamp ?? nowDate.getTime();
    const doc: AuditLogDoc = {
      timestamp,
      actorId: input.actorId ?? null,
      actorEmail: input.actorEmail ?? null,
      actorType: input.actorType,
      teamId: input.teamId ?? null,
      action: input.action,
      targetType: input.targetType ?? null,
      targetId: input.targetId ?? null,
      outcome: input.outcome,
      ip: input.ip ?? null,
      userAgent: input.userAgent ? input.userAgent.slice(0, 512) : null,
      details: sanitizeAuditDetails(input.details),
    };
    const ttlMs =
      opts?.ttlSeconds != null ? opts.ttlSeconds * 1000 : NINETY_DAYS_MS;
    const expiry = new Date(timestamp + ttlMs);
    await this.kv.insert('audit_logs', id, doc, { expiry });
    return toAuditLog(id, doc);
  }

  async query(q: AuditLogQuery): Promise<AuditLogPage> {
    const where: Record<string, FindScalar> = {};
    if (q.teamId) where.teamId = q.teamId;
    if (q.action) where.action = q.action;
    if (q.outcome) where.outcome = q.outcome;
    const after = q.cursor ? decodeCursor(q.cursor) : undefined;
    const emailSubstr = q.actorEmail?.trim();
    const limit = q.limit ?? 50;

    // Every filter runs in the store, and the page is a keyset read, so the
    // result no longer depends on how many newer rows exist (it used to be the
    // newest 1,000, filtered in memory).
    const rows = await this.deps.find.find<unknown>('audit_logs', {
      ...(Object.keys(where).length > 0 ? { where } : {}),
      present: ['timestamp'],
      ...(emailSubstr
        ? { contains: { field: 'actorEmail', value: emailSubstr } }
        : {}),
      ...(q.fromMs !== undefined || q.toMs !== undefined
        ? {
            range: [
              {
                field: 'timestamp',
                ...(q.fromMs !== undefined ? { gte: q.fromMs } : {}),
                ...(q.toMs !== undefined ? { lte: q.toMs } : {}),
              },
            ],
          }
        : {}),
      orderBy: [{ field: 'timestamp', dir: 'desc' }],
      keyset: { after },
      limit: limit + 1,
    });

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const data = parseRows(AuditLogDocSchema, 'audit_logs', page, toAuditLog);
    // The cursor is the last row of the page as the store returned it. Rows
    // that failed to parse are dropped from `data` but still advance it.
    const last = page[page.length - 1];
    const lastTimestamp = last
      ? z.object({ timestamp: z.number() }).safeParse(last.value)
      : undefined;
    return {
      data,
      hasMore,
      ...(hasMore && last && lastTimestamp?.success
        ? {
            nextCursor: encodeCursor({
              value: lastTimestamp.data.timestamp,
              key: last.key,
            }),
          }
        : {}),
    };
  }
}
