import {
  type AuditActorType,
  AuditActorTypeSchema,
  type AuditLogEntry,
  type AuditOutcome,
  AuditOutcomeSchema,
} from '@couchbase-traces/common-utils/dist/rbac';
import { z } from 'zod';

import type { Id } from '@/metadata/ids';

export const AuditLogDocSchema = z.object({
  timestamp: z.number(),
  actorId: z.string().nullable().default(null),
  actorEmail: z.string().nullable().default(null),
  actorType: AuditActorTypeSchema,
  teamId: z.string().nullable().default(null),
  action: z.string().min(1).max(128),
  targetType: z.string().nullable().default(null),
  targetId: z.string().nullable().default(null),
  outcome: AuditOutcomeSchema,
  ip: z.string().nullable().default(null),
  userAgent: z.string().max(512).nullable().default(null),
  details: z.record(z.string(), z.unknown()).default({}),
});

export type AuditLogDoc = z.infer<typeof AuditLogDocSchema>;

export interface IAuditLog extends AuditLogEntry {
  _id: Id;
}

export interface AuditLogInput {
  timestamp?: number;
  actorId?: string | null;
  actorEmail?: string | null;
  actorType: AuditActorType;
  teamId?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  outcome: AuditOutcome;
  ip?: string | null;
  userAgent?: string | null;
  details?: Record<string, unknown>;
}

const SENSITIVE_KEY_PATTERN =
  /(?:password|secret|token|api_?key|access_?key|authorization|cookie|hash|credential|private_?key)$/i;

export function sanitizeAuditDetails(
  input: Record<string, unknown> | undefined,
  depth = 0,
): Record<string, unknown> {
  if (!input || depth > 4) return {};
  const out = new Map<string, unknown>();
  for (const [k, v] of Object.entries(input)) {
    if (SENSITIVE_KEY_PATTERN.test(k) || k === 'key') {
      out.set(k, '[REDACTED]');
      continue;
    }
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      const nestedEntries = Object.entries(v);
      out.set(
        k,
        sanitizeAuditDetails(Object.fromEntries(nestedEntries), depth + 1),
      );
    } else if (Array.isArray(v)) {
      out.set(
        k,
        v
          .slice(0, 50)
          .map(item =>
            item !== null && typeof item === 'object' && !Array.isArray(item)
              ? sanitizeAuditDetails(
                  Object.fromEntries(Object.entries(item)),
                  depth + 1,
                )
              : item,
          ),
      );
    } else if (typeof v === 'string' && v.length > 512) {
      out.set(k, `${v.slice(0, 512)}...`);
    } else {
      out.set(k, v);
    }
  }
  return Object.fromEntries(out);
}

export function toAuditLog(id: Id, doc: AuditLogDoc): IAuditLog {
  return {
    _id: id,
    id,
    timestamp: doc.timestamp,
    actorId: doc.actorId,
    actorEmail: doc.actorEmail,
    actorType: doc.actorType,
    teamId: doc.teamId,
    action: doc.action,
    targetType: doc.targetType,
    targetId: doc.targetId,
    outcome: doc.outcome,
    ip: doc.ip,
    userAgent: doc.userAgent,
    details: doc.details,
  };
}
