import { AuditLogQuerySchema } from '@couchbase-traces/common-utils/dist/rbac';
import express from 'express';

import { getMetadataStore } from '@/metadata';
import { requireManageSecurity } from '@/rbac';

const router = express.Router();

router.get('/', requireManageSecurity(), async (req, res, next) => {
  try {
    const parsed = AuditLogQuerySchema.safeParse(req.query ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        message: parsed.error.issues.map(i => i.message).join(', '),
      });
    }

    const result = await getMetadataStore().auditLogs.query(parsed.data);
    return res.json(result);
  } catch (err) {
    next(err);
  }
});

export default router;
