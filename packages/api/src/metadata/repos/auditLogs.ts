import type { AuditLogQuery } from '@couchbase-traces/common-utils/dist/rbac';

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
import { FIND_LIMIT_MAX, type FindScalar } from '@/metadata/types';

const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;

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

  async query(
    q: AuditLogQuery,
  ): Promise<{ data: IAuditLog[]; hasMore: boolean }> {
    const where: Record<string, FindScalar> = {};
    if (q.teamId) where.teamId = q.teamId;
    if (q.action) where.action = q.action;
    if (q.outcome) where.outcome = q.outcome;

    const rows = await this.deps.find.find<unknown>('audit_logs', {
      ...(Object.keys(where).length > 0 ? { where } : {}),
      ...(q.teamId ? {} : { present: ['timestamp'] }),
      orderBy: [{ field: 'timestamp', dir: 'desc' }],
      limit: FIND_LIMIT_MAX,
    });

    const parsed = parseRows(AuditLogDocSchema, 'audit_logs', rows, toAuditLog);
    const emailSubstr = q.actorEmail?.trim().toLowerCase();

    const filtered = parsed.filter(item => {
      if (q.fromMs !== undefined && item.timestamp < q.fromMs) return false;
      if (q.toMs !== undefined && item.timestamp > q.toMs) return false;
      if (emailSubstr) {
        const candidate = (item.actorEmail ?? '').toLowerCase();
        if (!candidate.includes(emailSubstr)) return false;
      }
      return true;
    });

    const start = q.offset ?? 0;
    const limit = q.limit ?? 50;
    const slice = filtered.slice(start, start + limit + 1);
    const hasMore = slice.length > limit;
    return {
      data: hasMore ? slice.slice(0, limit) : slice,
      hasMore,
    };
  }
}
