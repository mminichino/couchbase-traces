import {
  AuthProviderErrorSummarySchema,
  ClaimMappingSchema,
  DEFAULT_OIDC_SIGNING_ALGS,
  GroupMappingRuleSchema,
  OidcClientAuthMethodSchema,
  OidcSigningAlgSchema,
  SamlSecurityFlagsSchema,
  SsoProviderTypeSchema,
} from '@couchbase-traces/common-utils/dist/sso';
import { z } from 'zod';

import { IsoDate } from './common';

export const OidcProviderDocConfigSchema = z.object({
  issuerUrl: z.string().url(),
  discoveryUrl: z.string().url().optional(),
  authorizationUrlOverride: z.string().url().optional(),
  endSessionUrlOverride: z.string().url().optional(),
  clientId: z.string().min(1),
  clientAuthMethod: OidcClientAuthMethodSchema.default('client_secret_basic'),
  clientSecretCiphertext: z.string().min(1).optional(),
  privateKeyJwtCiphertext: z.string().min(1).optional(),
  privateKeyJwtKid: z.string().optional(),
  privateKeyJwtAlg: OidcSigningAlgSchema.default('RS256'),
  scopes: z.array(z.string().min(1)).default(['openid', 'profile', 'email']),
  fetchUserInfo: z.boolean().default(true),
  idTokenSigningAlgs: z
    .array(OidcSigningAlgSchema)
    .default([...DEFAULT_OIDC_SIGNING_ALGS]),
  rpInitiatedLogout: z.boolean().default(false),
  postLogoutRedirectUri: z.string().url().optional(),
});
export type OidcProviderDocConfig = z.infer<typeof OidcProviderDocConfigSchema>;

export const SamlProviderDocConfigSchema = z
  .object({
    idpEntityId: z.string().min(1),
    idpSsoUrl: z.string().url(),
    idpSloUrl: z.string().url().optional(),
    idpMetadataUrl: z.string().url().optional(),
    idpMetadataLastRefreshedAt: IsoDate.nullable().optional(),
    idpCertificatesPem: z.array(z.string().min(1)).min(1),
    spEntityId: z.string().min(1),
    spSigningKeyCiphertext: z.string().min(1).optional(),
    spSigningCertPem: z.string().min(1).optional(),
    spSecondarySigningKeyCiphertext: z.string().min(1).nullable().optional(),
    spSecondarySigningCertPem: z.string().min(1).nullable().optional(),
    nameIdFormat: z.string().min(1),
    defaultRelayState: z.string().optional(),
    acceptedClockSkewMs: z.number().int().min(0).default(60_000),
  })
  .merge(SamlSecurityFlagsSchema);
export type SamlProviderDocConfig = z.infer<typeof SamlProviderDocConfigSchema>;

export const AuthProviderDocSchema = z.object({
  type: SsoProviderTypeSchema,
  name: z.string().min(1),
  buttonLabel: z.string().optional(),
  enabled: z.boolean().default(true),
  order: z.number().int().default(0),
  jitProvisioning: z.boolean().default(true),
  linkByVerifiedEmail: z.boolean().default(false),
  trustUnverifiedEmail: z.boolean().default(false),
  allowedEmailDomains: z.array(z.string()).default([]),
  claimMapping: ClaimMappingSchema.default({}),
  groupMappings: z.array(GroupMappingRuleSchema).default([]),
  defaultTeamId: z.string().nullable().default(null),
  defaultRoleIds: z.array(z.string()).default([]),
  oidc: OidcProviderDocConfigSchema.optional(),
  saml: SamlProviderDocConfigSchema.optional(),
  lastError: AuthProviderErrorSummarySchema.nullable().default(null),
  lastSuccessAt: IsoDate.nullable().default(null),
  createdAt: IsoDate,
  updatedAt: IsoDate,
});

export type AuthProviderDoc = z.infer<typeof AuthProviderDocSchema>;
