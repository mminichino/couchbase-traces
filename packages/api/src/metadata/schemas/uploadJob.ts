import {
  UploadJobStatusSchema,
  UploadMappingSchema,
  UploadRowErrorSchema,
} from '@couchbase-traces/common-utils/dist/fileUpload';
import { z } from 'zod';

import type { Id } from '@/metadata/ids';
import { IsoDate } from '@/metadata/schemas/common';

export const UploadJobDocSchema = z.object({
  team: z.string(),
  createdBy: z.string(),
  sessionId: z.string(),
  fileName: z.string(),
  fileBytes: z.number().int().nonnegative(),
  gzipped: z.boolean().default(false),
  targetSourceId: z.string(),
  targetSourceName: z.string(),
  targetSourceAlias: z.string(),
  createdNewSource: z.boolean().default(false),
  ttlSeconds: z.number().int().positive().optional(),
  mapping: UploadMappingSchema,
  status: UploadJobStatusSchema,
  cancelRequested: z.boolean().default(false),
  bytesProcessed: z.number().int().nonnegative().default(0),
  rowsRead: z.number().int().nonnegative().default(0),
  rowsWritten: z.number().int().nonnegative().default(0),
  rowsFailed: z.number().int().nonnegative().default(0),
  errorSample: z.array(UploadRowErrorSchema).max(500).default([]),
  minTimestampIso: z.string().optional(),
  maxTimestampIso: z.string().optional(),
  errorMessage: z.string().optional(),
  startedAt: IsoDate.optional(),
  completedAt: IsoDate.optional(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
});
export type UploadJobDoc = z.infer<typeof UploadJobDocSchema>;

export type UploadJobDocument = UploadJobDoc & {
  _id: Id;
  id: Id;
};
