import logger from '@/utils/logger';

import { resumeIncompleteUploadJobs } from './jobRunner';
import { sweepAbandonedUploads } from './tempStorage';

const SWEEP_INTERVAL_MS = 60 * 60 * 1000; // hourly

let sweepTimer: NodeJS.Timeout | undefined;

function safeLogWarn(obj: Record<string, unknown>, msg: string): void {
  if (typeof logger?.warn === 'function') {
    logger.warn(obj, msg);
  }
}

export async function startUploadMaintenance(): Promise<void> {
  try {
    const resumed = await resumeIncompleteUploadJobs();
    if (resumed.length > 0 && typeof logger?.info === 'function') {
      logger.info(
        { count: resumed.length, jobIds: resumed },
        'Resumed incomplete upload jobs after startup',
      );
    }
  } catch (err) {
    safeLogWarn({ err }, 'Failed to resume incomplete upload jobs on startup');
  }

  try {
    await sweepAbandonedUploads();
  } catch (err) {
    safeLogWarn({ err }, 'Initial upload temp sweep failed');
  }

  if (!sweepTimer) {
    sweepTimer = setInterval(() => {
      sweepAbandonedUploads().catch(err =>
        safeLogWarn({ err }, 'Scheduled upload temp sweep failed'),
      );
    }, SWEEP_INTERVAL_MS);
    sweepTimer.unref();
  }
}

export function stopUploadMaintenance(): void {
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = undefined;
  }
}
