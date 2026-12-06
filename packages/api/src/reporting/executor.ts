import { CouchbaseQueryError } from '@couchbase-traces/common-utils/dist/couchbase/errors';
import type { EffectivePrivileges } from '@couchbase-traces/common-utils/dist/rbac';
import {
  buildDashboardExportManifest,
  buildTileArchiveFileName,
  type CreateReportRequest,
  type DataExportFormat,
  type ManifestTileEntry,
  StreamingCsvWriter,
  StreamingNdjsonWriter,
} from '@couchbase-traces/common-utils/dist/reporting';
import { buildZipArchive } from '@couchbase-traces/common-utils/dist/reporting/zipArchive';

import { getDashboard } from '@/controllers/dashboard';
import { getMetadataStore } from '@/metadata';
import { iso } from '@/metadata/schemas/common';
import type { ReportJobDocument } from '@/metadata/schemas/reportJob';

import {
  fetchTileExportRows,
  isSavedTileExportable,
  resolveDashboardTileConfig,
  streamSearchExportBatches,
} from './chartDataFetcher';
import { ChunkedArtifactWriter } from './chunkedArtifactWriter';
import { getReportingConfig } from './config';
import {
  assertExportPrivileges,
  ReportAccessError,
  resolveExportArtifactMeta,
  resolveOwnerExecutionPrivileges,
} from './privileges';

function formatRowsBuffer(
  rows: readonly Record<string, unknown>[],
  format: DataExportFormat,
  opts: {
    columns?: readonly string[];
    includeBom?: boolean;
    escapeFormulas: boolean;
  },
): Buffer {
  if (format === 'ndjson') {
    const writer = new StreamingNdjsonWriter();
    return Buffer.from(writer.writeBatch(rows), 'utf8');
  }
  const writer = new StreamingCsvWriter({
    columns: opts.columns,
    includeBom: opts.includeBom,
    escapeFormulas: opts.escapeFormulas,
  });
  const body = rows.length > 0 ? writer.writeBatch(rows) : writer.finish();
  return Buffer.from(body, 'utf8');
}

export function deriveReportStem(req: CreateReportRequest): string {
  const src = req.sourceObject;
  if (src.kind === 'search') {
    return src.savedSearchName || 'search_results';
  }
  if (src.kind === 'dashboard_tile') {
    return src.tileName || src.dashboardName || 'tile_export';
  }
  return src.dashboardName || 'dashboard_export';
}

export type SyncExportOutcome =
  | {
      mode: 'stream';
      fileName: string;
      contentType: string;
      buffer: Buffer;
      rowCount: number;
      truncated: boolean;
    }
  | {
      mode: 'job';
      job: ReportJobDocument;
    };

/**
 * Builds a dashboard ZIP archive buffer (one CSV/NDJSON per exportable tile + `manifest.json`).
 */
