import type { AuditOutcome } from '@couchbase-traces/common-utils/dist/rbac';
import type { Request } from 'express';

import { getMetadataStore, metadataReadiness } from '@/metadata';
import {
  type AuditLogInput,
  sanitizeAuditDetails,
} from '@/metadata/schemas/auditLog';
import logger from '@/utils/logger';

function resolveAuditTtlSeconds(): number | undefined {
  const raw = process.env.CBT_AUDIT_RETENTION_DAYS;
  if (!raw) return undefined;
  const days = Number(raw);
  if (!Number.isFinite(days) || days <= 0) return undefined;
  return Math.round(days * 24 * 60 * 60);
}

/**
 * Emits a structured security audit event (`cbt.audit = true`) and persists it
 * to `cbt_meta._default.audit_logs` with TTL retention (`CBT_AUDIT_RETENTION_DAYS`,
 * default 90 days). Sensitive fields in `details` are redacted before logging
 * and before persistence.
 */
export async function recordAudit(input: AuditLogInput): Promise<void> {
  const sanitizedDetails = sanitizeAuditDetails(input.details);

  logger.info(
    {
      'cbt.audit': true,
      action: input.action,
      outcome: input.outcome,
      actorId: input.actorId ?? null,
      actorEmail: input.actorEmail ?? null,
      actorType: input.actorType,
      teamId: input.teamId ?? null,
      targetType: input.targetType ?? null,
      targetId: input.targetId ?? null,
      ip: input.ip ?? null,
      userAgent: input.userAgent ?? null,
      details: sanitizedDetails,
    },
    `Audit event: ${input.action}`,
  );

  if (metadataReadiness().state === 'disabled') {
    return;
  }

  try {
    await getMetadataStore().auditLogs.append(
      {
        ...input,
        details: sanitizedDetails,
      },
      { ttlSeconds: resolveAuditTtlSeconds() },
    );
  } catch (err) {
    logger.error(
      { err, action: input.action, actorId: input.actorId },
      'Failed to persist audit log entry',
    );
  }
}

export function extractRequestActor(req: Request): {
  actorId: string | null;
  actorEmail: string | null;
  actorType: AuditLogInput['actorType'];
  teamId: string | null;
  ip: string | null;
  userAgent: string | null;
} {
  const user = req.user;
  const actorType: AuditLogInput['actorType'] = !user
    ? 'anonymous'
    : user.isVirtual
      ? 'org_key'
      : 'user';

  return {
    actorId: user?._id ?? null,
    actorEmail: user?.email ?? null,
    actorType,
    teamId: user?.team ?? null,
    ip: req.ip ?? null,
    userAgent: req.get('user-agent') ?? null,
  };
}

export async function recordAuditFromRequest(
  req: Request,
  event: Omit<
    AuditLogInput,
    'actorId' | 'actorEmail' | 'actorType' | 'ip' | 'userAgent' | 'outcome'
  > & {
    actorId?: string | null;
    actorEmail?: string | null;
    actorType?: AuditLogInput['actorType'];
    outcome?: AuditOutcome;
  },
): Promise<void> {
  const base = extractRequestActor(req);
  await recordAudit({
    action: event.action,
    outcome: event.outcome ?? 'allow',
    actorId: event.actorId !== undefined ? event.actorId : base.actorId,
    actorEmail:
      event.actorEmail !== undefined ? event.actorEmail : base.actorEmail,
    actorType: event.actorType ?? base.actorType,
    teamId: event.teamId !== undefined ? event.teamId : base.teamId,
    targetType: event.targetType ?? null,
    targetId: event.targetId ?? null,
    ip: base.ip,
    userAgent: base.userAgent,
    details: event.details,
  });
}
