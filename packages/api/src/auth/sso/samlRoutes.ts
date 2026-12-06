import express, { type Request, type Response } from 'express';

import { getMetadataStore, isValidId } from '@/metadata';
import { loginRateLimiter } from '@/middleware/loginRateLimiter';
import { recordAuditFromRequest } from '@/rbac/audit';
import logger from '@/utils/logger';

import {
  recordAndRedirectSsoDenied,
  recordAndRedirectSsoSuccess,
  resolveEnabledSsoProviderOrRedirect,
} from './httpFlowHelpers';
import {
  establishSsoSession,
  reconcileAndCompleteSsoLogin,
  SsoLoginDeniedError,
} from './loginCompletion';
import { SsoProtocolError } from './oidcProvider';
import { resolveFrontendRedirectUrl, sanitizeReturnTo } from './policy';
import {
  buildSamlLoginRedirect,
  generateSamlSpMetadataXml,
  handleSamlSloMessage,
  resolvePublicSamlUrls,
  validateSamlPostAcs,
} from './samlProvider';

const samlRouter = express.Router();

/**
 * SP metadata XML endpoint (`GET /auth/saml/:providerId/metadata`).
 * Available for any configured SAML provider (even before enabling) so
 * administrators can import SP metadata into the IdP first.
 */
samlRouter.get('/saml/:providerId/metadata', async (req, res, next) => {
  try {
    const { providerId } = req.params;
    if (!isValidId(providerId)) {
      return res.status(404).json({ message: 'SAML provider not found' });
    }
    const provider = await getMetadataStore().authProviders.getById(providerId);
    if (!provider || provider.type !== 'saml' || !provider.saml) {
      return res.status(404).json({ message: 'SAML provider not found' });
    }
    const urls = resolvePublicSamlUrls(req, provider);
    const xml = await generateSamlSpMetadataXml(provider, urls);
    res.setHeader(
      'Content-Type',
      'application/samlmetadata+xml; charset=utf-8',
    );
    return res.status(200).send(xml);
  } catch (err) {
    return next(err);
  }
});

/**
 * SP-initiated SAML 2.0 login (`GET /auth/saml/:providerId/login`).
 */
samlRouter.get(
  '/saml/:providerId/login',
  loginRateLimiter,
  async (req, res) => {
    const { providerId } = req.params;
    const returnTo = sanitizeReturnTo(req.query.returnTo);
    const store = getMetadataStore();
    const provider = await resolveEnabledSsoProviderOrRedirect(
      req,
      res,
      providerId,
      'saml',
    );
    if (!provider) return;

    try {
      const urls = resolvePublicSamlUrls(req, provider);
      const authorizeUrl = await buildSamlLoginRedirect({
        provider,
        urls,
        kv: store.kv,
        returnTo,
      });
      return res.redirect(302, authorizeUrl);
    } catch (err) {
      const code =
        err instanceof SsoProtocolError ? err.code : 'saml_login_init_error';
      const message = err instanceof Error ? err.message : String(err);
      logger.error(
        { err, providerId: provider._id, code },
        'SAML login initiation failed',
      );
      await store.authProviders.recordError(provider._id, code, message);
      await recordAuditFromRequest(req, {
        actorId: null,
        actorEmail: null,
        actorType: 'anonymous',
        action: 'sso.login.failure',
        targetType: 'auth_provider',
        targetId: provider._id,
        outcome: 'error',
        details: { protocol: 'saml', code, message },
      });
      return res.redirect(
        302,
        resolveFrontendRedirectUrl('/login?err=ssoFailed'),
      );
    }
  },
);

/**
 * SAML 2.0 Assertion Consumer Service (`POST /auth/saml/:providerId/acs`).
 */