export async function buildDashboardZipBuffer(args: {
  teamId: string;
  actor: { id: string; email?: string; name?: string };
  effectivePrivileges: EffectivePrivileges;
  dashboardId: string;
  dashboardName?: string;
  tileFormat: DataExportFormat;
  dateRange: [string, string];
  filters: { type: 'lucene' | 'sql'; condition: string }[];
  granularity?: string;
  includeBom: boolean;
  escapeFormulas: boolean;
  maxRowsPerTile: number;
  maxTotalBytes: number;
  onTileProgress?: (
    completed: number,
    total: number,
    rowsSoFar: number,
  ) => Promise<void>;
}): Promise<{
  zipBuffer: Buffer;
  rowCount: number;
  truncated: boolean;
  dashboardTitle: string;
}> {
  const dashboard = await getDashboard(args.dashboardId, args.teamId);
  if (!dashboard) {
    throw new ReportAccessError('Dashboard not found', 404);
  }
  const tiles = dashboard.tiles ?? [];
  const manifestTiles: ManifestTileEntry[] = [];
  const zipEntries: { name: string; data: Buffer | string }[] = [];
  let runningBytes = 0;
  let runningRows = 0;
  let anyTruncated = false;

  for (const [i, tile] of tiles.entries()) {
    const tileName = tile.config.name || `Tile ${i + 1}`;
    const { alert: _alert, ...savedConfig } = tile.config;
    const displayTypeStr = String(tile.config.displayType ?? 'unknown');
    const check = isSavedTileExportable(savedConfig);

    if (!check.exportable) {
      manifestTiles.push({
        tileId: tile.id,
        tileName,
        displayType: displayTypeStr,
        exportable: false,
        fileName: null,
        rowCount: 0,
        byteLength: 0,
        truncated: false,
        skippedReason: check.reason,
      });
      await args.onTileProgress?.(i + 1, tiles.length, runningRows);
      continue;
    }

    const { rows, truncated } = await fetchTileExportRows({
      teamId: args.teamId,
      actorId: args.actor.id,
      actorEmail: args.actor.email,
      effectivePrivileges: args.effectivePrivileges,
      savedConfig,
      dateRange: args.dateRange,
      filters: args.filters,
      granularity: args.granularity,
      maxRows: args.maxRowsPerTile,
    });

    const payload = formatRowsBuffer(rows, args.tileFormat, {
      includeBom: args.includeBom,
      escapeFormulas: args.escapeFormulas,
    });

    let tileTruncated = truncated;
    let finalPayload = payload;
    if (runningBytes + payload.length > args.maxTotalBytes) {
      anyTruncated = true;
      tileTruncated = true;
      finalPayload = Buffer.alloc(0);
    } else {
      runningBytes += payload.length;
      runningRows += rows.length;
    }
    if (tileTruncated) anyTruncated = true;

    const fileName = buildTileArchiveFileName({
      index: i,
      tileName,
      tileId: tile.id,
      extension: args.tileFormat,
    });

    zipEntries.push({ name: fileName, data: finalPayload });
    manifestTiles.push({
      tileId: tile.id,
      tileName,
      displayType: displayTypeStr,
      exportable: true,
      fileName,
      rowCount: finalPayload.length > 0 ? rows.length : 0,
      byteLength: finalPayload.length,
      truncated: tileTruncated,
    });

    await args.onTileProgress?.(i + 1, tiles.length, runningRows);
  }

  const manifest = buildDashboardExportManifest({
    dashboard: {
      id: dashboard._id.toString(),
      name: dashboard.name,
    },
    dateRange: args.dateRange,
    filters: args.filters,
    format: args.tileFormat,
    generatedAt: new Date().toISOString(),
    generatedBy: args.actor,
    tiles: manifestTiles,
  });

  zipEntries.push({
    name: 'manifest.json',
    data: JSON.stringify(manifest, null, 2),
  });

  const zipBuffer = buildZipArchive(zipEntries);
  return {
    zipBuffer,
    rowCount: runningRows,
    truncated: anyTruncated,
    dashboardTitle: dashboard.name,
  };
}

/**
 * Evaluates a data export request: small exports (`<= CBT_EXPORT_SYNC_MAX_ROWS`)
 * return a direct stream buffer without creating a job; larger exports enqueue
 * a `report_jobs` document and return `{ mode: 'job', job }`.
 */
