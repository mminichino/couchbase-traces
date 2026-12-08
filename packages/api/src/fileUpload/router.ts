import {
  analyzeTextSample,
  SpoofedOrBinaryFileError,
  UploadMappingSchema,
} from '@couchbase-traces/common-utils/dist/fileUpload';
import express from 'express';
import { z } from 'zod';

import { getMetadataStore } from '@/metadata';
import { getNonNullUserWithTeam } from '@/middleware/auth';
import { recordAuditFromRequest } from '@/rbac/audit';
import { resolveRequestEffectivePrivileges } from '@/rbac/resolve';

import { getUploadConfig } from './config';
import { cancelRunningUploadJob, startUploadJobExecution } from './jobRunner';
import {
  provisionNewUploadSource,
  validateNewUploadSourceSpec,
} from './newSourceProvision';
import { isProvisioningConfigured } from './provisioningCredential';
import {
  canCreateSourceForUpload,
  UploadTargetError,
  validateExistingUploadTarget,
} from './targetProvision';
import {
  appendUploadChunk,
  createUploadSession,
  getUploadSession,
  readJobErrorsCsv,
  readUploadSample,
  UploadStorageError,
} from './tempStorage';

const CreateSessionSchema = z.object({
  fileName: z.string().min(1).max(255),
  totalBytes: z.number().int().positive(),
});

const AnalyzeRequestSchema = z.object({
  overrideMapping: UploadMappingSchema.partial().optional(),
  targetSourceId: z.string().optional(),
  newSourceAlias: z.string().optional(),
});

const TargetSpecSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('existing'),
    sourceId: z.string().min(1),
    ttlSeconds: z.number().int().positive().optional(),
  }),
  z.object({
    mode: z.literal('new'),
    name: z.string().min(1).max(128),
    alias: z.string().min(1).max(64),
    connectionId: z.string().optional(),
    collectionName: z.string().max(30).optional(),
    timestampField: z.string().max(64).optional(),
    ttlSeconds: z.number().int().positive().optional(),
    otelLogShape: z.boolean().optional(),
  }),
]);

const ImportRequestSchema = z.object({
  sessionId: z.string().min(8).max(64),
  mapping: UploadMappingSchema,
  target: TargetSpecSchema,
});

function sendUploadError(res: express.Response, err: unknown): boolean {
  if (err instanceof UploadStorageError || err instanceof UploadTargetError) {
    res.status(err.status).json({ code: err.code, message: err.message });
    return true;
  }
  if (err instanceof SpoofedOrBinaryFileError) {
    res.status(415).json({ code: err.code, message: err.message });
    return true;
  }
  if (err instanceof z.ZodError) {
    res.status(400).json({
      code: 'VALIDATION_ERROR',
      message: err.issues.map(i => i.message).join('; '),
    });
    return true;
  }
  return false;
}

const router = express.Router();

router.get('/config', (_req, res) => {
  const cfg = getUploadConfig();
  res.json({
    maxBytes: cfg.maxBytes,
    chunkMaxBytes: cfg.chunkMaxBytes,
    // The UI hides "New source" when the API cannot create collections.
    canProvisionSources: isProvisioningConfigured(),
  });
});

router.post('/sessions', async (req, res, next) => {
  try {
    const { teamId, userId } = getNonNullUserWithTeam(req);
    const body = CreateSessionSchema.parse(req.body);
    const session = await createUploadSession({
      teamId: String(teamId),
      userId: String(userId ?? 'api-key'),
      fileName: body.fileName,
      totalBytes: body.totalBytes,
    });
    res.status(201).json({ session });
  } catch (err) {
    if (!sendUploadError(res, err)) next(err);
  }
});

