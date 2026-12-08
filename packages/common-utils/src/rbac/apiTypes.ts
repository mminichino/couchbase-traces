import { z } from 'zod';

import { UserIdentitySummarySchema } from '@/sso/types';

import {
  FeaturesMapSchema,
  FieldGrantSchema,
  RoleDefinitionSchema,
  RowFilterSpecSchema,
  SourceGrantSchema,
  SubFeaturesSchema,
  TeamAdminSchema,
} from './privileges';

export const RoleNameSchema = z
  .string()
  .trim()
  .min(1, 'Role name is required')
  .max(64, 'Role name must be at most 64 characters')
  .regex(
    /^[a-zA-Z0-9][a-zA-Z0-9 _.-]{0,63}$/,
    'Role name may contain letters, numbers, spaces, hyphens, underscores, and dots',
  );

export const CreateRoleBodySchema = z.object({
  name: RoleNameSchema,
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
});
export type CreateRoleBody = z.infer<typeof CreateRoleBodySchema>;

export const UpdateRoleBodySchema = CreateRoleBodySchema.partial().refine(
  body => Object.keys(body).length > 0,
  { message: 'At least one field must be provided' },
);
export type UpdateRoleBody = z.infer<typeof UpdateRoleBodySchema>;

export const RoleApiResponseSchema = RoleDefinitionSchema.extend({
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type RoleApiResponse = z.infer<typeof RoleApiResponseSchema>;

export const SecurityUserMembershipSchema = z.object({
  teamId: z.string(),
  teamName: z.string(),
  roleIds: z.array(z.string()),
  origin: z.string().optional(),
  providerName: z.string().optional(),
});
export type SecurityUserMembership = z.infer<
  typeof SecurityUserMembershipSchema
>;

export const SecurityUserApiSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  isSuperuser: z.boolean(),
  isDisabled: z.boolean(),
  hasPasswordAuth: z.boolean(),
  defaultTeam: z.string().nullable(),
  memberships: z.array(SecurityUserMembershipSchema),
  identities: z.array(UserIdentitySummarySchema).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type SecurityUserApi = z.infer<typeof SecurityUserApiSchema>;

export const SecurityCreateUserBodySchema = z.object({
  email: z.string().trim().email(),
  name: z.string().trim().max(100).optional(),
  password: z.string().min(8).max(128),
  isSuperuser: z.boolean().default(false),
  memberships: z
    .array(
      z.object({
        teamId: z.string().min(1),
        roleIds: z.array(z.string().min(1)).default(['editor']),
      }),
    )
    .min(1, 'At least one team membership is required'),
});
export type SecurityCreateUserBody = z.infer<
  typeof SecurityCreateUserBodySchema
>;

export const SecurityUpdateUserBodySchema = z.object({
  name: z.string().trim().max(100).optional(),
  isSuperuser: z.boolean().optional(),
  isDisabled: z.boolean().optional(),
  newPassword: z.string().min(8).max(128).optional(),
  attributes: z
    .record(z.string(), z.union([z.string(), z.array(z.string())]))
    .optional(),
});
export type SecurityUpdateUserBody = z.infer<
  typeof SecurityUpdateUserBodySchema
>;

export const SecurityUpsertMembershipBodySchema = z.object({
  teamId: z.string().min(1),
  userId: z.string().min(1),
  roleIds: z.array(z.string().min(1)).default([]),
});
export type SecurityUpsertMembershipBody = z.infer<
  typeof SecurityUpsertMembershipBodySchema
>;

export const AuditActorTypeSchema = z.enum([
  'user',
  'org_key',
  'system',
  'anonymous',
]);
export type AuditActorType = z.infer<typeof AuditActorTypeSchema>;

export const AuditOutcomeSchema = z.enum(['allow', 'deny', 'error']);
export type AuditOutcome = z.infer<typeof AuditOutcomeSchema>;

export const AuditLogEntrySchema = z.object({
  id: z.string(),
  timestamp: z.number(),
  actorId: z.string().nullable(),
  actorEmail: z.string().nullable(),
  actorType: AuditActorTypeSchema,
  teamId: z.string().nullable(),
  action: z.string(),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  outcome: AuditOutcomeSchema,
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  details: z.record(z.string(), z.unknown()),
});
export type AuditLogEntry = z.infer<typeof AuditLogEntrySchema>;

export const AuditLogQuerySchema = z.object({
  teamId: z.string().optional(),
  actorEmail: z.string().optional(),
  action: z.string().optional(),
  outcome: AuditOutcomeSchema.optional(),
  fromMs: z.coerce.number().int().nonnegative().optional(),
  toMs: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  /** Opaque; take it from `nextCursor` of the previous page. */
  cursor: z.string().max(512).optional(),
});
export type AuditLogQuery = z.infer<typeof AuditLogQuerySchema>;

export const RolePreviewPrincipalSchema = z.object({
  email: z.string().max(256).optional(),
  name: z.string().max(128).optional(),
  teams: z.array(z.string().max(128)).max(100).optional(),
  attributes: z
    .record(z.string(), z.union([z.string(), z.array(z.string())]))
    .optional(),
});
export type RolePreviewPrincipal = z.infer<typeof RolePreviewPrincipalSchema>;

export const RolePreviewBodySchema = z.object({
  sourceId: z.string().min(1),
  rowFilter: RowFilterSpecSchema.nullish(),
  fieldGrant: FieldGrantSchema.nullish(),
  sourceGrants: z.array(SourceGrantSchema).max(100).optional(),
  previewPrincipal: RolePreviewPrincipalSchema.optional(),
  dryRun: z.boolean().optional().default(false),
  limit: z.coerce.number().int().min(1).max(20).default(5),
});
export type RolePreviewBody = z.infer<typeof RolePreviewBodySchema>;

export const RolePreviewResponseSchema = z.object({
  valid: z.boolean(),
  error: z.string().optional(),
  unrestrictedRows: z.boolean().optional(),
  unrestrictedFields: z.boolean().optional(),
  renderedSql: z.string().optional(),
  visibleColumns: z.array(z.string()).optional(),
  alwaysAllowedFields: z.array(z.string()).optional(),
  sampleRows: z.array(z.record(z.string(), z.unknown())).optional(),
});
export type RolePreviewResponse = z.infer<typeof RolePreviewResponseSchema>;