export async function executeSyncOrQueueExport(args: {
  teamId: string;
  actor: { id: string; email?: string; name?: string };
  effectivePrivileges: EffectivePrivileges;
  request: CreateReportRequest;
  forceJob?: boolean;
}): Promise<SyncExportOutcome> {
  const cfg = getReportingConfig();
  assertExportPrivileges(
    args.effectivePrivileges,
    args.request.type,
    args.request.sourceObject,
  );

  const requestedMaxRows = Math.min(
    args.request.options?.maxRows ?? cfg.maxRows,
    cfg.maxRows,
  );
  const includeBom = args.request.options?.includeBom ?? false;
  const stem = deriveReportStem(args.request);
  const { fileName, contentType } = resolveExportArtifactMeta(
    args.request.type,
    stem,
  );

  // PDF/PNG (Phase A8) or caller-forced async or requestedMaxRows > syncMaxRows when forceJob
  if (
    args.forceJob ||
    args.request.type === 'pdf' ||
    args.request.type === 'png'
  ) {
    const isVisualReport =
      args.request.type === 'pdf' || args.request.type === 'png';
    if (isVisualReport && args.request.sourceObject.kind === 'dashboard') {
      const dashboard = await getDashboard(
        args.request.sourceObject.dashboardId,
        args.teamId,
      );
      if (!dashboard) {
        throw new ReportAccessError('Dashboard not found', 404);
      }
    }
    const store = getMetadataStore();
    const job = await store.reportJobs.create({
      team: args.teamId,
      ownerId: args.actor.id,
      ownerEmail: args.actor.email,
      ownerName: args.actor.name,
      type: args.request.type,
      sourceObject: args.request.sourceObject,
      options: { includeBom, maxRows: requestedMaxRows },
      fileName,
      contentType,
      retentionDays: cfg.retentionDays,
      ...(isVisualReport ? { maxAttempts: 2 } : {}),
    });
    return { mode: 'job', job };
  }

  const src = args.request.sourceObject;
  const syncCap = Math.min(cfg.syncMaxRows, requestedMaxRows);

  if (src.kind === 'search') {
    const format: DataExportFormat =
      args.request.type === 'ndjson' ? 'ndjson' : 'csv';
    const collected: Record<string, unknown>[] = [];
    // Probe up to syncCap + 1 so if more rows exist AND requestedMaxRows > syncCap, we queue a job!
    const probeCap =
      requestedMaxRows > syncCap ? syncCap + 1 : requestedMaxRows;
    const { truncated } = await streamSearchExportBatches({
      teamId: args.teamId,
      actorId: args.actor.id,
      actorEmail: args.actor.email,
      effectivePrivileges: args.effectivePrivileges,
      search: src,
      maxRows: probeCap,
      onBatch: async batch => {
        collected.push(...batch);
        return true;
      },
    });

    if (collected.length > syncCap && requestedMaxRows > syncCap) {
      const store = getMetadataStore();
      const job = await store.reportJobs.create({
        team: args.teamId,
        ownerId: args.actor.id,
        ownerEmail: args.actor.email,
        ownerName: args.actor.name,
        type: args.request.type,
        sourceObject: src,
        options: { includeBom, maxRows: requestedMaxRows },
        fileName,
        contentType,
        retentionDays: cfg.retentionDays,
      });
      return { mode: 'job', job };
    }

    const buffer = formatRowsBuffer(collected, format, {
      columns: src.columns,
      includeBom,
      escapeFormulas: cfg.escapeFormulas,
    });
    if (buffer.length > cfg.maxBytes) {
      throw new ReportAccessError(
        `Export exceeds maximum size (${cfg.maxBytes} bytes). Narrow your filters or time range.`,
        413,
      );
    }
    return {
      mode: 'stream',
      fileName,
      contentType,
      buffer,
      rowCount: collected.length,
      truncated,
    };
  }

  if (src.kind === 'dashboard_tile') {
    const format: DataExportFormat =
      args.request.type === 'ndjson' ? 'ndjson' : 'csv';
    const { tileName, savedConfig } = await resolveDashboardTileConfig(
      args.teamId,
      src,
    );
    const probeCap =
      requestedMaxRows > syncCap ? syncCap + 1 : requestedMaxRows;
    const { rows, truncated } = await fetchTileExportRows({
      teamId: args.teamId,
      actorId: args.actor.id,
      actorEmail: args.actor.email,
      effectivePrivileges: args.effectivePrivileges,
      savedConfig,
      dateRange: src.dateRange,
      filters: src.filters,
      granularity: src.granularity,
      maxRows: probeCap,
    });

    if (rows.length > syncCap && requestedMaxRows > syncCap) {
      const store = getMetadataStore();
      const meta = resolveExportArtifactMeta(args.request.type, tileName);
      const job = await store.reportJobs.create({
        team: args.teamId,
        ownerId: args.actor.id,
        ownerEmail: args.actor.email,
        ownerName: args.actor.name,
        type: args.request.type,
        sourceObject: src,
        options: { includeBom, maxRows: requestedMaxRows },
        fileName: meta.fileName,
        contentType: meta.contentType,
        retentionDays: cfg.retentionDays,
      });
      return { mode: 'job', job };
    }

    const meta = resolveExportArtifactMeta(args.request.type, tileName);
    const buffer = formatRowsBuffer(rows, format, {
      includeBom,
      escapeFormulas: cfg.escapeFormulas,
    });
    return {
      mode: 'stream',
      fileName: meta.fileName,
      contentType: meta.contentType,
      buffer,
      rowCount: rows.length,
      truncated,
    };
  }

  // Dashboard ZIP export
  const zipRes = await buildDashboardZipBuffer({
    teamId: args.teamId,
    actor: args.actor,
    effectivePrivileges: args.effectivePrivileges,
    dashboardId: src.dashboardId,
    dashboardName: src.dashboardName,
    tileFormat: src.tileFormat,
    dateRange: src.dateRange,
    filters: src.filters,
    granularity: src.granularity,
    includeBom,
    escapeFormulas: cfg.escapeFormulas,
    maxRowsPerTile: syncCap,
    maxTotalBytes: cfg.maxBytes,
  });

  if (zipRes.truncated && requestedMaxRows > syncCap) {
    const store = getMetadataStore();
    const meta = resolveExportArtifactMeta('zip', zipRes.dashboardTitle);
    const job = await store.reportJobs.create({
      team: args.teamId,
      ownerId: args.actor.id,
      ownerEmail: args.actor.email,
      ownerName: args.actor.name,
      type: 'zip',
      sourceObject: src,
      options: { includeBom, maxRows: requestedMaxRows },
      fileName: meta.fileName,
      contentType: meta.contentType,
      retentionDays: cfg.retentionDays,
    });
    return { mode: 'job', job };
  }

  const meta = resolveExportArtifactMeta('zip', zipRes.dashboardTitle);
  return {
    mode: 'stream',
    fileName: meta.fileName,
    contentType: meta.contentType,
    buffer: zipRes.zipBuffer,
    rowCount: zipRes.rowCount,
    truncated: zipRes.truncated,
  };
}

