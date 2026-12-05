import { CouchbaseQueryError } from '@couchbase-traces/common-utils/dist/couchbase/errors';
import {
  canManageTeam,
  type EffectivePrivileges,
} from '@couchbase-traces/common-utils/dist/rbac';
import {
  type CreateReportRequest,
  CreateReportRequestSchema,
  EXPORT_TRUNCATED_HEADER,
} from '@couchbase-traces/common-utils/dist/reporting/types';
import express from 'express';

import { getMetadataStore } from '@/metadata';
import { toReportJobSummary } from '@/metadata/repos/reportJobs';
import type { ReportJobDocument } from '@/metadata/schemas/reportJob';
import type { MetadataStore } from '@/metadata/types';
import { getNonNullUserWithTeam } from '@/middleware/auth';
import { resolveRequestEffectivePrivileges } from '@/rbac/resolve';

import { getReportingConfig } from './config';
import { streamCompletedReportJob } from './downloadStream';
import { executeSyncOrQueueExport } from './executor';
import { wakeReportRunner } from './jobRunner';
import { canAccessReportJob, ReportAccessError } from './privileges';

const router = express.Router();

type ResolvedActor = {
  teamId: string;
  userId: string;
  email?: string;
  name?: string;
};

function resolveActorFromRequest(req: express.Request): ResolvedActor {
  const { teamId, userId } = getNonNullUserWithTeam(req);
  return {
    teamId: String(teamId),
    userId: String(userId ?? req.user?._id ?? 'api-key'),
    email: req.user?.email,
    name: req.user?.name ?? undefined,
  };
}

async function parseCreateReportContext(
  req: express.Request,
  res: express.Response,
): Promise<{
  actor: ResolvedActor;
  eff: EffectivePrivileges;
  request: CreateReportRequest;
} | null> {
  const actor = resolveActorFromRequest(req);
  const eff = await resolveRequestEffectivePrivileges(req);
  if (!eff) {
    res.status(403).json({ message: 'Forbidden' });
    return null;
  }
  const parsed = CreateReportRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues.map(i => i.message).join('; '),
    });
    return null;
  }
  return { actor, eff, request: parsed.data };
}

async function loadAuthorizedJob(
  req: express.Request,
  res: express.Response,
): Promise<{
  actor: ResolvedActor;
  store: MetadataStore;
  job: ReportJobDocument;
} | null> {
  const actor = resolveActorFromRequest(req);
  const eff = await resolveRequestEffectivePrivileges(req);
  if (!eff) {
    res.status(403).json({ message: 'Forbidden' });
    return null;
  }
  const store = getMetadataStore();
  const job = await store.reportJobs.get(actor.teamId, req.params.id);
  if (!job) {
    res.status(404).json({ message: 'Report job not found' });
    return null;
  }
  if (!canAccessReportJob(actor.userId, eff, job)) {
    res.status(403).json({ message: 'Forbidden' });
    return null;
  }
  return { actor, store, job };
}

function sendReportError(
  res: express.Response,
  err: unknown,
  next: express.NextFunction,
) {
  if (err instanceof ReportAccessError) {
    return res.status(err.statusCode).json({
      error: err.statusCode === 403 ? 'FORBIDDEN' : 'REPORT_ERROR',
      message: err.message,
    });
  }
  if (err instanceof CouchbaseQueryError) {
    return res.status(err.httpStatus).json({
      error: err.code,
      message: err.message,
    });
  }
  return next(err);
}

router.get('/config', (_req, res) => {
  const cfg = getReportingConfig();
  res.json({
    retentionDays: cfg.retentionDays,
    syncMaxRows: cfg.syncMaxRows,
    maxRows: cfg.maxRows,
    maxBytes: cfg.maxBytes,
    escapeFormulas: cfg.escapeFormulas,
  });
});

async function runCreateReport(
  ctx: {
    actor: ResolvedActor;
    eff: EffectivePrivileges;
    request: CreateReportRequest;
  },
  forceJob: boolean,
) {
  return executeSyncOrQueueExport({
    teamId: ctx.actor.teamId,
    actor: {
      id: ctx.actor.userId,
      email: ctx.actor.email,
      name: ctx.actor.name,
    },
    effectivePrivileges: ctx.eff,
    request: ctx.request,
    forceJob,
  });
}

router.post('/stream', async (req, res, next) => {
  try {
    const ctx = await parseCreateReportContext(req, res);
    if (!ctx) return;

    const outcome = await runCreateReport(ctx, false);

    if (outcome.mode === 'job') {
      wakeReportRunner();
      return res.status(202).json({
        mode: 'job',
        job: toReportJobSummary(outcome.job, '/api/reports'),
      });
    }

    res.setHeader('Content-Type', outcome.contentType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${outcome.fileName.replace(/"/g, '')}"`,
    );
    res.setHeader(
      EXPORT_TRUNCATED_HEADER,
      outcome.truncated ? 'true' : 'false',
    );
    res.setHeader(
      'Access-Control-Expose-Headers',
      `Content-Disposition, ${EXPORT_TRUNCATED_HEADER}`,
    );
    return res.status(200).send(outcome.buffer);
  } catch (err) {
    return sendReportError(res, err, next);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const ctx = await parseCreateReportContext(req, res);
    if (!ctx) return;

    const outcome = await runCreateReport(ctx, true);

    if (outcome.mode !== 'job') {
      return res.status(500).json({ message: 'Expected queued report job' });
    }
    wakeReportRunner();
    return res.status(202).json({
      job: toReportJobSummary(outcome.job, '/api/reports'),
    });
  } catch (err) {
    return sendReportError(res, err, next);
  }
});

router.get('/', async (req, res, next) => {
  try {
    const actor = resolveActorFromRequest(req);
    const eff = await resolveRequestEffectivePrivileges(req);
    if (!eff) {
      return res.status(403).json({ message: 'Forbidden' });
    }
    const store = getMetadataStore();
    const viewAllTeam = eff.superuser || canManageTeam(eff);
    const jobs = await store.reportJobs.listByTeam(actor.teamId, {
      ownerId: viewAllTeam ? undefined : actor.userId,
      limit: 100,
    });
    return res.json({
      jobs: jobs.map(j => toReportJobSummary(j, '/api/reports')),
      canViewAllTeamJobs: viewAllTeam,
    });
  } catch (err) {
    return sendReportError(res, err, next);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const loaded = await loadAuthorizedJob(req, res);
    if (!loaded) return;
    return res.json({
      job: toReportJobSummary(loaded.job, '/api/reports'),
    });
  } catch (err) {
    return sendReportError(res, err, next);
  }
});

router.get('/:id/download', async (req, res, next) => {
  try {
    const loaded = await loadAuthorizedJob(req, res);
    if (!loaded) return;
    await streamCompletedReportJob(res, loaded.store, loaded.job);
  } catch (err) {
    return sendReportError(res, err, next);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const loaded = await loadAuthorizedJob(req, res);
    if (!loaded) return;
    await loaded.store.reportJobs.deleteJobAndChunks(
      loaded.actor.teamId,
      loaded.job.id,
    );
    return res.status(204).send();
  } catch (err) {
    return sendReportError(res, err, next);
  }
});

export default router;
