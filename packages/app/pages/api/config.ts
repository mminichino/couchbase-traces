import type { NextApiRequest, NextApiResponse } from 'next';

import {
  CBT_API_KEY,
  CBT_COLLECTOR_URL,
  CBT_EXPORTER_ENABLED,
  CBT_LOGS_COLLECTOR_URL,
  CBT_METRICS_COLLECTOR_URL,
  CBT_SERVICE_NAME,
  CBT_TRACES_COLLECTOR_URL,
} from '@/config';
import type { NextApiConfigResponseData } from '@/types';

export default function handler(
  req: NextApiRequest,
  res: NextApiResponse<NextApiConfigResponseData>,
) {
  res.status(200).json({
    apiKey: CBT_EXPORTER_ENABLED ? CBT_API_KEY : undefined,
    collectorUrl: CBT_COLLECTOR_URL,
    collectorTracesUrl: CBT_TRACES_COLLECTOR_URL,
    collectorMetricsUrl: CBT_METRICS_COLLECTOR_URL,
    collectorLogsUrl: CBT_LOGS_COLLECTOR_URL,
    serviceName: CBT_SERVICE_NAME,
    appVersion: process.env.NEXT_PUBLIC_APP_VERSION,
  });
}
