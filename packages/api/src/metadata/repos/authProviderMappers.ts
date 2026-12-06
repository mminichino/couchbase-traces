import type {
  AuthProviderApi,
  OidcProviderInput,
  PublicAuthProvider,
  SamlProviderInput,
} from '@couchbase-traces/common-utils/dist/sso';

import type { Id } from '@/metadata/ids';
import type {
  AuthProviderDoc,
  OidcProviderDocConfig,
  SamlProviderDocConfig,
} from '@/metadata/schemas/authProvider';
import { toDate } from '@/metadata/schemas/common';
import { decryptToken, encryptToken } from '@/utils/tokenEncryption';

export type IAuthProvider = Omit<
  AuthProviderDoc,
  'createdAt' | 'updatedAt' | 'lastSuccessAt'
> & {
  _id: Id;
  lastSuccessAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export function toAuthProvider(id: Id, doc: AuthProviderDoc): IAuthProvider {
  return {
    ...doc,
    _id: id,
    lastSuccessAt: toDate(doc.lastSuccessAt) ?? null,
    createdAt: toDate(doc.createdAt),
    updatedAt: toDate(doc.updatedAt),
  };
}

export function defaultButtonLabel(name: string, custom?: string): string {
  const trimmed = custom?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : `Continue with ${name}`;
}

export function authProviderToApi(provider: IAuthProvider): AuthProviderApi {
  return {
    id: provider._id,
    type: provider.type,
    name: provider.name,
    buttonLabel: defaultButtonLabel(provider.name, provider.buttonLabel),
    enabled: provider.enabled,
    order: provider.order,
    jitProvisioning: provider.jitProvisioning,
    linkByVerifiedEmail: provider.linkByVerifiedEmail,
    trustUnverifiedEmail: provider.trustUnverifiedEmail,
    allowedEmailDomains: provider.allowedEmailDomains,
    claimMapping: provider.claimMapping,
    groupMappings: provider.groupMappings,
    defaultTeamId: provider.defaultTeamId,
    defaultRoleIds: provider.defaultRoleIds,
    oidc: provider.oidc
      ? {
          issuerUrl: provider.oidc.issuerUrl,
          discoveryUrl: provider.oidc.discoveryUrl,
          authorizationUrlOverride: provider.oidc.authorizationUrlOverride,
          endSessionUrlOverride: provider.oidc.endSessionUrlOverride,
          clientId: provider.oidc.clientId,
          clientAuthMethod: provider.oidc.clientAuthMethod,
          privateKeyJwtKid: provider.oidc.privateKeyJwtKid,
          privateKeyJwtAlg: provider.oidc.privateKeyJwtAlg,
          scopes: provider.oidc.scopes,
          fetchUserInfo: provider.oidc.fetchUserInfo,
          idTokenSigningAlgs: provider.oidc.idTokenSigningAlgs,
          rpInitiatedLogout: provider.oidc.rpInitiatedLogout,
          postLogoutRedirectUri: provider.oidc.postLogoutRedirectUri,
          hasClientSecret: Boolean(provider.oidc.clientSecretCiphertext),
          hasPrivateKeyJwt: Boolean(provider.oidc.privateKeyJwtCiphertext),
        }
      : undefined,
    saml: provider.saml
      ? {
          idpEntityId: provider.saml.idpEntityId,
          idpSsoUrl: provider.saml.idpSsoUrl,
          idpSloUrl: provider.saml.idpSloUrl,
          idpMetadataUrl: provider.saml.idpMetadataUrl,
          idpMetadataLastRefreshedAt:
            provider.saml.idpMetadataLastRefreshedAt ?? null,
          idpCertificatesPem: provider.saml.idpCertificatesPem,
          spEntityId: provider.saml.spEntityId,
          spSigningCertPem: provider.saml.spSigningCertPem,
          spSecondarySigningCertPem:
            provider.saml.spSecondarySigningCertPem ?? null,
          nameIdFormat: provider.saml.nameIdFormat,
          wantAssertionsSigned: provider.saml.wantAssertionsSigned,
          wantAuthnResponseSigned: provider.saml.wantAuthnResponseSigned,
          signAuthnRequests: provider.saml.signAuthnRequests ?? false,
          spEncryptionEnabled: provider.saml.spEncryptionEnabled ?? false,
          allowSha1Signatures: provider.saml.allowSha1Signatures ?? false,
          sloEnabled: provider.saml.sloEnabled ?? false,
          allowIdpInitiated: provider.saml.allowIdpInitiated,
          defaultRelayState: provider.saml.defaultRelayState,
          acceptedClockSkewMs: provider.saml.acceptedClockSkewMs,
          hasSpSigningKey: Boolean(provider.saml.spSigningKeyCiphertext),
          hasSpSecondarySigningKey: Boolean(
            provider.saml.spSecondarySigningKeyCiphertext,
          ),
        }
      : undefined,
    lastError: provider.lastError,
    lastSuccessAt: provider.lastSuccessAt
      ? provider.lastSuccessAt.toISOString()
      : null,
    createdAt: provider.createdAt.toISOString(),
    updatedAt: provider.updatedAt.toISOString(),
  };
}

export function authProviderToPublic(
  provider: IAuthProvider,
): PublicAuthProvider {
  const loginPath =
    provider.type === 'oidc'
      ? `/auth/oidc/${provider._id}/login`
      : `/auth/saml/${provider._id}/login`;
  return {
    id: provider._id,
    type: provider.type,
    name: provider.name,
    buttonLabel: defaultButtonLabel(provider.name, provider.buttonLabel),
    order: provider.order,
    loginPath,
  };
}

export async function decryptOidcSecrets(provider: IAuthProvider): Promise<{
  clientSecret?: string;
  privateKeyJwt?: string;
}> {
  if (!provider.oidc) return {};
  return {
    clientSecret: provider.oidc.clientSecretCiphertext
      ? await decryptToken(provider.oidc.clientSecretCiphertext)
      : undefined,
    privateKeyJwt: provider.oidc.privateKeyJwtCiphertext
      ? await decryptToken(provider.oidc.privateKeyJwtCiphertext)
      : undefined,
  };
}

export async function decryptSamlSecrets(provider: IAuthProvider): Promise<{
  spSigningKeyPem?: string;
  spSecondarySigningKeyPem?: string;
}> {
  if (!provider.saml) return {};
  return {
    spSigningKeyPem: provider.saml.spSigningKeyCiphertext
      ? await decryptToken(provider.saml.spSigningKeyCiphertext)
      : undefined,
    spSecondarySigningKeyPem: provider.saml.spSecondarySigningKeyCiphertext
      ? await decryptToken(provider.saml.spSecondarySigningKeyCiphertext)
      : undefined,
  };
}

export async function buildOidcDocFromInput(
  oidc: OidcProviderInput,
): Promise<OidcProviderDocConfig> {
  return {
    issuerUrl: oidc.issuerUrl,
    discoveryUrl: oidc.discoveryUrl,
    authorizationUrlOverride: oidc.authorizationUrlOverride,
    endSessionUrlOverride: oidc.endSessionUrlOverride,
    clientId: oidc.clientId,
    clientAuthMethod: oidc.clientAuthMethod,
    clientSecretCiphertext: oidc.clientSecret
      ? await encryptToken(oidc.clientSecret)
      : undefined,
    privateKeyJwtCiphertext: oidc.privateKeyJwt
      ? await encryptToken(oidc.privateKeyJwt)
      : undefined,
    privateKeyJwtKid: oidc.privateKeyJwtKid,
    privateKeyJwtAlg: oidc.privateKeyJwtAlg,
    scopes: oidc.scopes,
    fetchUserInfo: oidc.fetchUserInfo,
    idTokenSigningAlgs: oidc.idTokenSigningAlgs,
    rpInitiatedLogout: oidc.rpInitiatedLogout,
    postLogoutRedirectUri: oidc.postLogoutRedirectUri,
  };
}

export async function buildSamlDocFromInput(
  saml: SamlProviderInput,
): Promise<SamlProviderDocConfig> {
  return {
    idpEntityId: saml.idpEntityId,
    idpSsoUrl: saml.idpSsoUrl,
    idpSloUrl: saml.idpSloUrl,
    idpMetadataUrl: saml.idpMetadataUrl,
    idpMetadataLastRefreshedAt: null,
    idpCertificatesPem: saml.idpCertificatesPem,
    spEntityId: saml.spEntityId,
    spSigningKeyCiphertext: saml.spSigningKeyPem
      ? await encryptToken(saml.spSigningKeyPem)
      : undefined,
    spSigningCertPem: saml.spSigningCertPem,
    spSecondarySigningKeyCiphertext: saml.spSecondarySigningKeyPem
      ? await encryptToken(saml.spSecondarySigningKeyPem)
      : undefined,
    spSecondarySigningCertPem: saml.spSecondarySigningCertPem ?? undefined,
    nameIdFormat: saml.nameIdFormat,
    wantAssertionsSigned: saml.wantAssertionsSigned,
    wantAuthnResponseSigned: saml.wantAuthnResponseSigned,
    signAuthnRequests: saml.signAuthnRequests,
    spEncryptionEnabled: saml.spEncryptionEnabled,
    allowSha1Signatures: saml.allowSha1Signatures,
    sloEnabled: saml.sloEnabled,
    allowIdpInitiated: saml.allowIdpInitiated,
    defaultRelayState: saml.defaultRelayState,
    acceptedClockSkewMs: saml.acceptedClockSkewMs,
  };
}

export async function mergeOidcDocPatch(
  current: OidcProviderDocConfig,
  patch: Partial<OidcProviderInput>,
): Promise<OidcProviderDocConfig> {
  return {
    ...current,
    ...(patch.issuerUrl !== undefined ? { issuerUrl: patch.issuerUrl } : {}),
    ...('discoveryUrl' in patch ? { discoveryUrl: patch.discoveryUrl } : {}),
    ...('authorizationUrlOverride' in patch
      ? { authorizationUrlOverride: patch.authorizationUrlOverride }
      : {}),
    ...('endSessionUrlOverride' in patch
      ? { endSessionUrlOverride: patch.endSessionUrlOverride }
      : {}),
    ...(patch.clientId !== undefined ? { clientId: patch.clientId } : {}),
    ...(patch.clientAuthMethod !== undefined
      ? { clientAuthMethod: patch.clientAuthMethod }
      : {}),
    ...(patch.clientSecret
      ? { clientSecretCiphertext: await encryptToken(patch.clientSecret) }
      : {}),
    ...(patch.privateKeyJwt
      ? { privateKeyJwtCiphertext: await encryptToken(patch.privateKeyJwt) }
      : {}),
    ...('privateKeyJwtKid' in patch
      ? { privateKeyJwtKid: patch.privateKeyJwtKid }
      : {}),
    ...(patch.privateKeyJwtAlg !== undefined
      ? { privateKeyJwtAlg: patch.privateKeyJwtAlg }
      : {}),
    ...(patch.scopes !== undefined ? { scopes: patch.scopes } : {}),
    ...(patch.fetchUserInfo !== undefined
      ? { fetchUserInfo: patch.fetchUserInfo }
      : {}),
    ...(patch.idTokenSigningAlgs !== undefined
      ? { idTokenSigningAlgs: patch.idTokenSigningAlgs }
      : {}),
    ...(patch.rpInitiatedLogout !== undefined
      ? { rpInitiatedLogout: patch.rpInitiatedLogout }
      : {}),
    ...('postLogoutRedirectUri' in patch
      ? { postLogoutRedirectUri: patch.postLogoutRedirectUri }
      : {}),
  };
}

export async function mergeSamlDocPatch(
  current: SamlProviderDocConfig,
  patch: Partial<SamlProviderInput> & {
    idpMetadataLastRefreshedAt?: string | null;
  },
): Promise<SamlProviderDocConfig> {
  let spSecondarySigningKeyCiphertext = current.spSecondarySigningKeyCiphertext;
  if ('spSecondarySigningKeyPem' in patch) {
    spSecondarySigningKeyCiphertext = patch.spSecondarySigningKeyPem
      ? await encryptToken(patch.spSecondarySigningKeyPem)
      : undefined;
  }

  let spSecondarySigningCertPem = current.spSecondarySigningCertPem;
  if ('spSecondarySigningCertPem' in patch) {
    spSecondarySigningCertPem = patch.spSecondarySigningCertPem ?? undefined;
  }

  return {
    ...current,
    ...(patch.idpEntityId !== undefined
      ? { idpEntityId: patch.idpEntityId }
      : {}),
    ...(patch.idpSsoUrl !== undefined ? { idpSsoUrl: patch.idpSsoUrl } : {}),
    ...('idpSloUrl' in patch ? { idpSloUrl: patch.idpSloUrl } : {}),
    ...('idpMetadataUrl' in patch
      ? { idpMetadataUrl: patch.idpMetadataUrl }
      : {}),
    ...('idpMetadataLastRefreshedAt' in patch
      ? { idpMetadataLastRefreshedAt: patch.idpMetadataLastRefreshedAt }
      : {}),
    ...(patch.idpCertificatesPem !== undefined
      ? { idpCertificatesPem: patch.idpCertificatesPem }
      : {}),
    ...(patch.spEntityId !== undefined ? { spEntityId: patch.spEntityId } : {}),
    ...(patch.spSigningKeyPem
      ? { spSigningKeyCiphertext: await encryptToken(patch.spSigningKeyPem) }
      : {}),
    ...('spSigningCertPem' in patch
      ? { spSigningCertPem: patch.spSigningCertPem }
      : {}),
    spSecondarySigningKeyCiphertext,
    spSecondarySigningCertPem,
    ...(patch.nameIdFormat !== undefined
      ? { nameIdFormat: patch.nameIdFormat }
      : {}),
    ...(patch.wantAssertionsSigned !== undefined
      ? { wantAssertionsSigned: patch.wantAssertionsSigned }
      : {}),
    ...(patch.wantAuthnResponseSigned !== undefined
      ? { wantAuthnResponseSigned: patch.wantAuthnResponseSigned }
      : {}),
    ...(patch.signAuthnRequests !== undefined
      ? { signAuthnRequests: patch.signAuthnRequests }
      : {}),
    ...(patch.spEncryptionEnabled !== undefined
      ? { spEncryptionEnabled: patch.spEncryptionEnabled }
      : {}),
    ...(patch.allowSha1Signatures !== undefined
      ? { allowSha1Signatures: patch.allowSha1Signatures }
      : {}),
    ...(patch.sloEnabled !== undefined ? { sloEnabled: patch.sloEnabled } : {}),
    ...(patch.allowIdpInitiated !== undefined
      ? { allowIdpInitiated: patch.allowIdpInitiated }
      : {}),
    ...('defaultRelayState' in patch
      ? { defaultRelayState: patch.defaultRelayState }
      : {}),
    ...(patch.acceptedClockSkewMs !== undefined
      ? { acceptedClockSkewMs: patch.acceptedClockSkewMs }
      : {}),
  };
}
