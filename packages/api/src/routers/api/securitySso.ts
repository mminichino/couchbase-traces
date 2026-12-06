import {
  CreateAuthProviderBodySchema,
  OidcProviderInputSchema,
  ssoMembershipOrigin,
  SsoProviderTypeSchema,
  UpdateAuthProviderBodySchema,
} from '@couchbase-traces/common-utils/dist/sso';
import express from 'express';
import { z } from 'zod';
import { validateRequest } from 'zod-express-middleware';

import {
  invalidateOidcProviderCache,
  testOidcConnection,
} from '@/auth/sso/oidcProvider';
import { getLocalLoginPolicy } from '@/auth/sso/policy';
import {
  DuplicateKeyError,
  getMetadataStore,
  isValidId,
  NotFoundError,
} from '@/metadata';
import {
  authProviderToApi,
  decryptOidcSecrets,
} from '@/metadata/repos/authProviders';
import { recordAuditFromRequest } from '@/rbac/audit';
import { requireManageSecurity } from '@/rbac/middleware';

const router = express.Router();

const ProviderIdParamSchema = z.object({
  id: z.string().min(1),
});

async function loadExistingProviderOr404(id: string, res: express.Response) {
  if (!isValidId(id)) {
    res.status(404).json({ message: 'SSO provider not found' });
    return null;
  }
  const provider = await getMetadataStore().authProviders.getById(id);
  if (!provider) {
    res.status(404).json({ message: 'SSO provider not found' });
    return null;
  }
  return provider;
}

async function assertReferencedTeamsAndRolesExist(input: {
  defaultTeamId?: string | null;
  defaultRoleIds?: string[];
  groupMappings?: Array<{ teamId: string; roleIds: string[] }>;
}): Promise<string | null> {
  const store = getMetadataStore();
  const teamIdsToCheck = new Set<string>();
  const roleIdsToCheck = new Set<string>();

  if (input.defaultTeamId) teamIdsToCheck.add(input.defaultTeamId);
  for (const r of input.defaultRoleIds ?? []) roleIdsToCheck.add(r);
  for (const gm of input.groupMappings ?? []) {
    teamIdsToCheck.add(gm.teamId);
    for (const r of gm.roleIds) roleIdsToCheck.add(r);
  }

  if (teamIdsToCheck.size > 0) {
    const teams = await store.teams.listAll();
    const existingTeams = new Set(teams.map(t => t._id));
    for (const tid of teamIdsToCheck) {
      if (!existingTeams.has(tid)) {
        return `Unknown teamId "${tid}" in SSO group mapping`;
      }
    }
  }

  if (roleIdsToCheck.size > 0) {
    const roles = await store.roles.listAll();
    const existingRoles = new Set(roles.map(r => r.id));
    for (const rid of roleIdsToCheck) {
      if (!existingRoles.has(rid)) {
        return `Unknown roleId "${rid}" in SSO group mapping`;
      }
    }
  }

  return null;
}

router.get('/providers', requireManageSecurity(), async (_req, res, next) => {
  try {
    const store = getMetadataStore();
    const providers = await store.authProviders.listAll();
    const mapped = providers.map(authProviderToApi);
    return res.json({
      providers: mapped,
      localLoginPolicy: getLocalLoginPolicy(),
    });
  } catch (err) {
    return next(err);
  }
});

router.post(
  '/providers',
  requireManageSecurity(),
  validateRequest({ body: CreateAuthProviderBodySchema }),
  async (req, res, next) => {
    try {
      const parsedBody = CreateAuthProviderBodySchema.parse(req.body);
      const refErr = await assertReferencedTeamsAndRolesExist(parsedBody);
      if (refErr) {
        return res.status(400).json({ message: refErr });
      }

      const store = getMetadataStore();
      const created = await store.authProviders.create(parsedBody);
      invalidateOidcProviderCache(created._id);

      await recordAuditFromRequest(req, {
        action: 'sso.provider.create',
        targetType: 'auth_provider',
        targetId: created._id,
        details: {
          name: created.name,
          type: created.type,
          enabled: created.enabled,
          issuerUrl: created.oidc?.issuerUrl ?? null,
        },
      });

      const apiDoc = authProviderToApi(created);
      return res.status(201).json({
        provider: apiDoc,
        data: apiDoc,
      });
    } catch (err) {
      if (err instanceof DuplicateKeyError) {
        return res.status(409).json({
          message: `An SSO provider named "${req.body.name}" already exists`,
        });
      }
      return next(err);
    }
  },
);

