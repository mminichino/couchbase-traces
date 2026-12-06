import express from 'express';

import { getMetadataStore } from '@/metadata';
import { authProviderToPublic } from '@/metadata/repos/authProviders';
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
import {
  buildOidcAuthorizationRedirect,
  exchangeOidcCallback,
  SsoProtocolError,
} from './oidcProvider';
import {
  getLocalLoginPolicy,
  resolveFrontendRedirectUrl,
  resolvePublicAuthCallbackUrl,
  sanitizeReturnTo,
} from './policy';
import samlRouter from './samlRoutes';
import { SsoSsrfError } from './ssrfGuard';
import { consumeOidcAuthState, createOidcAuthState } from './stateStore';

const router = express.Router();

/**
 * Public login-page metadata: enabled SSO providers ordered by `order` +
 * deployment local-login policy (`all` | `superusers`).
 */
router.get('/providers', async (_req, res, next) => {
  try {
    const store = getMetadataStore();
    const enabled = await store.authProviders.listEnabled();
    res.json({
      providers: enabled.map(authProviderToPublic),
      localLoginPolicy: getLocalLoginPolicy(),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Initiates OIDC Authorization Code + PKCE (S256) flow for `:providerId`.
 */
router.get('/oidc/:providerId/login', loginRateLimiter, async (req, res) => {
  const { providerId } = req.params;
  const returnTo = sanitizeReturnTo(req.query.returnTo);
  const store = getMetadataStore();
  const provider = await resolveEnabledSsoProviderOrRedirect(
    req,
    res,
    providerId,
    'oidc',
  );
  if (!provider) return;

  try {
    const redirectUri = resolvePublicAuthCallbackUrl(req, provider);
    const prepared = await buildOidcAuthorizationRedirect(
      provider,
      redirectUri,
    );

    const state = await createOidcAuthState(store.kv, {
      providerId: provider._id,
      codeVerifier: prepared.codeVerifier,
      nonce: prepared.nonce,
      redirectUri,
      returnTo,
    });

    const authorizationUrl = prepared.getUrl(state);
    return res.redirect(302, authorizationUrl);
  } catch (err) {
    const code =
      err instanceof SsoProtocolError
        ? err.code
        : err instanceof SsoSsrfError
          ? 'ssrf_blocked'
          : 'login_init_error';
    const message = err instanceof Error ? err.message : String(err);
    logger.error(
      { err, providerId: provider._id, code },
      'OIDC login initiation failed',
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
      details: { protocol: 'oidc', code, message },
    });
    return res.redirect(
      302,
      resolveFrontendRedirectUrl('/login?err=ssoFailed'),
    );
  }
});

/**
 * Handles OIDC Authorization Code callback, validates state/PKCE/nonce/ID token,
 * reconciles SSO group memberships, and establishes an authenticated session.
 */
router.get('/oidc/:providerId/callback', loginRateLimiter, async (req, res) => {
  const { providerId } = req.params;
  const store = getMetadataStore();
  const provider = await resolveEnabledSsoProviderOrRedirect(
    req,
    res,
    providerId,
    'oidc',
  );
  if (!provider) return;

  const rawState = typeof req.query.state === 'string' ? req.query.state : '';
  const stateDoc = await consumeOidcAuthState(store.kv, rawState, provider._id);
  if (!stateDoc) {
    const msg = 'Invalid, expired, or replayed OIDC state parameter';
    await store.authProviders.recordError(provider._id, 'invalid_state', msg);
    await recordAuditFromRequest(req, {
      actorId: null,
      actorEmail: null,
      actorType: 'anonymous',
      action: 'sso.login.denied',
      targetType: 'auth_provider',
      targetId: provider._id,
      outcome: 'deny',
      details: { protocol: 'oidc', reason: 'invalid_or_replayed_state' },
    });
    return res.redirect(
      302,
      resolveFrontendRedirectUrl('/login?err=ssoInvalidState'),
    );
  }

  try {
    const callbackUrlWithQuery = new URL(stateDoc.redirectUri);
    const reqUrl = new URL(req.originalUrl, 'http://localhost');
    reqUrl.searchParams.forEach((value, key) => {
      callbackUrlWithQuery.searchParams.set(key, value);
    });

    const { mergedClaims, rawIdToken } = await exchangeOidcCallback({
      provider,
      callbackUrlWithQuery,
      expectedState: rawState,
      codeVerifier: stateDoc.codeVerifier,
      expectedNonce: stateDoc.nonce,
    });

    const completed = await reconcileAndCompleteSsoLogin(req, {
      provider,
      claims: mergedClaims,
      idTokenHint: rawIdToken,
    });

    await establishSsoSession(req, completed, provider, {
      idTokenHint: rawIdToken,
    });

    return await recordAndRedirectSsoSuccess({
      req,
      res,
      store,
      provider,
      completed,
      method: 'oidc',
      returnTo: sanitizeReturnTo(stateDoc.returnTo),
    });
  } catch (err) {
    if (err instanceof SsoLoginDeniedError) {
      return await recordAndRedirectSsoDenied({
        req,
        res,
        store,
        provider,
        protocol: 'oidc',
        err,
      });
    }

    const code =
      err instanceof SsoProtocolError
        ? err.code
        : err instanceof SsoSsrfError
          ? 'ssrf_blocked'
          : 'oidc_callback_error';
    const message = err instanceof Error ? err.message : String(err);
    logger.warn(
      { err, providerId: provider._id, code },
      'OIDC callback verification failed',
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
        protocol: 'oidc',
        reason: code,
        message,
      },
    });
    return res.redirect(
      302,
      resolveFrontendRedirectUrl('/login?err=ssoFailed'),
    );
  }
});

router.use(samlRouter);

export default router;
