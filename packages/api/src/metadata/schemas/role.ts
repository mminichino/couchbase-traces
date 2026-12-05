import {
  FeaturesMapSchema,
  type RoleDefinition,
  SourceGrantSchema,
  SubFeaturesSchema,
  TeamAdminSchema,
} from '@couchbase-traces/common-utils/dist/rbac';
import { z } from 'zod';

import type { Id } from '@/metadata/ids';
import { IsoDate, toDate } from '@/metadata/schemas/common';

export const RoleDocSchema = z.object({
  name: z.string().min(1).max(64),
  description: z.string().max(512).default(''),
  features: FeaturesMapSchema,
  subFeatures: SubFeaturesSchema.default({
    searchExportData: false,
    dashboardsExportData: false,
    dashboardsExportPdf: false,
  }),
  teamAdmin: TeamAdminSchema.default({
    manageTeam: false,
    manageSecurity: false,
  }),
  sourceGrants: z.array(SourceGrantSchema).default([]),
  systemKeyspaces: z.boolean().default(false),
  createdBy: z.string().nullable().default(null),
  updatedBy: z.string().nullable().default(null),
  createdAt: IsoDate,
  updatedAt: IsoDate,
});

export type RoleDoc = z.infer<typeof RoleDocSchema>;

export interface IRole extends RoleDefinition {
  _id: Id;
  createdBy: Id | null;
  updatedBy: Id | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export function toRole(id: Id, doc: RoleDoc): IRole {
  return {
    _id: id,
    id,
    name: doc.name,
    description: doc.description,
    builtIn: false,
    superuser: false,
    features: doc.features,
    subFeatures: doc.subFeatures,
    teamAdmin: doc.teamAdmin,
    sourceGrants: doc.sourceGrants,
    systemKeyspaces: doc.systemKeyspaces,
    createdBy: doc.createdBy,
    updatedBy: doc.updatedBy,
    createdAt: toDate(doc.createdAt),
    updatedAt: toDate(doc.updatedAt),
  };
}
