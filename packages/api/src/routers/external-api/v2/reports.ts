import { CouchbaseQueryError } from '@couchbase-traces/common-utils/dist/couchbase/errors';
import type { EffectivePrivileges } from '@couchbase-traces/common-utils/dist/rbac';
import { CreateReportRequestSchema } from '@couchbase-traces/common-utils/dist/reporting/types';
import express from 'express';

import { getMetadataStore } from '@/metadata';
import { toReportJobSummary } from '@/metadata/repos/reportJobs';
import type { ReportJobDocument } from '@/metadata/schemas/reportJob';
import type { MetadataStore } from '@/metadata/types';
import { resolveRequestEffectivePrivileges } from '@/rbac/resolve';
import { streamCompletedReportJob } from '@/reporting/downloadStream';
import { executeSyncOrQueueExport } from '@/reporting/executor';
import { wakeReportRunner } from '@/reporting/jobRunner';
import { canAccessReportJob, ReportAccessError } from '@/reporting/privileges';
import {
  requireExternalTeamJson,
  validateIdParam,
} from '@/routers/external-api/v2/utils/routes';

const router = express.Router();

/**
 * @openapi
 * components:
 *   schemas:
 *     CreateReportRequest:
 *       type: object
 *       required:
 *         - type
 *         - sourceObject
 *       properties:
 *         type:
 *           type: string
 *           enum: [csv, ndjson, zip, pdf, png]
 *           description: Export artifact format to generate.
 *           example: csv
 *         sourceObject:
 *           type: object
 *           description: Frozen specification of the search, dashboard tile, or dashboard to export.
 *           required:
 *             - kind
 *             - dateRange
 *           properties:
 *             kind:
 *               type: string
 *               enum: [search, dashboard_tile, dashboard]
 *               description: Target object kind for the export.
 *               example: search
 *             sourceId:
 *               type: string
 *               description: Source ID when kind is search.
 *               example: 65f5e4a3b9e77c001a2b3c4d
 *             dashboardId:
 *               type: string
 *               description: Dashboard ID when kind is dashboard or dashboard_tile.
 *               example: 65f5e4a3b9e77c001a2b3c4e
 *             tileId:
 *               type: string
 *               description: Tile ID when kind is dashboard_tile.
 *               example: tile_errors
 *             dateRange:
 *               type: array
 *               description: Inclusive start and end ISO-8601 timestamps.
 *               minItems: 2
 *               maxItems: 2
 *               items:
 *                 type: string
 *                 example: "2026-12-05T00:00:00.000Z"
 *         options:
 *           type: object
 *           description: Optional formatting and row cap controls.
 *           properties:
 *             includeBom:
 *               type: boolean
 *               description: Prepend UTF-8 BOM for spreadsheet compatibility.
 *             maxRows:
 *               type: integer
 *               description: Maximum number of rows to export (capped by server limit).
 *     ReportJob:
 *       type: object
 *       required:
 *         - id
 *         - team
 *         - ownerId
 *         - type
 *         - status
 *         - fileName
 *         - contentType
 *         - sizeBytes
 *         - rowCount
 *         - truncated
 *         - expiresAt
 *         - createdAt
 *         - updatedAt
 *       properties:
 *         id:
 *           type: string
 *           description: Unique report job identifier.
 *           example: 65f5e4a3b9e77c001a2b3c4f
 *         team:
 *           type: string
 *           description: Owning team identifier.
 *           example: 65f5e4a3b9e77c001a2b3c40
 *         ownerId:
 *           type: string
 *           description: Principal ID that created the report job.
 *           example: 65f5e4a3b9e77c001a2b3c41
 *         type:
 *           type: string
 *           enum: [csv, ndjson, zip, pdf, png]
 *           description: Report output format.
 *           example: csv
 *         status:
 *           type: string
 *           enum: [queued, running, completed, failed, expired]
 *           description: Current execution status of the report job.
 *           example: completed
 *         fileName:
 *           type: string
 *           description: Suggested download filename.
 *           example: search_results_2026-12-05T00-00-00.csv
 *         contentType:
 *           type: string
 *           description: MIME content type of the generated artifact.
 *           example: text/csv; charset=utf-8
 *         sizeBytes:
 *           type: integer
 *           description: Total artifact size in bytes.
 *         rowCount:
 *           type: integer
 *           description: Total number of rows exported.
 *         truncated:
 *           type: boolean
 *           description: True if row or byte limits truncated the export.
 *         error:
 *           type: string
 *           nullable: true
 *           description: Error message when status is failed.
 *           example: "Missing required privilege: search.exportData"
 *         downloadUrl:
 *           type: string
 *           description: Relative URL to stream the completed report artifact.
 *           example: /api/v2/reports/65f5e4a3b9e77c001a2b3c4f/download
 *         expiresAt:
 *           type: string
 *           description: ISO-8601 timestamp when the artifact expires.
 *           example: "2026-12-12T00:00:00.000Z"
 *         createdAt:
 *           type: string
 *           description: ISO-8601 creation timestamp.
 *           example: "2026-12-05T00:00:00.000Z"
 *         updatedAt:
 *           type: string
 *           description: ISO-8601 last update timestamp.
 *           example: "2026-12-05T00:00:05.000Z"
 *     ReportJobResponseEnvelope:
 *       type: object
 *       required:
 *         - data
 *       properties:
 *         data:
 *           $ref: '#/components/schemas/ReportJob'
 *           description: Report job metadata.
 */

