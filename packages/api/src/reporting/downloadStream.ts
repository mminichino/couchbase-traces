import { EXPORT_TRUNCATED_HEADER } from '@couchbase-traces/common-utils/dist/reporting/types';
import type express from 'express';

import type { MetadataStore } from '@/metadata';
import type { ReportJobDocument } from '@/metadata/schemas/reportJob';

export async function streamCompletedReportJob(
  res: express.Response,
  store: MetadataStore,
  job: ReportJobDocument,
): Promise<void> {
  if (job.status !== 'completed') {
    res.status(409).json({
      message: `Report job is currently "${job.status}" and not ready for download.`,
    });
    return;
  }
  if (Date.parse(job.expiresAt) <= Date.now()) {
    res.status(410).json({ message: 'Report artifact has expired.' });
    return;
  }

  res.setHeader('Content-Type', job.contentType);
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${job.fileName.replace(/"/g, '')}"`,
  );
  res.setHeader(EXPORT_TRUNCATED_HEADER, job.truncated ? 'true' : 'false');
  res.setHeader('Content-Length', String(job.sizeBytes));
  res.setHeader(
    'Access-Control-Expose-Headers',
    `Content-Disposition, ${EXPORT_TRUNCATED_HEADER}`,
  );

  for (let seq = 0; seq < job.chunkCount; seq++) {
    const chunk = await store.reportJobs.readChunk(job.id, seq);
    if (!chunk) {
      if (!res.headersSent) {
        res.status(410).json({
          message: 'Report artifact chunk has expired or was deleted.',
        });
        return;
      }
      res.destroy(new Error('Missing report chunk'));
      return;
    }
    const canContinue = res.write(chunk);
    if (!canContinue) {
      await new Promise<void>(resolve => res.once('drain', resolve));
    }
  }
  res.end();
}
