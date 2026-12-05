import logger from '@/utils/logger';

import { drainReportJobsOnce } from './jobRunner';

const REPORT_POLL_INTERVAL_MS = 5_000;

let pollTimer: NodeJS.Timeout | null = null;

export async function startReportingMaintenance(): Promise<void> {
  if (pollTimer) return;
  try {
    await drainReportJobsOnce({ staleThresholdMs: 0 });
  } catch (err) {
    logger.warn({ err }, 'Initial report job recovery tick failed');
  }
  pollTimer = setInterval(() => {
    drainReportJobsOnce().catch(err => {
      logger.warn({ err }, 'Periodic report job poll failed');
    });
  }, REPORT_POLL_INTERVAL_MS);
  pollTimer.unref();
}

export function stopReportingMaintenance(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}