/**
 * Executes an already-claimed `report_jobs` data export job (`csv`, `ndjson`, `zip`),
 * enforcing the owner's privileges AT EXECUTION TIME and writing chunks to `report_chunks`.
 */
export async function executeClaimedDataExportJob(
  job: ReportJobDocument,
): Promise<ReportJobDocument | null> {
  const store = getMetadataStore();
  const cfg = getReportingConfig();

  try {
    const eff = await resolveOwnerExecutionPrivileges(job.ownerId, job.team);
    assertExportPrivileges(eff, job.type, job.sourceObject);

    const maxRows = Math.min(job.options.maxRows ?? cfg.maxRows, cfg.maxRows);
    const includeBom = job.options.includeBom ?? false;
    const chunkWriter = new ChunkedArtifactWriter(
      store.reportJobs,
      job.id,
      job.expiresAt,
      {
        chunkMaxBytes: cfg.chunkMaxBytes,
        maxTotalBytes: cfg.maxBytes,
      },
    );

    const src = job.sourceObject;
    let totalRows = 0;
    let truncated = false;

    if (src.kind === 'search') {
      const isNdjson = job.type === 'ndjson';
      const csvWriter = new StreamingCsvWriter({
        columns: src.columns,
        includeBom,
        escapeFormulas: cfg.escapeFormulas,
      });
      const ndjsonWriter = new StreamingNdjsonWriter();

      const res = await streamSearchExportBatches({
        teamId: job.team,
        actorId: job.ownerId,
        actorEmail: job.ownerEmail,
        effectivePrivileges: eff,
        search: src,
        maxRows,
        onBatch: async batch => {
          const text = isNdjson
            ? ndjsonWriter.writeBatch(batch)
            : csvWriter.writeBatch(batch);
          const ok = await chunkWriter.push(text);
          totalRows += batch.length;
          await store.reportJobs.update(job.team, job.id, {
            progress: {
              rowsExported: totalRows,
              bytesWritten: chunkWriter.getTotalBytes(),
            },
          });
          return ok;
        },
      });
      if (!isNdjson && totalRows === 0) {
        await chunkWriter.push(csvWriter.finish());
      }
      truncated = res.truncated || chunkWriter.wasTruncatedByBytes();
    } else if (src.kind === 'dashboard_tile') {
      const format: DataExportFormat = job.type === 'ndjson' ? 'ndjson' : 'csv';
      const { savedConfig } = await resolveDashboardTileConfig(job.team, src);
      const res = await fetchTileExportRows({
        teamId: job.team,
        actorId: job.ownerId,
        actorEmail: job.ownerEmail,
        effectivePrivileges: eff,
        savedConfig,
        dateRange: src.dateRange,
        filters: src.filters,
        granularity: src.granularity,
        maxRows,
      });
      const buf = formatRowsBuffer(res.rows, format, {
        includeBom,
        escapeFormulas: cfg.escapeFormulas,
      });
      await chunkWriter.push(buf);
      totalRows = res.rows.length;
      truncated = res.truncated || chunkWriter.wasTruncatedByBytes();
    } else if (src.kind === 'dashboard' && job.type === 'zip') {
      const zipRes = await buildDashboardZipBuffer({
        teamId: job.team,
        actor: {
          id: job.ownerId,
          email: job.ownerEmail,
          name: job.ownerName,
        },
        effectivePrivileges: eff,
        dashboardId: src.dashboardId,
        dashboardName: src.dashboardName,
        tileFormat: src.tileFormat,
        dateRange: src.dateRange,
        filters: src.filters,
        granularity: src.granularity,
        includeBom,
        escapeFormulas: cfg.escapeFormulas,
        maxRowsPerTile: maxRows,
        maxTotalBytes: cfg.maxBytes,
        onTileProgress: async (completed, total, rowsSoFar) => {
          await store.reportJobs.update(job.team, job.id, {
            progress: {
              rowsExported: rowsSoFar,
              bytesWritten: 0,
              tilesCompleted: completed,
              tilesTotal: total,
            },
          });
        },
      });
      await chunkWriter.push(zipRes.zipBuffer);
      totalRows = zipRes.rowCount;
      truncated = zipRes.truncated || chunkWriter.wasTruncatedByBytes();
    } else {
      throw new ReportAccessError(
        `Report type "${job.type}" requires the Phase A8 PDF/PNG worker.`,
        501,
      );
    }

    const artifactStats = await chunkWriter.finish();
    return await store.reportJobs.update(job.team, job.id, {
      status: 'completed',
      workerId: null,
      rowCount: totalRows,
      sizeBytes: artifactStats.sizeBytes,
      chunkCount: artifactStats.chunkCount,
      truncated: truncated || artifactStats.byteLimitExceeded,
      progress: {
        rowsExported: totalRows,
        bytesWritten: artifactStats.sizeBytes,
      },
      completedAt: iso(new Date()),
      error: null,
    });
  } catch (err) {
    await store.reportJobs.deleteChunks(job.id, job.chunkCount + 16);
    const safeMsg =
      err instanceof ReportAccessError || err instanceof CouchbaseQueryError
        ? err.message
        : err instanceof Error
          ? err.message
          : 'Report generation failed';
    return await store.reportJobs.update(job.team, job.id, {
      status: 'failed',
      workerId: null,
      chunkCount: 0,
      sizeBytes: 0,
      error: safeMsg,
      completedAt: iso(new Date()),
    });
  }
}
