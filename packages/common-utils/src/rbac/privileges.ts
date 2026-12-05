import { z } from 'zod';

export const FEATURE_LEVELS = ['none', 'read', 'all'] as const;
export const FeatureLevelSchema = z.enum(FEATURE_LEVELS);
export type FeatureLevel = z.infer<typeof FeatureLevelSchema>;

export const FEATURE_KEYS = [
  'search',
  'charts',
  'dashboards',
  'traces',
  'sessions',
  'presetViews',
  'alerts',
  'webhooks',
  'sources',
  'apiKeys',
  'ai',
  'mcp',
  'clusterMonitor',
  'iac',
  'fileUpload',
  'rawQuery',
] as const;

export const FeatureKeySchema = z.enum(FEATURE_KEYS);
export type FeatureKey = z.infer<typeof FeatureKeySchema>;

export const SUB_FEATURE_KEYS = [
  'searchExportData',
  'dashboardsExportData',
  'dashboardsExportPdf',
] as const;

export const SubFeatureKeySchema = z.enum(SUB_FEATURE_KEYS);
export type SubFeatureKey = z.infer<typeof SubFeatureKeySchema>;

export const SubFeaturesSchema = z.object({
  searchExportData: z.boolean().default(false),
  dashboardsExportData: z.boolean().default(false),
  dashboardsExportPdf: z.boolean().default(false),
});
export type SubFeatures = z.infer<typeof SubFeaturesSchema>;

export const TeamAdminSchema = z.object({
  manageTeam: z.boolean().default(false),
  manageSecurity: z.boolean().default(false),
});
export type TeamAdmin = z.infer<typeof TeamAdminSchema>;

export const DATA_PRIVILEGES = [
  'read',
  'createDoc',
  'write',
  'delete',
  'manage',
] as const;

export const DataPrivilegeSchema = z.enum(DATA_PRIVILEGES);
export type DataPrivilege = z.infer<typeof DataPrivilegeSchema>;

export const FieldGrantSchema = z.object({
  allow: z.array(z.string().min(1).max(256)).min(1).max(200),
  except: z.array(z.string().min(1).max(256)).max(200).optional(),
});
export type FieldGrant = z.infer<typeof FieldGrantSchema>;

export const RowFilterSpecSchema = z.object({
  language: z.enum(['lucene', 'sqlpp']),
  expression: z.string().min(1).max(4096),
});
export type RowFilterSpec = z.infer<typeof RowFilterSpecSchema>;

export const SourceGrantSchema = z
  .object({
    sourcePatterns: z
      .array(
        z
          .string()
          .min(1)
          .max(128)
          .regex(/^[a-zA-Z0-9*._ -]+$/, 'Invalid source pattern characters'),
      )
      .min(1)
      .max(100),
    privileges: z.array(DataPrivilegeSchema).min(1),
    rowFilter: RowFilterSpecSchema.nullish(),
    fieldGrant: FieldGrantSchema.nullish(),
  })
  .superRefine((grant, ctx) => {
    const isRestricted = grant.rowFilter != null || grant.fieldGrant != null;
    if (!isRestricted) return;
    const disallowed = grant.privileges.filter(
      p => p !== 'read' && p !== 'createDoc',
    );
    if (disallowed.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['privileges'],
        message: `Restricted source grants (with row filter or field grant) may only grant 'read' or 'createDoc' (found: ${disallowed.join(', ')})`,
      });
    }
  });
export type SourceGrant = z.infer<typeof SourceGrantSchema>;

export const FeaturesMapSchema = z.object({
  search: FeatureLevelSchema,
  charts: FeatureLevelSchema,
  dashboards: FeatureLevelSchema,
  traces: FeatureLevelSchema,
  sessions: FeatureLevelSchema,
  presetViews: FeatureLevelSchema,
  alerts: FeatureLevelSchema,
  webhooks: FeatureLevelSchema,
  sources: FeatureLevelSchema,
  apiKeys: FeatureLevelSchema,
  ai: FeatureLevelSchema,
  mcp: FeatureLevelSchema,
  clusterMonitor: FeatureLevelSchema,
  iac: FeatureLevelSchema,
  fileUpload: FeatureLevelSchema,
  rawQuery: FeatureLevelSchema,
});
export type FeaturesMap = z.infer<typeof FeaturesMapSchema>;

export const RoleDefinitionSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(64),
  description: z.string().max(512).default(''),
  builtIn: z.boolean(),
  superuser: z.boolean().default(false),
  features: FeaturesMapSchema,
  subFeatures: SubFeaturesSchema,
  teamAdmin: TeamAdminSchema,
  sourceGrants: z.array(SourceGrantSchema).default([]),
  systemKeyspaces: z.boolean().default(false),
});
export type RoleDefinition = z.infer<typeof RoleDefinitionSchema>;

export const PrincipalContextSchema = z.object({
  userId: z.string(),
  email: z.string(),
  name: z.string(),
  isSuperuser: z.boolean(),
  activeTeamId: z.string(),
  memberTeamIds: z.array(z.string()),
  attributes: z
    .record(z.string(), z.union([z.string(), z.array(z.string())]))
    .optional(),
});
export type PrincipalContext = z.infer<typeof PrincipalContextSchema>;

export const EffectivePrivilegesSchema = z.object({
  superuser: z.boolean(),
  roleIds: z.array(z.string()),
  features: FeaturesMapSchema,
  subFeatures: SubFeaturesSchema,
  teamAdmin: TeamAdminSchema,
  sourceGrants: z.array(SourceGrantSchema),
  systemKeyspaces: z.boolean(),
  principal: PrincipalContextSchema.optional(),
});
export type EffectivePrivileges = z.infer<typeof EffectivePrivilegesSchema>;
