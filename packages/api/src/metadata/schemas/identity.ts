import { z } from 'zod';

import { isValidId } from '@/metadata/ids';

import { IsoDate } from './common';

export const IdentityDocSchema = z.object({
  providerId: z.string().refine(isValidId, 'Invalid providerId'),
  subject: z.string().min(1),
  userId: z.string().refine(isValidId, 'Invalid userId'),
  email: z.string().optional(),
  name: z.string().optional(),
  lastGroups: z.array(z.string()).default([]),
  lastLoginAt: IsoDate,
  createdAt: IsoDate,
  updatedAt: IsoDate,
});

export type IdentityDoc = z.infer<typeof IdentityDocSchema>;
