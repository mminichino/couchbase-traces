import { z } from 'zod';

import { compileSafeUserRegex } from '@/fileUpload/logPatterns';

export const SsoProviderTypeSchema = z.enum(['oidc', 'saml']);
export type SsoProviderType = z.infer<typeof SsoProviderTypeSchema>;

export const OidcClientAuthMethodSchema = z.enum([
  'client_secret_basic',
  'client_secret_post',
  'private_key_jwt',
]);
export type OidcClientAuthMethod = z.infer<typeof OidcClientAuthMethodSchema>;

export const OidcSigningAlgSchema = z.enum([
  'RS256',
  'RS384',
  'RS512',
  'ES256',
  'ES384',
  'ES512',
  'PS256',
  'PS384',
  'PS512',
]);
export type OidcSigningAlg = z.infer<typeof OidcSigningAlgSchema>;

export const DEFAULT_OIDC_SIGNING_ALGS: readonly OidcSigningAlg[] = [
  'RS256',
  'RS384',
  'RS512',
  'ES256',
  'ES384',
  'PS256',
];

export const GroupMatchTypeSchema = z.enum(['exact', 'glob', 'regex']);
export type GroupMatchType = z.infer<typeof GroupMatchTypeSchema>;

export const ClaimMappingSchema = z.object({
  subject: z.string().trim().min(1).max(256).default('sub'),
  email: z.string().trim().min(1).max(256).default('email'),
  emailVerified: z.string().trim().min(1).max(256).default('email_verified'),
  name: z.string().trim().min(1).max(256).default('name'),
  groups: z.string().trim().min(1).max(256).default('groups'),
  groupsDelimiter: z.string().max(8).optional(),
  extraAttributes: z
    .record(
      z
        .string()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[a-zA-Z0-9_.-]+$/),
      z.string().trim().min(1).max(256),
    )
    .default({}),
});
export type ClaimMapping = z.infer<typeof ClaimMappingSchema>;

export const GroupMappingRuleSchema = z
  .object({
    groupPattern: z.string().trim().min(1).max(256),
    matchType: GroupMatchTypeSchema.default('exact'),
    teamId: z.string().trim().min(1),
    roleIds: z.array(z.string().trim().min(1)).default([]),
  })
  .superRefine((rule, ctx) => {
    if (rule.matchType === 'regex') {
      try {
        compileSafeUserRegex(rule.groupPattern, 'group pattern');
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['groupPattern'],
          message: 'Invalid regular expression in group pattern',
        });
      }
    }
  });
export type GroupMappingRule = z.infer<typeof GroupMappingRuleSchema>;

export const OidcProviderInputSchema = z.object({
  issuerUrl: z.string().trim().url('Issuer URL must be a valid URL'),
  discoveryUrl: z.string().trim().url().optional(),
  authorizationUrlOverride: z.string().trim().url().optional(),
  endSessionUrlOverride: z.string().trim().url().optional(),
  clientId: z.string().trim().min(1, 'Client ID is required').max(256),
  clientAuthMethod: OidcClientAuthMethodSchema.default('client_secret_basic'),
  clientSecret: z.string().min(1).max(4096).optional(),
  privateKeyJwt: z.string().min(1).max(16384).optional(),
  privateKeyJwtKid: z.string().trim().max(256).optional(),
  privateKeyJwtAlg: OidcSigningAlgSchema.default('RS256'),
  scopes: z
    .array(z.string().trim().min(1).max(64))
    .min(1)
    .default(['openid', 'profile', 'email']),
  fetchUserInfo: z.boolean().default(true),
  idTokenSigningAlgs: z
    .array(OidcSigningAlgSchema)
    .min(1)
    .default([...DEFAULT_OIDC_SIGNING_ALGS]),
  rpInitiatedLogout: z.boolean().default(false),
  postLogoutRedirectUri: z.string().trim().url().optional(),
});
export type OidcProviderInput = z.infer<typeof OidcProviderInputSchema>;

