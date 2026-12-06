import express, { type Request, type Response } from 'express';

import { getMetadataStore, isValidId } from '@/metadata';
import {
  authProviderToPublic,
  type IAuthProvider,
} from '@/metadata/repos/authProviders';
import { recordAuditFromRequest } from '@/rbac/audit';
import logger from '@/utils/logger';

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

async function resolveEnabledOidcProviderOrRedirect(
  req: Request,
  res: Response,
  providerId: string,
): Promise<IAuthProvider | null> {
  if (!isValidId(providerId)) {
    await recordAuditFromRequest(req, {
      actorId: null,
      actorEmail: null,
      actorType: 'anonymous',
      action: 'sso.login.denied',
      targetType: 'auth_provider',
      targetId: providerId,
      outcome: 'deny',
      details: { reason: 'invalid_provider_id', protocol: 'oidc' },
    });
    res.redirect(
      302,
      resolveFrontendRedirectUrl('/login?err=ssoProviderNotFound'),
    );
    return null;
  }

  const store = getMetadataStore();
  const provider = await store.authProviders.getById(providerId);
  if (!provider || !provider.enabled || provider.type !== 'oidc') {
    await recordAuditFromRequest(req, {
      actorId: null,
      actorEmail: null,
      actorType: 'anonymous',
      action: 'sso.login.denied',
      targetType: 'auth_provider',
      targetId: providerId,
      outcome: 'deny',
      details: {
        reason: !provider
          ? 'unknown_provider'
          : !provider.enabled
            ? 'provider_disabled'
            : 'wrong_protocol',
        protocol: 'oidc',
      },
    });
    res.redirect(
      302,
      resolveFrontendRedirectUrl('/login?err=ssoProviderNotFound'),
    );
    return null;
  }

  return provider;
}

/**
 * Initiates OIDC Authorization Code + PKCE (S256) flow for `:providerId`.
 */
router.get('/oidc/:providerId/login', async (req, res) => {
  const { providerId } = req.params;
  const returnTo = sanitizeReturnTo(req.query.returnTo);
  const store = getMetadataStore();
  const provider = await resolveEnabledOidcProviderOrRedirect(
    req,
    res,
    providerId,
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
router.get('/oidc/:providerId/callback', async (req, res) => {
  const { providerId } = req.params;
  const store = getMetadataStore();
  const provider = await resolveEnabledOidcProviderOrRedirect(
    req,
    res,
    providerId,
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

    await store.authProviders.recordSuccess(provider._id);
    await recordAuditFromRequest(req, {
      actorId: completed.user._id,
      actorEmail: completed.user.email,
      actorType: 'user',
      teamId: completed.activeTeamId,
      action: 'auth.login.success',
      targetType: 'auth_provider',
      targetId: provider._id,
      outcome: 'allow',
      details: {
        method: 'oidc',
        providerId: provider._id,
        providerName: provider.name,
        provisionedNewUser: completed.provisionedNewUser,
        linkedExistingUser: completed.linkedExistingUser,
      },
    });

    return res.redirect(
      302,
      resolveFrontendRedirectUrl(sanitizeReturnTo(stateDoc.returnTo)),
    );
  } catch (err) {
    if (err instanceof SsoLoginDeniedError) {
      await store.authProviders.recordError(
        provider._id,
        err.auditReason,
        err.message,
      );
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
          reason: err.auditReason,
          message: err.message,
        },
      });
      return res.redirect(
        302,
        resolveFrontendRedirectUrl(
          `/login?err=${encodeURIComponent(err.queryErrorCode)}`,
        ),
      );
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

export default router;
