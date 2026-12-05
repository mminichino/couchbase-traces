import {
  CreateRoleBodySchema,
  isBuiltInRoleId,
  UpdateRoleBodySchema,
} from '@couchbase-traces/common-utils/dist/rbac';
import express from 'express';
import { z } from 'zod';
import { processRequest, validateRequest } from 'zod-express-middleware';

import {
  BuiltInRoleImmutableError,
  DuplicateKeyError,
  getMetadataStore,
  ValidationError,
} from '@/metadata';
import type { IRole } from '@/metadata/schemas/role';
import {
  recordAuditFromRequest,
  requireManageSecurity,
  requireRolePickerRead,
} from '@/rbac';

import { handleRolePreview } from './securityRolePreview';

const router = express.Router();

const roleIdParamSchema = z.object({
  id: z.string().trim().min(1).max(64),
});

function serializeRole(role: IRole) {
  return {
    id: role.id,
    name: role.name,
    description: role.description,
    builtIn: role.builtIn,
    features: role.features,
    subFeatures: role.subFeatures,
    teamAdmin: role.teamAdmin,
    sourceGrants: role.sourceGrants,
    systemKeyspaces: role.systemKeyspaces,
    ...(role.createdAt ? { createdAt: role.createdAt.toISOString() } : {}),
    ...(role.updatedAt ? { updatedAt: role.updatedAt.toISOString() } : {}),
  };
}

router.get('/', requireRolePickerRead(), async (_req, res, next) => {
  try {
    const roles = await getMetadataStore().roles.listAll();
    return res.json({ data: roles.map(serializeRole) });
  } catch (err) {
    next(err);
  }
});

router.post(
  '/',
  requireManageSecurity(),
  processRequest({
    body: CreateRoleBodySchema,
  }),
  async (req, res, next) => {
    try {
      const body = CreateRoleBodySchema.parse(req.body);
      const created = await getMetadataStore().roles.create(
        body,
        req.user?._id ?? null,
      );

      await recordAuditFromRequest(req, {
        action: 'role.create',
        targetType: 'role',
        targetId: created.id,
        details: {
          name: created.name,
          features: created.features,
          subFeatures: created.subFeatures,
          teamAdmin: created.teamAdmin,
          sourceGrantsCount: created.sourceGrants.length,
        },
      });

      return res.status(201).json({ data: serializeRole(created) });
    } catch (err) {
      if (err instanceof DuplicateKeyError) {
        return res
          .status(409)
          .json({ message: 'A role with this name already exists' });
      }
      if (err instanceof ValidationError) {
        return res.status(400).json({ message: err.message });
      }
      next(err);
    }
  },
);

router.post('/preview', requireManageSecurity(), handleRolePreview);

router.put(
  '/:id',
  requireManageSecurity(),
  processRequest({
    params: roleIdParamSchema,
    body: UpdateRoleBodySchema,
  }),
  async (req, res, next) => {
    try {
      if (isBuiltInRoleId(req.params.id)) {
        throw new BuiltInRoleImmutableError(req.params.id);
      }

      const body = UpdateRoleBodySchema.parse(req.body);
      const updated = await getMetadataStore().roles.update(
        req.params.id,
        body,
        req.user?._id ?? null,
      );
      if (!updated) {
        return res.status(404).json({ message: 'Role not found' });
      }

      await recordAuditFromRequest(req, {
        action: 'role.update',
        targetType: 'role',
        targetId: updated.id,
        details: {
          name: updated.name,
          features: updated.features,
          subFeatures: updated.subFeatures,
          teamAdmin: updated.teamAdmin,
          sourceGrantsCount: updated.sourceGrants.length,
        },
      });

      return res.json({ data: serializeRole(updated) });
    } catch (err) {
      if (err instanceof BuiltInRoleImmutableError) {
        return res.status(403).json({ message: err.message });
      }
      if (err instanceof DuplicateKeyError) {
        return res
          .status(409)
          .json({ message: 'A role with this name already exists' });
      }
      if (err instanceof ValidationError) {
        return res.status(400).json({ message: err.message });
      }
      next(err);
    }
  },
);

router.delete(
  '/:id',
  requireManageSecurity(),
  validateRequest({
    params: roleIdParamSchema,
  }),
  async (req, res, next) => {
    try {
      if (isBuiltInRoleId(req.params.id)) {
        throw new BuiltInRoleImmutableError(req.params.id);
      }

      const existing = await getMetadataStore().roles.getById(req.params.id);
      const removed = await getMetadataStore().roles.remove(req.params.id);
      if (!removed) {
        return res.status(404).json({ message: 'Role not found' });
      }

      await recordAuditFromRequest(req, {
        action: 'role.delete',
        targetType: 'role',
        targetId: req.params.id,
        details: { name: existing?.name },
      });

      return res.status(204).send();
    } catch (err) {
      if (err instanceof BuiltInRoleImmutableError) {
        return res.status(403).json({ message: err.message });
      }
      next(err);
    }
  },
);

export default router;