function handleExternalReportError(
  res: express.Response,
  err: unknown,
  next: express.NextFunction,
) {
  if (err instanceof ReportAccessError) {
    return res.status(err.statusCode).json({ message: err.message });
  }
  if (err instanceof CouchbaseQueryError) {
    return res.status(err.httpStatus).json({ message: err.message });
  }
  return next(err);
}

async function resolveExternalAuthContext(
  req: express.Request,
  res: express.Response,
): Promise<{
  teamId: string;
  userId: string;
  eff: EffectivePrivileges;
} | null> {
  const teamId = requireExternalTeamJson(req, res);
  if (!teamId) return null;
  const userId = String(req.user?._id ?? 'api-key');
  const eff = await resolveRequestEffectivePrivileges(req);
  if (!eff) {
    res.status(403).json({ message: 'Forbidden' });
    return null;
  }
  return { teamId, userId, eff };
}

async function loadExternalAuthorizedJob(
  req: express.Request,
  res: express.Response,
): Promise<{
  teamId: string;
  store: MetadataStore;
  job: ReportJobDocument;
} | null> {
  const ctx = await resolveExternalAuthContext(req, res);
  if (!ctx) return null;
  const store = getMetadataStore();
  const job = await store.reportJobs.get(ctx.teamId, req.params.id);
  if (!job) {
    res.status(404).json({ message: 'Report job not found' });
    return null;
  }
  if (!canAccessReportJob(ctx.userId, ctx.eff, job)) {
    res.status(403).json({ message: 'Forbidden' });
    return null;
  }
  return { teamId: ctx.teamId, store, job };
}

/**
 * @openapi
 * /api/v2/reports:
 *   post:
 *     summary: Create a report export job
 *     description: Enqueues an asynchronous CSV, NDJSON, ZIP, PDF, or PNG report export job scoped to the caller's privileges.
 *     operationId: createReportJob
 *     tags: [Reports]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/CreateReportRequest'
 *     responses:
 *       '202':
 *         description: Report job queued for background execution.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ReportJobResponseEnvelope'
 *       '400':
 *         description: Invalid request payload.
 *       '403':
 *         description: Caller lacks export privileges for the requested target.
 */
router.post('/', async (req, res, next) => {
  try {
    const ctx = await resolveExternalAuthContext(req, res);
    if (!ctx) return;
    const parsed = CreateReportRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        message: parsed.error.issues.map(i => i.message).join('; '),
      });
    }

    const outcome = await executeSyncOrQueueExport({
      teamId: ctx.teamId,
      actor: {
        id: ctx.userId,
        email: req.user?.email,
        name: req.user?.name ?? undefined,
      },
      effectivePrivileges: ctx.eff,
      request: parsed.data,
      forceJob: true,
    });

    if (outcome.mode !== 'job') {
      return res.status(500).json({ message: 'Expected queued report job' });
    }
    wakeReportRunner();
    return res.status(202).json({
      data: toReportJobSummary(outcome.job, '/api/v2/reports'),
    });
  } catch (err) {
    return handleExternalReportError(res, err, next);
  }
});

/**
 * @openapi
 * /api/v2/reports/{id}:
 *   get:
 *     summary: Get report job status
 *     description: Returns status, progress, size, truncation flag, and download URL for a report job.
 *     operationId: getReportJob
 *     tags: [Reports]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Report job ID.
 *     responses:
 *       '200':
 *         description: Report job status and metadata.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ReportJobResponseEnvelope'
 *       '403':
 *         description: Caller cannot access another user's report job.
 *       '404':
 *         description: Report job not found.
 */
router.get('/:id', validateIdParam, async (req, res, next) => {
  try {
    const loaded = await loadExternalAuthorizedJob(req, res);
    if (!loaded) return;
    return res.json({
      data: toReportJobSummary(loaded.job, '/api/v2/reports'),
    });
  } catch (err) {
    return handleExternalReportError(res, err, next);
  }
});

/**
 * @openapi
 * /api/v2/reports/{id}/download:
 *   get:
 *     summary: Download completed report artifact
 *     description: Streams the generated CSV, NDJSON, ZIP, PDF, or PNG report artifact and sets X-CBT-Export-Truncated.
 *     operationId: downloadReportJob
 *     tags: [Reports]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Report job ID.
 *     responses:
 *       '200':
 *         description: Binary or text report artifact stream.
 *       '403':
 *         description: Forbidden.
 *       '404':
 *         description: Report job not found.
 *       '409':
 *         description: Report job has not completed yet.
 */
router.get('/:id/download', validateIdParam, async (req, res, next) => {
  try {
    const loaded = await loadExternalAuthorizedJob(req, res);
    if (!loaded) return;
    await streamCompletedReportJob(res, loaded.store, loaded.job);
  } catch (err) {
    return handleExternalReportError(res, err, next);
  }
});

/**
 * @openapi
 * /api/v2/reports/{id}:
 *   delete:
 *     summary: Delete a report job and its chunks
 *     description: Deletes a report job and removes all associated binary chunks from storage.
 *     operationId: deleteReportJob
 *     tags: [Reports]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Report job ID.
 *     responses:
 *       '204':
 *         description: Report job deleted.
 *       '403':
 *         description: Forbidden.
 *       '404':
 *         description: Report job not found.
 */
router.delete('/:id', validateIdParam, async (req, res, next) => {
  try {
    const loaded = await loadExternalAuthorizedJob(req, res);
    if (!loaded) return;
    await loaded.store.reportJobs.deleteJobAndChunks(
      loaded.teamId,
      loaded.job.id,
    );
    return res.status(204).send();
  } catch (err) {
    return handleExternalReportError(res, err, next);
  }
});

export default router;