router.post(
  '/providers/test',
  requireManageSecurity(),
  validateRequest({
    body: z.object({
      type: SsoProviderTypeSchema.optional(),
      oidc: OidcProviderInputSchema,
    }),
  }),
  async (req, res, next) => {
    try {
      const parsedOidc = OidcProviderInputSchema.parse(req.body.oidc);
      const result = await testOidcConnection(parsedOidc);
      await recordAuditFromRequest(req, {
        action: 'sso.provider.test',
        targetType: 'auth_provider',
        details: {
          issuerUrl: parsedOidc.issuerUrl,
          ok: result.ok,
          error: result.error ?? null,
        },
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  },
);

router.post(
  '/providers/:id/test',
  requireManageSecurity(),
  validateRequest({ params: ProviderIdParamSchema }),
  async (req, res, next) => {
    try {
      const { id } = req.params;
      const store = getMetadataStore();
      const provider = await loadExistingProviderOr404(id, res);
      if (!provider) return;
      if (provider.type !== 'oidc' || !provider.oidc) {
        return res.status(400).json({
          ok: false,
          error: 'Only OIDC providers support discovery connection testing',
        });
      }

      const secrets = await decryptOidcSecrets(provider);
      const result = await testOidcConnection(provider.oidc, secrets);
      if (result.ok) {
        await store.authProviders.recordSuccess(provider._id);
      } else if (result.error) {
        await store.authProviders.recordError(
          provider._id,
          'connection_test_failed',
          result.error,
        );
      }

      await recordAuditFromRequest(req, {
        action: 'sso.provider.test',
        targetType: 'auth_provider',
        targetId: provider._id,
        details: {
          name: provider.name,
          ok: result.ok,
          error: result.error ?? null,
        },
      });

      return res.json(result);
    } catch (err) {
      return next(err);
    }
  },
);

router.patch(
  '/providers/:id',
  requireManageSecurity(),
  validateRequest({
    params: ProviderIdParamSchema,
    body: UpdateAuthProviderBodySchema,
  }),
  async (req, res, next) => {
    try {
      const { id } = req.params;
      if (!isValidId(id)) {
        return res.status(404).json({ message: 'SSO provider not found' });
      }

      const parsedPatch = UpdateAuthProviderBodySchema.parse(req.body);
      const refErr = await assertReferencedTeamsAndRolesExist(parsedPatch);
      if (refErr) {
        return res.status(400).json({ message: refErr });
      }

      const store = getMetadataStore();
      const updated = await store.authProviders.update(id, parsedPatch);
      invalidateOidcProviderCache(updated._id);

      await recordAuditFromRequest(req, {
        action: 'sso.provider.update',
        targetType: 'auth_provider',
        targetId: updated._id,
        details: {
          name: updated.name,
          enabled: updated.enabled,
          updatedFields: Object.keys(parsedPatch),
        },
      });

      const apiDoc = authProviderToApi(updated);
      return res.json({
        provider: apiDoc,
        data: apiDoc,
      });
    } catch (err) {
      if (err instanceof NotFoundError) {
        return res.status(404).json({ message: 'SSO provider not found' });
      }
      if (err instanceof DuplicateKeyError) {
        return res.status(409).json({
          message: `An SSO provider with that name already exists`,
        });
      }
      return next(err);
    }
  },
);

router.delete(
  '/providers/:id',
  requireManageSecurity(),
  validateRequest({ params: ProviderIdParamSchema }),
  async (req, res, next) => {
    try {
      const { id } = req.params;
      const store = getMetadataStore();
      const existing = await loadExistingProviderOr404(id, res);
      if (!existing) return;

      await store.identities.removeByProvider(id);
      await store.memberships.removeByOrigin(ssoMembershipOrigin(id));
      await store.authProviders.remove(id);
      invalidateOidcProviderCache(id);

      await recordAuditFromRequest(req, {
        action: 'sso.provider.delete',
        targetType: 'auth_provider',
        targetId: id,
        details: {
          name: existing.name,
          type: existing.type,
        },
      });

      return res.status(204).end();
    } catch (err) {
      return next(err);
    }
  },
);

export default router;