export const OidcProviderApiSchema = OidcProviderInputSchema.omit({
  clientSecret: true,
  privateKeyJwt: true,
}).extend({
  hasClientSecret: z.boolean(),
  hasPrivateKeyJwt: z.boolean(),
});
export type OidcProviderApi = z.infer<typeof OidcProviderApiSchema>;

export const SamlSecurityFlagsSchema = z.object({
  wantAssertionsSigned: z.boolean().default(true),
  wantAuthnResponseSigned: z.boolean().default(false),
  signAuthnRequests: z.boolean().default(false),
  spEncryptionEnabled: z.boolean().default(false),
  allowSha1Signatures: z.boolean().default(false),
  sloEnabled: z.boolean().default(false),
  allowIdpInitiated: z.boolean().default(false),
});

export const SamlProviderInputSchema = z
  .object({
    idpEntityId: z.string().trim().min(1).max(512),
    idpSsoUrl: z.string().trim().url(),
    idpSloUrl: z.string().trim().url().optional(),
    idpMetadataUrl: z.string().trim().url().optional(),
    idpCertificatesPem: z.array(z.string().trim().min(1)).min(1),
    spEntityId: z.string().trim().min(1).max(512),
    spSigningKeyPem: z.string().min(1).optional(),
    spSigningCertPem: z.string().min(1).optional(),
    spSecondarySigningKeyPem: z.string().min(1).nullable().optional(),
    spSecondarySigningCertPem: z.string().min(1).nullable().optional(),
    nameIdFormat: z
      .string()
      .trim()
      .min(1)
      .default('urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress'),
    defaultRelayState: z.string().trim().max(512).optional(),
    acceptedClockSkewMs: z.number().int().min(0).max(300_000).default(60_000),
  })
  .merge(SamlSecurityFlagsSchema);
export type SamlProviderInput = z.infer<typeof SamlProviderInputSchema>;

export const SamlProviderApiSchema = SamlProviderInputSchema.omit({
  spSigningKeyPem: true,
  spSecondarySigningKeyPem: true,
}).extend({
  hasSpSigningKey: z.boolean(),
  hasSpSecondarySigningKey: z.boolean(),
  idpMetadataLastRefreshedAt: z.string().nullable().optional(),
});
export type SamlProviderApi = z.infer<typeof SamlProviderApiSchema>;

export const AuthProviderErrorSummarySchema = z.object({
  at: z.string(),
  code: z.string(),
  message: z.string(),
});
export type AuthProviderErrorSummary = z.infer<
  typeof AuthProviderErrorSummarySchema
>;

const AuthProviderCommonSchema = z.object({
  type: SsoProviderTypeSchema,
  name: z.string().trim().min(1, 'Provider name is required').max(100),
  buttonLabel: z.string().trim().max(100).optional(),
  enabled: z.boolean().default(true),
  order: z.number().int().min(0).max(10_000).default(0),
  jitProvisioning: z.boolean().default(true),
  linkByVerifiedEmail: z.boolean().default(false),
  trustUnverifiedEmail: z.boolean().default(false),
  allowedEmailDomains: z
    .array(z.string().trim().toLowerCase().min(1).max(255))
    .default([]),
  claimMapping: ClaimMappingSchema.default({}),
  groupMappings: z.array(GroupMappingRuleSchema).default([]),
  defaultTeamId: z.string().trim().min(1).nullable().default(null),
  defaultRoleIds: z.array(z.string().trim().min(1)).default([]),
});

