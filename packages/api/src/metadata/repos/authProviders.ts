import type {
  AuthProviderApi,
  CreateAuthProviderBody,
  PublicAuthProvider,
  UpdateAuthProviderBody,
} from '@couchbase-traces/common-utils/dist/sso';

import { CasConflictError, NotFoundError } from '@/metadata/errors';
import { type Id, isValidId, newId } from '@/metadata/ids';
import {
  getDoc,
  mutateDoc,
  parseDoc,
  parseRows,
  type RepoDeps,
} from '@/metadata/repos/docs';
import {
  type AuthProviderDoc,
  AuthProviderDocSchema,
  type OidcProviderDocConfig,
  type SamlProviderDocConfig,
} from '@/metadata/schemas/authProvider';
import { iso, toDate } from '@/metadata/schemas/common';
import { claimUnique, releaseUnique } from '@/metadata/unique';
import { decryptToken, encryptToken } from '@/utils/tokenEncryption';

const PROVIDER_NAME_KIND = 'auth_provider_name';
const MAX_CAS_RETRIES = 4;

export type IAuthProvider = Omit<
  AuthProviderDoc,
  'createdAt' | 'updatedAt' | 'lastSuccessAt'
> & {
  _id: Id;
  lastSuccessAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

function toAuthProvider(id: Id, doc: AuthProviderDoc): IAuthProvider {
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
          idpCertificatesPem: provider.saml.idpCertificatesPem,
          spEntityId: provider.saml.spEntityId,
          spSigningCertPem: provider.saml.spSigningCertPem,
          nameIdFormat: provider.saml.nameIdFormat,
          wantAssertionsSigned: provider.saml.wantAssertionsSigned,
          wantAuthnResponseSigned: provider.saml.wantAuthnResponseSigned,
          allowIdpInitiated: provider.saml.allowIdpInitiated,
          defaultRelayState: provider.saml.defaultRelayState,
          acceptedClockSkewMs: provider.saml.acceptedClockSkewMs,
          hasSpSigningKey: Boolean(provider.saml.spSigningKeyCiphertext),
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

export class AuthProviderRepository {
  private readonly now: () => Date;

  constructor(private readonly deps: RepoDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  private get kv() {
    return this.deps.kv;
  }

  private readonly providerExists = async (id: string): Promise<boolean> =>
    (await this.kv.get('auth_providers', id)) != null;

  async getById(id: Id): Promise<IAuthProvider | null> {
    if (!isValidId(id)) return null;
    const doc = await getDoc(
      this.kv,
      AuthProviderDocSchema,
      'auth_providers',
      id,
    );
    return doc ? toAuthProvider(id, doc) : null;
  }

  async listAll(): Promise<IAuthProvider[]> {
    const rows = await this.deps.find.find<unknown>('auth_providers', {
      present: ['order'],
      orderBy: [
        { field: 'order', dir: 'asc' },
        { field: 'createdAt', dir: 'asc' },
      ],
    });
    return parseRows(
      AuthProviderDocSchema,
      'auth_providers',
      rows,
      toAuthProvider,
    );
  }

  async listEnabled(): Promise<IAuthProvider[]> {
    const all = await this.listAll();
    return all.filter(p => p.enabled);
  }

  async create(input: CreateAuthProviderBody): Promise<IAuthProvider> {
    const id = newId(this.now());
    const at = iso(this.now());
    const normalizedName = input.name.trim().toLowerCase();

    await claimUnique(this.kv, PROVIDER_NAME_KIND, [normalizedName], id, {
      now: this.now,
      ownerExists: this.providerExists,
    });

    const oidcDoc: OidcProviderDocConfig | undefined = input.oidc
      ? {
          issuerUrl: input.oidc.issuerUrl,
          discoveryUrl: input.oidc.discoveryUrl,
          authorizationUrlOverride: input.oidc.authorizationUrlOverride,
          endSessionUrlOverride: input.oidc.endSessionUrlOverride,
          clientId: input.oidc.clientId,
          clientAuthMethod: input.oidc.clientAuthMethod,
          clientSecretCiphertext: input.oidc.clientSecret
            ? await encryptToken(input.oidc.clientSecret)
            : undefined,
          privateKeyJwtCiphertext: input.oidc.privateKeyJwt
            ? await encryptToken(input.oidc.privateKeyJwt)
            : undefined,
          privateKeyJwtKid: input.oidc.privateKeyJwtKid,
          privateKeyJwtAlg: input.oidc.privateKeyJwtAlg,
          scopes: input.oidc.scopes,
          fetchUserInfo: input.oidc.fetchUserInfo,
          idTokenSigningAlgs: input.oidc.idTokenSigningAlgs,
          rpInitiatedLogout: input.oidc.rpInitiatedLogout,
          postLogoutRedirectUri: input.oidc.postLogoutRedirectUri,
        }
      : undefined;

    const samlDoc: SamlProviderDocConfig | undefined = input.saml
      ? {
          idpEntityId: input.saml.idpEntityId,
          idpSsoUrl: input.saml.idpSsoUrl,
          idpSloUrl: input.saml.idpSloUrl,
          idpCertificatesPem: input.saml.idpCertificatesPem,
          spEntityId: input.saml.spEntityId,
          spSigningKeyCiphertext: input.saml.spSigningKeyPem
            ? await encryptToken(input.saml.spSigningKeyPem)
            : undefined,
          spSigningCertPem: input.saml.spSigningCertPem,
          nameIdFormat: input.saml.nameIdFormat,
          wantAssertionsSigned: input.saml.wantAssertionsSigned,
          wantAuthnResponseSigned: input.saml.wantAuthnResponseSigned,
          allowIdpInitiated: input.saml.allowIdpInitiated,
          defaultRelayState: input.saml.defaultRelayState,
          acceptedClockSkewMs: input.saml.acceptedClockSkewMs,
        }
      : undefined;

    const doc: AuthProviderDoc = AuthProviderDocSchema.parse({
      type: input.type,
      name: input.name.trim(),
      buttonLabel: input.buttonLabel?.trim() || undefined,
      enabled: input.enabled,
      order: input.order,
      jitProvisioning: input.jitProvisioning,
      linkByVerifiedEmail: input.linkByVerifiedEmail,
      trustUnverifiedEmail: input.trustUnverifiedEmail,
      allowedEmailDomains: input.allowedEmailDomains,
      claimMapping: input.claimMapping,
      groupMappings: input.groupMappings,
      defaultTeamId: input.defaultTeamId,
      defaultRoleIds: input.defaultRoleIds,
      oidc: oidcDoc,
      saml: samlDoc,
      lastError: null,
      lastSuccessAt: null,
      createdAt: at,
      updatedAt: at,
    });

    try {
      await this.kv.insert('auth_providers', id, doc);
    } catch (err) {
      await releaseUnique(this.kv, PROVIDER_NAME_KIND, [normalizedName], id);
      throw err;
    }

    return toAuthProvider(id, doc);
  }

  async update(id: Id, patch: UpdateAuthProviderBody): Promise<IAuthProvider> {
    if (!isValidId(id)) throw new NotFoundError('auth_providers', id);
    for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt++) {
      const got = await this.kv.get<unknown>('auth_providers', id);
      if (!got) throw new NotFoundError('auth_providers', id);
      const current = parseDoc(
        AuthProviderDocSchema,
        'auth_providers',
        id,
        got.value,
      );

      const oldNorm = current.name.trim().toLowerCase();
      const newName =
        patch.name !== undefined ? patch.name.trim() : current.name;
      const newNorm = newName.toLowerCase();
      let claimedNewName = false;

      if (newNorm !== oldNorm) {
        await claimUnique(this.kv, PROVIDER_NAME_KIND, [newNorm], id, {
          now: this.now,
          ownerExists: this.providerExists,
        });
        claimedNewName = true;
      }

      const mergedOidc: OidcProviderDocConfig | undefined =
        current.type === 'oidc' && current.oidc
          ? {
              ...current.oidc,
              ...(patch.oidc?.issuerUrl !== undefined
                ? { issuerUrl: patch.oidc.issuerUrl }
                : {}),
              ...(patch.oidc && 'discoveryUrl' in patch.oidc
                ? { discoveryUrl: patch.oidc.discoveryUrl }
                : {}),
              ...(patch.oidc && 'authorizationUrlOverride' in patch.oidc
                ? {
                    authorizationUrlOverride:
                      patch.oidc.authorizationUrlOverride,
                  }
                : {}),
              ...(patch.oidc && 'endSessionUrlOverride' in patch.oidc
                ? { endSessionUrlOverride: patch.oidc.endSessionUrlOverride }
                : {}),
              ...(patch.oidc?.clientId !== undefined
                ? { clientId: patch.oidc.clientId }
                : {}),
              ...(patch.oidc?.clientAuthMethod !== undefined
                ? { clientAuthMethod: patch.oidc.clientAuthMethod }
                : {}),
              ...(patch.oidc?.clientSecret
                ? {
                    clientSecretCiphertext: await encryptToken(
                      patch.oidc.clientSecret,
                    ),
                  }
                : {}),
              ...(patch.oidc?.privateKeyJwt
                ? {
                    privateKeyJwtCiphertext: await encryptToken(
                      patch.oidc.privateKeyJwt,
                    ),
                  }
                : {}),
              ...(patch.oidc && 'privateKeyJwtKid' in patch.oidc
                ? { privateKeyJwtKid: patch.oidc.privateKeyJwtKid }
                : {}),
              ...(patch.oidc?.privateKeyJwtAlg !== undefined
                ? { privateKeyJwtAlg: patch.oidc.privateKeyJwtAlg }
                : {}),
              ...(patch.oidc?.scopes !== undefined
                ? { scopes: patch.oidc.scopes }
                : {}),
              ...(patch.oidc?.fetchUserInfo !== undefined
                ? { fetchUserInfo: patch.oidc.fetchUserInfo }
                : {}),
              ...(patch.oidc?.idTokenSigningAlgs !== undefined
                ? { idTokenSigningAlgs: patch.oidc.idTokenSigningAlgs }
                : {}),
              ...(patch.oidc?.rpInitiatedLogout !== undefined
                ? { rpInitiatedLogout: patch.oidc.rpInitiatedLogout }
                : {}),
              ...(patch.oidc && 'postLogoutRedirectUri' in patch.oidc
                ? { postLogoutRedirectUri: patch.oidc.postLogoutRedirectUri }
                : {}),
            }
          : current.oidc;

      const mergedSaml: SamlProviderDocConfig | undefined =
        current.type === 'saml' && current.saml
          ? {
              ...current.saml,
              ...(patch.saml?.idpEntityId !== undefined
                ? { idpEntityId: patch.saml.idpEntityId }
                : {}),
              ...(patch.saml?.idpSsoUrl !== undefined
                ? { idpSsoUrl: patch.saml.idpSsoUrl }
                : {}),
              ...(patch.saml && 'idpSloUrl' in patch.saml
                ? { idpSloUrl: patch.saml.idpSloUrl }
                : {}),
              ...(patch.saml?.idpCertificatesPem !== undefined
                ? { idpCertificatesPem: patch.saml.idpCertificatesPem }
                : {}),
              ...(patch.saml?.spEntityId !== undefined
                ? { spEntityId: patch.saml.spEntityId }
                : {}),
              ...(patch.saml?.spSigningKeyPem
                ? {
                    spSigningKeyCiphertext: await encryptToken(
                      patch.saml.spSigningKeyPem,
                    ),
                  }
                : {}),
              ...(patch.saml && 'spSigningCertPem' in patch.saml
                ? { spSigningCertPem: patch.saml.spSigningCertPem }
                : {}),
              ...(patch.saml?.nameIdFormat !== undefined
                ? { nameIdFormat: patch.saml.nameIdFormat }
                : {}),
              ...(patch.saml?.wantAssertionsSigned !== undefined
                ? { wantAssertionsSigned: patch.saml.wantAssertionsSigned }
                : {}),
              ...(patch.saml?.wantAuthnResponseSigned !== undefined
                ? {
                    wantAuthnResponseSigned: patch.saml.wantAuthnResponseSigned,
                  }
                : {}),
              ...(patch.saml?.allowIdpInitiated !== undefined
                ? { allowIdpInitiated: patch.saml.allowIdpInitiated }
                : {}),
              ...(patch.saml && 'defaultRelayState' in patch.saml
                ? { defaultRelayState: patch.saml.defaultRelayState }
                : {}),
              ...(patch.saml?.acceptedClockSkewMs !== undefined
                ? { acceptedClockSkewMs: patch.saml.acceptedClockSkewMs }
                : {}),
            }
          : current.saml;

      const next: AuthProviderDoc = AuthProviderDocSchema.parse({
        ...current,
        name: newName,
        ...(patch.buttonLabel !== undefined
          ? { buttonLabel: patch.buttonLabel.trim() || undefined }
          : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.order !== undefined ? { order: patch.order } : {}),
        ...(patch.jitProvisioning !== undefined
          ? { jitProvisioning: patch.jitProvisioning }
          : {}),
        ...(patch.linkByVerifiedEmail !== undefined
          ? { linkByVerifiedEmail: patch.linkByVerifiedEmail }
          : {}),
        ...(patch.trustUnverifiedEmail !== undefined
          ? { trustUnverifiedEmail: patch.trustUnverifiedEmail }
          : {}),
        ...(patch.allowedEmailDomains !== undefined
          ? { allowedEmailDomains: patch.allowedEmailDomains }
          : {}),
        ...(patch.claimMapping !== undefined
          ? { claimMapping: patch.claimMapping }
          : {}),
        ...(patch.groupMappings !== undefined
          ? { groupMappings: patch.groupMappings }
          : {}),
        ...(patch.defaultTeamId !== undefined
          ? { defaultTeamId: patch.defaultTeamId }
          : {}),
        ...(patch.defaultRoleIds !== undefined
          ? { defaultRoleIds: patch.defaultRoleIds }
          : {}),
        oidc: mergedOidc,
        saml: mergedSaml,
        updatedAt: iso(this.now()),
      });

      try {
        await this.kv.replace('auth_providers', id, next, { cas: got.cas });
      } catch (err) {
        if (claimedNewName) {
          await releaseUnique(this.kv, PROVIDER_NAME_KIND, [newNorm], id);
        }
        if (err instanceof CasConflictError) continue;
        throw err;
      }

      if (claimedNewName) {
        await releaseUnique(this.kv, PROVIDER_NAME_KIND, [oldNorm], id);
      }

      return toAuthProvider(id, next);
    }
    throw new CasConflictError('auth_providers', id);
  }

  async recordSuccess(id: Id): Promise<void> {
    if (!isValidId(id)) return;
    await mutateDoc(
      this.kv,
      AuthProviderDocSchema,
      'auth_providers',
      id,
      cur => ({
        ...cur,
        lastSuccessAt: iso(this.now()),
        lastError: null,
      }),
    ).catch(() => {});
  }

  async recordError(id: Id, code: string, message: string): Promise<void> {
    if (!isValidId(id)) return;
    await mutateDoc(
      this.kv,
      AuthProviderDocSchema,
      'auth_providers',
      id,
      cur => ({
        ...cur,
        lastError: {
          at: iso(this.now()),
          code: code.slice(0, 64),
          message: message.slice(0, 512),
        },
      }),
    ).catch(() => {});
  }

  async remove(id: Id): Promise<boolean> {
    if (!isValidId(id)) return false;
    const doc = await getDoc(
      this.kv,
      AuthProviderDocSchema,
      'auth_providers',
      id,
    );
    if (!doc) return false;
    const removed = await this.kv.remove('auth_providers', id);
    if (removed) {
      await releaseUnique(
        this.kv,
        PROVIDER_NAME_KIND,
        [doc.name.trim().toLowerCase()],
        id,
      );
    }
    return removed;
  }
}
