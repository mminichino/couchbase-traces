import crypto from 'node:crypto';

import {
  type ClaimedRenderJob,
  ReporterClaimRequestSchema,
  ReporterCompleteRequestSchema,
  ReporterFailRequestSchema,
  ReporterHeartbeatRequestSchema,
} from '@couchbase-traces/common-utils/dist/reporting/types';
import express from 'express';
import type { z } from 'zod';

import { getDashboard } from '@/controllers/dashboard';
import { getMetadataStore } from '@/metadata';
import { toReportJobSummary } from '@/metadata/repos/reportJobs';
import type { ReportJobDocument } from '@/metadata/schemas/reportJob';
import logger from '@/utils/logger';

import { getReportingConfig } from './config';
import {
  assertExportPrivileges,
  ReportAccessError,
  resolveOwnerExecutionPrivileges,
} from './privileges';
import { mintRenderToken } from './renderTokens';

const VISUAL_TYPES = ['pdf', 'png'] as const;

function verifyReporterBearer(req: express.Request): boolean {
  const configured = getReportingConfig().reporterToken;
  if (!configured) {
    return false;
  }
  const auth = req.get('authorization') ?? '';
  if (!auth.startsWith('Bearer ')) {
    return false;
  }
  const provided = auth.slice('Bearer '.length).trim();
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(configured, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function requireReporterAuth(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction,
) {
  if (!verifyReporterBearer(req)) {
    return res.status(401).json({ message: 'Unauthorized reporter token' });
  }
  return next();
}

async function loadRunningWorkerJob(
  jobId: string,
  workerId: string,
): Promise<{
  job: ReportJobDocument | null;
  statusError?: { code: number; message: string };
}> {
  const store = getMetadataStore();
  const job = await store.reportJobs.getAnyTeam(jobId);
  if (!job) {
    return {
      job: null,
      statusError: { code: 404, message: 'Report job not found' },
    };
  }
  if (job.status !== 'running' || job.workerId !== workerId) {
    return {
      job: null,
      statusError: {
        code: 409,
        message: 'Report job is no longer owned by this worker',
      },
    };
  }
  return { job };
}

async function requireOwnedJobFromBody<T extends { workerId: string }>(
  req: express.Request,
  res: express.Response,
  schema: z.ZodType<T>,
  invalidMessage: string,
): Promise<{ job: ReportJobDocument; data: T } | null> {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ message: invalidMessage });
    return null;
  }
  const { job, statusError } = await loadRunningWorkerJob(
    req.params.id,
    parsed.data.workerId,
  );
  if (!job || statusError) {
    res
      .status(statusError?.code ?? 404)
      .json({ message: statusError?.message });
    return null;
  }
  return { job, data: parsed.data };
}

export const reporterWorkerRouter = express.Router();

reporterWorkerRouter.use(requireReporterAuth);

reporterWorkerRouter.post('/claim', async (req, res, next) => {
  try {
    const parsed = ReporterClaimRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Invalid worker claim request' });
    }
    const { workerId } = parsed.data;
    const cfg = getReportingConfig();
    const store = getMetadataStore();

    // Recover orphaned PDF/PNG jobs whose worker stopped heartbeating.
    await store.reportJobs.recoverOrphanedRunningJobs({
      allowedTypes: VISUAL_TYPES,
      staleThresholdMs: cfg.renderStaleThresholdMs,
    });

    // Loop until we either claim a valid job or drain invalid/revoked queued jobs.
    for (let guard = 0; guard < 10; guard++) {
      const queued = await store.reportJobs.listQueued(VISUAL_TYPES, 1);
      const candidate = queued[0];
      if (!candidate) {
        return res.status(204).end();
      }

      const claimed = await store.reportJobs.tryClaimJob(
        candidate.id,
        workerId,
      );
      if (!claimed) {
        continue;
      }

      // Re-verify owner privileges and dashboard existence at claim time.
      try {
        const eff = await resolveOwnerExecutionPrivileges(
          claimed.ownerId,
          claimed.team,
        );
        assertExportPrivileges(eff, claimed.type, claimed.sourceObject);

        if (claimed.sourceObject.kind !== 'dashboard') {
          throw new ReportAccessError(
            'Visual exports require a dashboard source.',
            400,
          );
        }
        const dashboard = await getDashboard(
          claimed.sourceObject.dashboardId,
          claimed.team,
        );
        if (!dashboard) {
          throw new ReportAccessError('Dashboard no longer exists.', 404);
        }

        const { token, expiresAt } = await mintRenderToken({
          jobId: claimed.id,
          userId: claimed.ownerId,
          teamId: claimed.team,
          dashboardId: claimed.sourceObject.dashboardId,
        });

        const payload: ClaimedRenderJob = {
          job: toReportJobSummary(claimed),
          renderToken: token,
          renderExpiresAt: expiresAt,
          ownerDisplay:
            claimed.ownerName || claimed.ownerEmail || claimed.ownerId,
        };
        return res.json(payload);
      } catch (authErr) {
        const msg =
          authErr instanceof Error
            ? authErr.message
            : 'Report job failed authorization check at claim time.';
        logger.warn(
          { jobId: claimed.id, err: msg },
          'Failing PDF/PNG report job at claim time',
        );
        await store.reportJobs.update(claimed.team, claimed.id, {
          status: 'failed',
          error: msg,
          workerId: null,
          completedAt: new Date().toISOString(),
        });
      }
    }

    return res.status(204).end();
  } catch (err) {
    return next(err);
  }
});

