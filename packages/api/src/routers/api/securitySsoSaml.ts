import {
  GenerateSamlSpKeypairBodySchema,
  ParseSamlIdpMetadataBodySchema,
} from '@couchbase-traces/common-utils/dist/sso';
import express from 'express';
import { z } from 'zod';
import { validateRequest } from 'zod-express-middleware';

import { SsoProtocolError } from '@/auth/sso/oidcProvider';
import { refreshSamlProviderMetadata } from '@/auth/sso/samlAdmin';
import { generateSamlSpKeyPair } from '@/auth/sso/samlCrypto';
import {
  fetchAndParseSamlIdpMetadataUrl,
  parseSamlIdpMetadataXml,
} from '@/auth/sso/samlMetadata';
import { SsoSsrfError } from '@/auth/sso/ssrfGuard';
import { getMetadataStore, isValidId } from '@/metadata';
import { authProviderToApi } from '@/metadata/repos/authProviders';
import { recordAuditFromRequest } from '@/rbac/audit';
import { requireManageSecurity } from '@/rbac/middleware';

const samlAdminRouter = express.Router();

const ProviderIdParamSchema = z.object({
  id: z.string().min(1),
});

samlAdminRouter.post(
  '/saml/parse-metadata',
  requireManageSecurity(),
  validateRequest({ body: ParseSamlIdpMetadataBodySchema }),
  async (req, res, next) => {
    try {
      const body = ParseSamlIdpMetadataBodySchema.parse(req.body);
      const parsed = body.metadataXml
        ? parseSamlIdpMetadataXml(body.metadataXml)
        : await fetchAndParseSamlIdpMetadataUrl(body.metadataUrl!);
      return res.json({ data: parsed });
    } catch (err) {
      if (err instanceof SsoProtocolError || err instanceof SsoSsrfError) {
        return res.status(400).json({ message: err.message });
      }
      return next(err);
    }
  },
);

samlAdminRouter.post(
  '/saml/generate-keypair',
  requireManageSecurity(),
  validateRequest({ body: GenerateSamlSpKeypairBodySchema }),
  async (req, res, next) => {
    try {
      const body = GenerateSamlSpKeypairBodySchema.parse(req.body);
      const generated = generateSamlSpKeyPair({
        commonName: body.commonName,
        validityDays: body.validityDays,
      });
      await recordAuditFromRequest(req, {
        action: 'sso.saml.keypair.generated',
        targetType: 'auth_provider',
        details: {
          subject: generated.subject,
          notAfter: generated.notAfter,
          fingerprintSha256: generated.fingerprintSha256,
        },
      });
      return res.json({ data: generated });
    } catch (err) {
      return next(err);
    }
  },
);

samlAdminRouter.post(
  '/providers/:id/refresh-metadata',
  requireManageSecurity(),
  validateRequest({ params: ProviderIdParamSchema }),
  async (req, res, next) => {
    try {
      const { id } = req.params;
      if (!isValidId(id)) {
        return res.status(404).json({ message: 'SSO provider not found' });
      }
      const store = getMetadataStore();
      const provider = await store.authProviders.getById(id);
      if (!provider) {
        return res.status(404).json({ message: 'SSO provider not found' });
      }
      if (provider.type !== 'saml' || !provider.saml?.idpMetadataUrl) {
        return res.status(400).json({
          message: 'SAML provider does not have an IdP metadata URL configured',
        });
      }

      const updated = await refreshSamlProviderMetadata(store, provider);
      await recordAuditFromRequest(req, {
        action: 'sso.saml.metadata.refreshed',
        targetType: 'auth_provider',
        targetId: updated._id,
        details: {
          name: updated.name,
          idpMetadataUrl: updated.saml?.idpMetadataUrl ?? null,
          idpCertCount: updated.saml?.idpCertificatesPem.length ?? 0,
        },
      });
      const apiDoc = authProviderToApi(updated);
      return res.json({ provider: apiDoc, data: apiDoc });
    } catch (err) {
      if (err instanceof SsoProtocolError || err instanceof SsoSsrfError) {
        return res.status(400).json({ message: err.message });
      }
      return next(err);
    }
  },
);

export default samlAdminRouter;