samlRouter.post('/saml/:providerId/acs', loginRateLimiter, async (req, res) => {
  const { providerId } = req.params;
  const store = getMetadataStore();
  const provider = await resolveEnabledSsoProviderOrRedirect(
    req,
    res,
    providerId,
    'saml',
  );
  if (!provider) return;

  try {
    const urls = resolvePublicSamlUrls(req, provider);
    const rawSamlResponse =
      typeof req.body?.SAMLResponse === 'string' ? req.body.SAMLResponse : '';
    const rawRelayState =
      typeof req.body?.RelayState === 'string'
        ? req.body.RelayState
        : undefined;

    const validated = await validateSamlPostAcs({
      provider,
      urls,
      kv: store.kv,
      rawSamlResponse,
      rawRelayState,
    });

    const completed = await reconcileAndCompleteSsoLogin(req, {
      provider,
      claims: validated.claims,
      samlNameId: validated.nameId,
      samlSessionIndex: validated.sessionIndex,
    });

    await establishSsoSession(req, completed, provider, {
      samlNameId: validated.nameId,
      samlSessionIndex: validated.sessionIndex,
    });

    return await recordAndRedirectSsoSuccess({
      req,
      res,
      store,
      provider,
      completed,
      method: 'saml',
      returnTo: validated.returnTo,
    });
  } catch (err) {
    if (err instanceof SsoLoginDeniedError) {
      return await recordAndRedirectSsoDenied({
        req,
        res,
        store,
        provider,
        protocol: 'saml',
        err,
      });
    }

    const code = err instanceof SsoProtocolError ? err.code : 'saml_acs_error';
    const message = err instanceof Error ? err.message : String(err);
    logger.warn(
      { err, providerId: provider._id, code },
      'SAML ACS verification failed',
    );
    await store.authProviders.recordError(provider._id, code, message);
    await recordAuditFromRequest(req, {
      actorId: null,
      actorEmail: null,
      actorType: 'anonymous',
      action: 'sso.login.denied',
      targetType: 'auth_provider',
      targetId: provider._id,
      outcome: 'deny',
      details: {
        protocol: 'saml',
        reason: code,
        message,
      },
    });
    const queryErr =
      code === 'replayed_assertion' || code === 'invalid_in_response_to'
        ? 'ssoInvalidState'
        : 'ssoFailed';
    return res.redirect(
      302,
      resolveFrontendRedirectUrl(`/login?err=${queryErr}`),
    );
  }
});

async function handleSloHttp(
  req: Request,
  res: Response,
  method: 'GET' | 'POST',
) {
  const { providerId } = req.params;
  const store = getMetadataStore();
  const provider = await resolveEnabledSsoProviderOrRedirect(
    req,
    res,
    providerId,
    'saml',
  );
  if (!provider) return;

  try {
    const urls = resolvePublicSamlUrls(req, provider);
    const qIdx = req.originalUrl.indexOf('?');
    const rawQuery = qIdx >= 0 ? req.originalUrl.slice(qIdx + 1) : '';
    const outcome = await handleSamlSloMessage({
      provider,
      urls,
      kv: store.kv,
      method,
      rawQuery,
      body:
        typeof req.body === 'object' && req.body !== null
          ? Object.fromEntries(Object.entries(req.body))
          : {},
    });

    await new Promise<void>(resolve => {
      req.logout(() => {
        if (typeof req.session?.destroy === 'function') {
          req.session.destroy(() => resolve());
        } else {
          resolve();
        }
      });
    });

    await recordAuditFromRequest(req, {
      actorId: null,
      actorEmail: null,
      actorType: 'anonymous',
      action: 'sso.slo.completed',
      targetType: 'auth_provider',
      targetId: provider._id,
      outcome: 'allow',
      details: { protocol: 'saml', kind: outcome.kind },
    });

    if (outcome.kind === 'idp_logout_request') {
      return res.redirect(302, outcome.redirectUrl);
    }
    return res.redirect(302, resolveFrontendRedirectUrl('/login'));
  } catch (err) {
    const code = err instanceof SsoProtocolError ? err.code : 'saml_slo_error';
    const message = err instanceof Error ? err.message : String(err);
    await store.authProviders.recordError(provider._id, code, message);
    await recordAuditFromRequest(req, {
      actorId: null,
      actorEmail: null,
      actorType: 'anonymous',
      action: 'sso.slo.denied',
      targetType: 'auth_provider',
      targetId: provider._id,
      outcome: 'deny',
      details: { protocol: 'saml', reason: code, message },
    });
    return res.redirect(
      302,
      resolveFrontendRedirectUrl('/login?err=ssoFailed'),
    );
  }
}

samlRouter.get('/saml/:providerId/slo', (req, res) =>
  handleSloHttp(req, res, 'GET'),
);
samlRouter.post('/saml/:providerId/slo', (req, res) =>
  handleSloHttp(req, res, 'POST'),
);

export default samlRouter;
