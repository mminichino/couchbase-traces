import { z } from 'zod';

import type { Id } from '@/metadata/ids';
import { IsoDate } from '@/metadata/schemas/common';

export const DataTaskActionSchema = z.enum([
  'indices:data/write/delete/byquery',
  'indices:data/write/update/byquery',
]);
export type DataTaskAction = z.infer<typeof DataTaskActionSchema>;

export const DataTaskProgressSchema = z.object({
  total: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
  created: z.number().int().nonnegative(),
  deleted: z.number().int().nonnegative(),
  batches: z.number().int().nonnegative(),
  version_conflicts: z.number().int().nonnegative(),
  noops: z.number().int().nonnegative(),
  retries: z.object({
    bulk: z.number().int().nonnegative(),
    search: z.number().int().nonnegative(),
  }),
});
export type DataTaskProgress = z.infer<typeof DataTaskProgressSchema>;

export const DataTaskDocSchema = z.object({
  team: z.string(),
  createdBy: z.string(),
  action: DataTaskActionSchema,
  description: z.string(),
  targets: z.array(z.string()),
  completed: z.boolean(),
  cancelled: z.boolean().default(false),
  cancelRequested: z.boolean().default(false),
  startTimeMillis: z.number().int(),
  runningTimeNanos: z.number().int().nonnegative(),
  status: DataTaskProgressSchema,
  failures: z.array(z.record(z.string(), z.unknown())).default([]),
  error: z
    .object({
      type: z.string(),
      reason: z.string(),
    })
    .optional(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
});
export type DataTaskDoc = z.infer<typeof DataTaskDocSchema>;

export type DataTaskDocument = DataTaskDoc & {
  _id: Id;
  id: Id;
};
