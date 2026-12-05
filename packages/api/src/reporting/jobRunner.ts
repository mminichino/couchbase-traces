import type { ReportType } from '@couchbase-traces/common-utils/dist/reporting/types';
import { v4 as uuidv4 } from 'uuid';

import { getMetadataStore, metadataReadiness } from '@/metadata';
import logger from '@/utils/logger';

import { getReportingConfig } from './config';
import { executeClaimedDataExportJob } from './executor';

const DATA_EXPORT_JOB_TYPES: readonly ReportType[] = ['csv', 'ndjson', 'zip'];
const LEASE_NAME = 'report-runner';
const LEASE_TTL_MS = 30_000;
const STALE_RUNNING_THRESHOLD_MS = 60_000;

let workerInstanceId = `report-runner-${uuidv4()}`;
const activeJobIds = new Set<string>();
let drainInFlight: Promise<void> | null = null;

export function resetReportRunnerInstanceForTests(): void {
  workerInstanceId = `report-runner-${uuidv4()}`;
  activeJobIds.clear();
}

export function getActiveReportJobCount(): number {
  return activeJobIds.size;
}

/**
 * Acquires the cluster-wide `report-runner` lease, recovers any orphaned
 * `running` data-export jobs (e.g. from a crashed or restarted API instance),
 * and dispatches queued jobs up to `CBT_REPORT_RUNNER_CONCURRENCY`.
 */
export async function drainReportJobsOnce(opts?: {
  staleThresholdMs?: number;
}): Promise<number> {
  if (metadataReadiness().state === 'disabled') {
    return 0;
  }

  const store = getMetadataStore();
  const cfg = getReportingConfig();

  const lease = await store.locks.acquire(
    LEASE_NAME,
    LEASE_TTL_MS,
    workerInstanceId,
  );
  if (!lease) {
    return 0;
  }

  let started = 0;
  try {
    await store.reportJobs.recoverOrphanedRunningJobs({
      allowedTypes: DATA_EXPORT_JOB_TYPES,
      staleThresholdMs: opts?.staleThresholdMs ?? STALE_RUNNING_THRESHOLD_MS,
      activeWorkerId: workerInstanceId,
    });

    const availableSlots = Math.max(
      0,
      cfg.runnerConcurrency - activeJobIds.size,
    );
    if (availableSlots === 0) {
      return 0;
    }

    const queued = await store.reportJobs.listQueued(
      DATA_EXPORT_JOB_TYPES,
      availableSlots * 2,
    );

    const tasks: Promise<void>[] = [];
    for (const candidate of queued) {
      if (started >= availableSlots) break;
      if (activeJobIds.has(candidate.id)) continue;

      const claimed = await store.reportJobs.tryClaimJob(
        candidate.id,
        workerInstanceId,
      );
      if (!claimed) continue;

      started += 1;
      activeJobIds.add(claimed.id);
      tasks.push(
        executeClaimedDataExportJob(claimed)
          .then(() => undefined)
          .catch(err => {
            logger.error(
              { err, jobId: claimed.id },
              'Unhandled error in report job execution',
            );
          })
          .finally(() => {
            activeJobIds.delete(claimed.id);
          }),
      );
    }

    await Promise.all(tasks);
    return started;
  } finally {
    await store.locks.release(lease).catch(() => undefined);
  }
}

export function wakeReportRunner(): void {
  if (drainInFlight) return;
  drainInFlight = (async () => {
    try {
      while ((await drainReportJobsOnce()) > 0) {
        // Keep draining while queued jobs remain
      }
    } catch (err) {
      logger.warn({ err }, 'Report runner drain tick failed');
    } finally {
      drainInFlight = null;
    }
  })();
}