router.post(
  '/sessions/:id/chunks',
  express.raw({ type: 'application/octet-stream', limit: '16mb' }),
  async (req, res, next) => {
    try {
      const { teamId } = getNonNullUserWithTeam(req);
      const offsetHeader = req.headers['x-upload-offset'];
      const rawOffset =
        typeof req.query.offset === 'string'
          ? req.query.offset
          : typeof offsetHeader === 'string'
            ? offsetHeader
            : '0';
      const offset = Number(rawOffset);
      if (!Number.isInteger(offset) || offset < 0) {
        return res
          .status(400)
          .json({ code: 'INVALID_OFFSET', message: 'Invalid chunk offset' });
      }
      const data = Buffer.isBuffer(req.body)
        ? new Uint8Array(req.body)
        : new Uint8Array(0);
      const session = await appendUploadChunk({
        sessionId: req.params.id,
        teamId: String(teamId),
        offset,
        data,
      });
      return res.json({ session });
    } catch (err) {
      if (!sendUploadError(res, err)) next(err);
    }
  },
);

router.post('/sessions/:id/analyze', async (req, res, next) => {
  try {
    const { teamId } = getNonNullUserWithTeam(req);
    const eff = await resolveRequestEffectivePrivileges(req);
    const body = AnalyzeRequestSchema.parse(req.body ?? {});

    if (eff && body.targetSourceId) {
      await validateExistingUploadTarget({
        teamId: String(teamId),
        eff,
        sourceId: body.targetSourceId,
        skipClusterCheck: true,
      });
    } else if (eff && body.newSourceAlias) {
      if (
        !canCreateSourceForUpload(eff, body.newSourceAlias, body.newSourceAlias)
      ) {
        throw new UploadTargetError(
          403,
          'FORBIDDEN',
          `Creating source "${body.newSourceAlias}" requires manage privilege`,
        );
      }
    }

    const { sampleBytes, meta } = await readUploadSample(
      req.params.id,
      String(teamId),
    );
    let analysis;
    try {
      analysis = analyzeTextSample(sampleBytes, {
        fileName: meta.fileName,
        gzipped: meta.gzipped,
        overrideMapping: body.overrideMapping,
      });
    } catch (err) {
      if (err instanceof SpoofedOrBinaryFileError) throw err;
      return res.status(400).json({
        code: 'ANALYZE_ERROR',
        message: err instanceof Error ? err.message : String(err),
      });
    }
    return res.json({ analysis, session: meta });
  } catch (err) {
    if (!sendUploadError(res, err)) next(err);
  }
});

router.post('/validate-target', async (req, res, next) => {
  try {
    const { teamId } = getNonNullUserWithTeam(req);
    const eff = await resolveRequestEffectivePrivileges(req);
    if (!eff) {
      return res.status(401).json({ message: 'Unauthenticated' });
    }
    const target = TargetSpecSchema.parse(req.body);
    if (target.mode === 'existing') {
      const validated = await validateExistingUploadTarget({
        teamId: String(teamId),
        eff,
        sourceId: target.sourceId,
      });
      return res.json({
        compatible: true,
        alias: validated.alias,
        timestampField: validated.timestampField,
        otelLogShape: validated.otelLogShape,
      });
    }
    const validatedNew = await validateNewUploadSourceSpec({
      teamId: String(teamId),
      eff,
      spec: target,
    });
    return res.json({
      compatible: true,
      alias: validatedNew.alias,
      collectionName: validatedNew.collectionName,
      timestampField: validatedNew.timestampField,
      otelLogShape: validatedNew.otelLogShape,
    });
  } catch (err) {
    if (!sendUploadError(res, err)) next(err);
  }
});

