import type {
  CreateAuthProviderBody,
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
} from '@/metadata/schemas/authProvider';
import { iso } from '@/metadata/schemas/common';
import { claimUnique, releaseUnique } from '@/metadata/unique';

import {
  authProviderToApi,
  authProviderToPublic,
  buildOidcDocFromInput,
  buildSamlDocFromInput,
  decryptOidcSecrets,
  decryptSamlSecrets,
  defaultButtonLabel,
  type IAuthProvider,
  mergeOidcDocPatch,
  mergeSamlDocPatch,
  toAuthProvider,
} from './authProviderMappers';

export {
  authProviderToApi,
  authProviderToPublic,
  decryptOidcSecrets,
  decryptSamlSecrets,
  defaultButtonLabel,
  type IAuthProvider,
};

const PROVIDER_NAME_KIND = 'auth_provider_name';
const MAX_CAS_RETRIES = 4;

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

    const oidcDoc = input.oidc
      ? await buildOidcDocFromInput(input.oidc)
      : undefined;
    const samlDoc = input.saml
      ? await buildSamlDocFromInput(input.saml)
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

  async update(
    id: Id,
    patch: UpdateAuthProviderBody & {
      saml?: UpdateAuthProviderBody['saml'] & {
        idpMetadataLastRefreshedAt?: string | null;
      };
    },
  ): Promise<IAuthProvider> {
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

      const mergedOidc =
        current.type === 'oidc' && current.oidc && patch.oidc
          ? await mergeOidcDocPatch(current.oidc, patch.oidc)
          : current.oidc;

      const mergedSaml =
        current.type === 'saml' && current.saml && patch.saml
          ? await mergeSamlDocPatch(current.saml, patch.saml)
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