export const CreateAuthProviderBodySchema = AuthProviderCommonSchema.extend({
  oidc: OidcProviderInputSchema.optional(),
  saml: SamlProviderInputSchema.optional(),
}).superRefine((val, ctx) => {
  if (val.type === 'oidc') {
    if (!val.oidc) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['oidc'],
        message: 'OIDC configuration is required when type is oidc',
      });
      return;
    }
    if (
      (val.oidc.clientAuthMethod === 'client_secret_basic' ||
        val.oidc.clientAuthMethod === 'client_secret_post') &&
      !val.oidc.clientSecret
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['oidc', 'clientSecret'],
        message: 'Client secret is required for client secret authentication',
      });
    }
    if (
      val.oidc.clientAuthMethod === 'private_key_jwt' &&
      !val.oidc.privateKeyJwt
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['oidc', 'privateKeyJwt'],
        message: 'Private key is required for private_key_jwt authentication',
      });
    }
  } else if (val.type === 'saml') {
    if (!val.saml) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['saml'],
        message: 'SAML configuration is required when type is saml',
      });
      return;
    }
    if (!val.saml.wantAssertionsSigned && !val.saml.wantAuthnResponseSigned) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['saml', 'wantAssertionsSigned'],
        message:
          'At least one of wantAssertionsSigned or wantAuthnResponseSigned must be enabled',
      });
    }
    if (val.saml.allowIdpInitiated && !val.saml.defaultRelayState?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['saml', 'defaultRelayState'],
        message:
          'defaultRelayState is required when IdP-initiated login is enabled',
      });
    }
  }
});
export type CreateAuthProviderBody = z.infer<
  typeof CreateAuthProviderBodySchema
>;

export const UpdateAuthProviderBodySchema = AuthProviderCommonSchema.omit({
  type: true,
})
  .partial()
  .extend({
    oidc: OidcProviderInputSchema.partial().optional(),
    saml: SamlProviderInputSchema.partial().optional(),
  })
  .refine(body => Object.keys(body).length > 0, {
    message: 'At least one field must be provided',
  });
export type UpdateAuthProviderBody = z.infer<
  typeof UpdateAuthProviderBodySchema
>;

export const AuthProviderApiSchema = AuthProviderCommonSchema.extend({
  id: z.string(),
  buttonLabel: z.string(),
  oidc: OidcProviderApiSchema.optional(),
  saml: SamlProviderApiSchema.optional(),
  lastError: AuthProviderErrorSummarySchema.nullable(),
  lastSuccessAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AuthProviderApi = z.infer<typeof AuthProviderApiSchema>;

export const PublicAuthProviderSchema = z.object({
  id: z.string(),
  type: SsoProviderTypeSchema,
  name: z.string(),
  buttonLabel: z.string(),
  order: z.number().int(),
  loginPath: z.string(),
});
export type PublicAuthProvider = z.infer<typeof PublicAuthProviderSchema>;

export const LocalLoginPolicySchema = z.enum(['all', 'superusers']);
export type LocalLoginPolicy = z.infer<typeof LocalLoginPolicySchema>;

export const PublicAuthConfigResponseSchema = z.object({
  providers: z.array(PublicAuthProviderSchema),
  localLoginPolicy: LocalLoginPolicySchema,
});
export type PublicAuthConfigResponse = z.infer<
  typeof PublicAuthConfigResponseSchema
>;

export const SsoProviderTestResultSchema = z.object({
  ok: z.boolean(),
  issuer: z.string().optional(),
  authorizationEndpoint: z.string().optional(),
  tokenEndpoint: z.string().optional(),
  userinfoEndpoint: z.string().optional(),
  endSessionEndpoint: z.string().optional(),
  jwksKeyCount: z.number().int().nonnegative().optional(),
  idpEntityId: z.string().optional(),
  idpSsoUrl: z.string().optional(),
  idpCertCount: z.number().int().nonnegative().optional(),
  idpCertEarliestNotAfter: z.string().optional(),
  error: z.string().optional(),
});
export type SsoProviderTestResult = z.infer<typeof SsoProviderTestResultSchema>;

export const UserIdentitySummarySchema = z.object({
  providerId: z.string(),
  providerName: z.string(),
  providerType: SsoProviderTypeSchema,
  subject: z.string(),
  lastLoginAt: z.string(),
});
export type UserIdentitySummary = z.infer<typeof UserIdentitySummarySchema>;