reporterWorkerRouter.post('/jobs/:id/heartbeat', async (req, res, next) => {
  try {
    const ctx = await requireOwnedJobFromBody(
      req,
      res,
      ReporterHeartbeatRequestSchema,
      'Invalid heartbeat payload',
    );
    if (!ctx) return;
    const { job, data } = ctx;

    const store = getMetadataStore();
    await store.reportJobs.update(job.team, job.id, {
      ...(data.progress
        ? {
            progress: {
              ...job.progress,
              ...data.progress,
            },
          }
        : {}),
    });
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

reporterWorkerRouter.put(
  '/jobs/:id/chunks/:index',
  express.raw({ type: 'application/octet-stream', limit: '12mb' }),
  async (req, res, next) => {
    try {
      const workerId = (req.get('x-cbt-worker-id') ?? '').trim();
      const chunkIndex = Number.parseInt(req.params.index, 10);
      if (!workerId || !Number.isInteger(chunkIndex) || chunkIndex < 0) {
        return res
          .status(400)
          .json({ message: 'Invalid chunk upload parameters' });
      }
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return res
          .status(400)
          .json({ message: 'Chunk payload must be non-empty binary data' });
      }
      const cfg = getReportingConfig();
      if (req.body.length > cfg.chunkMaxBytes) {
        return res.status(413).json({
          message: `Chunk exceeds max size of ${cfg.chunkMaxBytes} bytes`,
        });
      }

      const { job, statusError } = await loadRunningWorkerJob(
        req.params.id,
        workerId,
      );
      if (!job || statusError) {
        return res
          .status(statusError?.code ?? 404)
          .json({ message: statusError?.message });
      }

      const store = getMetadataStore();
      await store.reportJobs.writeChunk(
        job.id,
        chunkIndex,
        req.body,
        job.expiresAt,
      );
      return res.json({ ok: true, bytes: req.body.length });
    } catch (err) {
      return next(err);
    }
  },
);

reporterWorkerRouter.post('/jobs/:id/complete', async (req, res, next) => {
  try {
    const ctx = await requireOwnedJobFromBody(
      req,
      res,
      ReporterCompleteRequestSchema,
      'Invalid complete payload',
    );
    if (!ctx) return;
    const { job, data } = ctx;

    const cfg = getReportingConfig();
    if (data.sizeBytes > cfg.maxBytes) {
      const store = getMetadataStore();
      await store.reportJobs.deleteChunks(job.id, data.chunkCount);
      await store.reportJobs.update(job.team, job.id, {
        status: 'failed',
        error: `Rendered report exceeds maximum size of ${cfg.maxBytes} bytes.`,
        workerId: null,
        completedAt: new Date().toISOString(),
      });
      return res.status(413).json({ message: 'Rendered report exceeds limit' });
    }

    const store = getMetadataStore();
    const updated = await store.reportJobs.update(job.team, job.id, {
      status: 'completed',
      chunkCount: data.chunkCount,
      sizeBytes: data.sizeBytes,
      progress: {
        ...job.progress,
        bytesWritten: data.sizeBytes,
      },
      error: null,
      workerId: null,
      completedAt: new Date().toISOString(),
    });
    return res.json({
      ok: true,
      job: updated ? toReportJobSummary(updated) : null,
    });
  } catch (err) {
    return next(err);
  }
});

reporterWorkerRouter.post('/jobs/:id/fail', async (req, res, next) => {
  try {
    const ctx = await requireOwnedJobFromBody(
      req,
      res,
      ReporterFailRequestSchema,
      'Invalid failure payload',
    );
    if (!ctx) return;
    const { job, data } = ctx;

    const store = getMetadataStore();
    await store.reportJobs.deleteChunks(job.id, Math.max(job.chunkCount, 16));
    const canRetry = data.retryable && job.attempts < job.maxAttempts;

    const updated = await store.reportJobs.update(job.team, job.id, {
      status: canRetry ? 'queued' : 'failed',
      workerId: null,
      chunkCount: 0,
      sizeBytes: 0,
      error: data.error,
      completedAt: canRetry ? null : new Date().toISOString(),
    });
    return res.json({
      ok: true,
      requeued: canRetry,
      job: updated ? toReportJobSummary(updated) : null,
    });
  } catch (err) {
    return next(err);
  }
});
