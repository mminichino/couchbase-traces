import type {
  CreateOrgApiKeyApiResponse,
  OrgApiKeyApiResponse,
  OrgApiKeysApiResponse,
} from '@couchbase-traces/common-utils/dist/types';
import {
  CreateOrgApiKeyRequestSchema,
  UpdateOrgApiKeyRequestSchema,
} from '@couchbase-traces/common-utils/dist/types';
import express from 'express';
import { z } from 'zod';
import { processRequest, validateRequest } from 'zod-express-middleware';

import {
  createOrgApiKey,
  formatOrgApiKeys,
  listOrgApiKeys,
  revokeOrgApiKey,
  updateOrgApiKey,
} from '@/controllers/orgApiKey';
import { getMetadataStore } from '@/metadata';
import { getNonNullUserWithTeam } from '@/middleware/auth';
import {
  assertCanGrantRoles,
  recordAuditFromRequest,
  requireFeature,
  resolveRequestEffectivePrivileges,
} from '@/rbac';
import { Api403Error } from '@/utils/errors';
import { getCounter } from '@/utils/instrumentation';
import { idSchema } from '@/utils/zod';

const orgApiKeyOperations = getCounter('cbt.org_api_key.operations', {
  description: 'Org API key changes made in Team Settings, by operation.',
});

// Session-only on purpose: no key can create or revoke another key.
const router = express.Router();

// Session-only, and service accounts can't hold a session; this keeps them out
// even if that ever changes.
router.use((req, res, next) => {
  if (req.user?.team == null || req.user.isVirtual) {
    return res.sendStatus(403);
  }
  next();
});

router.get(
  '/',
  requireFeature('apiKeys', 'read'),
  async (req, res: express.Response<OrgApiKeysApiResponse>, next) => {
    try {
      const keys = await listOrgApiKeys(getNonNullUserWithTeam(req).teamId);
      res.json({ data: await formatOrgApiKeys(keys) });
    } catch (e) {
      next(e);
    }
  },
);

router.post(
  '/',
  requireFeature('apiKeys', 'all'),
  processRequest({ body: CreateOrgApiKeyRequestSchema }),
  async (req, res, next) => {
    try {
      const { teamId, userId } = getNonNullUserWithTeam(req);
      const roleIds = req.body.roleIds ?? ['admin'];

      const store = getMetadataStore();
      const { roles, missingIds } = await store.roles.resolveMany(roleIds);
      if (missingIds.length > 0) {
        return res.status(400).json({
          message: `Unknown role(s): ${missingIds.join(', ')}`,
        });
      }

      const eff = await resolveRequestEffectivePrivileges(req);
      if (eff) {
        assertCanGrantRoles(eff, roles);
      }

      const { doc, key } = await createOrgApiKey(teamId, userId, {
        ...req.body,
        roleIds,
      });
      const [formatted] = await formatOrgApiKeys([doc]);
      orgApiKeyOperations.add(1, { operation: 'create' });

      await recordAuditFromRequest(req, {
        action: 'org_key.create',
        targetType: 'org_api_key',
        targetId: doc._id,
        teamId: String(teamId),
        details: { description: doc.name, roleIds },
      });

      const payload: CreateOrgApiKeyApiResponse = { ...formatted, key };
      return res.json(payload);
    } catch (e) {
      if (e instanceof Api403Error) {
        return res.status(403).json({ message: e.message });
      }
      next(e);
    }
  },
);

router.patch(
  '/:id',
  requireFeature('apiKeys', 'all'),
  processRequest({
    params: z.object({ id: idSchema }),
    body: UpdateOrgApiKeyRequestSchema,
  }),
  async (req, res, next) => {
    try {
      const { teamId } = getNonNullUserWithTeam(req);
      if (req.body.roleIds !== undefined) {
        const store = getMetadataStore();
        const { roles, missingIds } = await store.roles.resolveMany(
          req.body.roleIds,
        );
        if (missingIds.length > 0) {
          return res.status(400).json({
            message: `Unknown role(s): ${missingIds.join(', ')}`,
          });
        }
        const eff = await resolveRequestEffectivePrivileges(req);
        if (eff) {
          assertCanGrantRoles(eff, roles);
        }
      }

      const doc = await updateOrgApiKey(teamId, req.params.id, {
        description: req.body.description,
        roleIds: req.body.roleIds,
      });
      if (doc == null) {
        return res.sendStatus(404);
      }
      orgApiKeyOperations.add(1, { operation: 'update' });

      await recordAuditFromRequest(req, {
        action: 'org_key.update',
        targetType: 'org_api_key',
        targetId: req.params.id,
        teamId: String(teamId),
        details: {
          description: req.body.description,
          roleIds: req.body.roleIds,
        },
      });

      const [formatted] = await formatOrgApiKeys([doc]);
      const payload: OrgApiKeyApiResponse = formatted;
      return res.json(payload);
    } catch (e) {
      if (e instanceof Api403Error) {
        return res.status(403).json({ message: e.message });
      }
      next(e);
    }
  },
);

router.delete(
  '/:id',
  requireFeature('apiKeys', 'all'),
  validateRequest({ params: z.object({ id: idSchema }) }),
  async (req, res, next) => {
    try {
      const { teamId } = getNonNullUserWithTeam(req);
      const doc = await revokeOrgApiKey(teamId, req.params.id);
      if (doc == null) {
        return res.sendStatus(404);
      }
      orgApiKeyOperations.add(1, { operation: 'revoke' });

      await recordAuditFromRequest(req, {
        action: 'org_key.revoke',
        targetType: 'org_api_key',
        targetId: req.params.id,
        teamId: String(teamId),
        details: { description: doc.name },
      });

      res.sendStatus(204);
    } catch (e) {
      next(e);
    }
  },
);

export default router;
