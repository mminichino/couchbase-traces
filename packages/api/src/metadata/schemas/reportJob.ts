import {
  ReportOptionsSchema,
  ReportProgressSchema,
  ReportSourceObjectSchema,
  ReportStatusSchema,
  ReportTypeSchema,
} from '@couchbase-traces/common-utils/dist/reporting/types';
import { z } from 'zod';

import { IsoDate } from './common';

export const ReportJobDocSchema = z.object({
  team: z.string().min(1),
  ownerId: z.string().min(1),
  ownerEmail: z.string().optional(),
  ownerName: z.string().optional(),
  type: ReportTypeSchema,
  sourceObject: ReportSourceObjectSchema,
  options: ReportOptionsSchema,
  status: ReportStatusSchema,
  progress: ReportProgressSchema,
  fileName: z.string().min(1),
  contentType: z.string().min(1),
  sizeBytes: z.number().int().nonnegative().default(0),
  rowCount: z.number().int().nonnegative().default(0),
  truncated: z.boolean().default(false),
  chunkCount: z.number().int().nonnegative().default(0),
  error: z.string().nullable().default(null),
  workerId: z.string().nullable().default(null),
  attempts: z.number().int().nonnegative().default(0),
  maxAttempts: z.number().int().positive().default(3),
  startedAt: IsoDate.nullable().default(null),
  completedAt: IsoDate.nullable().default(null),
  expiresAt: IsoDate,
  createdAt: IsoDate,
  updatedAt: IsoDate,
});

export type ReportJobDoc = z.infer<typeof ReportJobDocSchema>;

export type ReportJobDocument = ReportJobDoc & {
  _id: string;
  id: string;
};