router.post('/import', async (req, res, next) => {
  try {
    const { teamId, userId } = getNonNullUserWithTeam(req);
    const eff = await resolveRequestEffectivePrivileges(req);
    if (!eff) {
      return res.status(401).json({ message: 'Unauthenticated' });
    }
    const body = ImportRequestSchema.parse(req.body);
    const session = await getUploadSession(body.sessionId, String(teamId));
    if (session.bytesReceived !== session.totalBytes) {
      throw new UploadStorageError(
        400,
        'INCOMPLETE_UPLOAD',
        `Upload session incomplete (${session.bytesReceived}/${session.totalBytes} bytes received)`,
      );
    }

    let targetSourceId: string;
    let targetSourceName: string;
    let targetSourceAlias: string;
    let createdNewSource = false;
    let forceOtelLogs = false;

    if (body.target.mode === 'existing') {
      const validated = await validateExistingUploadTarget({
        teamId: String(teamId),
        eff,
        sourceId: body.target.sourceId,
      });
      targetSourceId = validated.source._id;
      targetSourceName = validated.source.name;
      targetSourceAlias = validated.alias;
      forceOtelLogs = validated.otelLogShape;
    } else {
      const created = await provisionNewUploadSource({
        teamId: String(teamId),
        eff,
        spec: body.target,
      });
      targetSourceId = created._id;
      targetSourceName = created.name;
      targetSourceAlias = created.alias ?? body.target.alias;
      createdNewSource = true;
      forceOtelLogs = Boolean(body.target.otelLogShape);
    }

    const effectiveMapping = forceOtelLogs
      ? { ...body.mapping, mapToOtelLogs: true }
      : body.mapping;

    const store = getMetadataStore();
    const job = await store.uploadJobs.create({
      team: String(teamId),
      createdBy: String(userId ?? eff.principal?.email ?? 'api-key'),
      sessionId: session.sessionId,
      fileName: session.fileName,
      fileBytes: session.totalBytes,
      gzipped: session.gzipped,
      targetSourceId,
      targetSourceName,
      targetSourceAlias,
      createdNewSource,
      ttlSeconds: body.target.ttlSeconds,
      mapping: effectiveMapping,
    });

    await recordAuditFromRequest(req, {
      action: 'file_upload.import.start',
      targetType: 'upload_job',
      targetId: job._id,
      details: {
        fileName: session.fileName,
        fileBytes: session.totalBytes,
        targetSourceId,
        targetSourceAlias,
        createdNewSource,
      },
    });

    void startUploadJobExecution(job._id);
    return res.status(202).json({ job });
  } catch (err) {
    if (!sendUploadError(res, err)) next(err);
  }
});

router.get('/jobs', async (req, res, next) => {
  try {
    const { teamId } = getNonNullUserWithTeam(req);
    const jobs = await getMetadataStore().uploadJobs.listByTeam(
      String(teamId),
      50,
    );
    res.json({ jobs });
  } catch (err) {
    next(err);
  }
});

async function getTeamUploadJobOrNull(req: express.Request, id: string) {
  const { teamId } = getNonNullUserWithTeam(req);
  return getMetadataStore().uploadJobs.get(String(teamId), id);
}

router.get('/jobs/:id', async (req, res, next) => {
  try {
    const job = await getTeamUploadJobOrNull(req, req.params.id);
    if (!job) {
      return res.status(404).json({ message: 'Upload job not found' });
    }
    return res.json({ job });
  } catch (err) {
    next(err);
  }
});

router.post('/jobs/:id/cancel', async (req, res, next) => {
  try {
    const { teamId } = getNonNullUserWithTeam(req);
    const job = await getMetadataStore().uploadJobs.requestCancel(
      String(teamId),
      req.params.id,
    );
    if (!job) {
      return res.status(404).json({ message: 'Upload job not found' });
    }
    cancelRunningUploadJob(job._id);
    await recordAuditFromRequest(req, {
      action: 'file_upload.import.cancel',
      targetType: 'upload_job',
      targetId: job._id,
    });
    return res.json({ job });
  } catch (err) {
    next(err);
  }
});

router.get('/jobs/:id/errors.csv', async (req, res, next) => {
  try {
    const job = await getTeamUploadJobOrNull(req, req.params.id);
    if (!job) {
      return res.status(404).json({ message: 'Upload job not found' });
    }
    const csv = await readJobErrorsCsv(job._id, job.errorSample);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="upload-${job._id}-errors.csv"`,
    );
    return res.send(csv);
  } catch (err) {
    next(err);
  }
});

export default router;
