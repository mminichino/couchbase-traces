import type { SsoProviderType } from '@couchbase-traces/common-utils/dist/sso';
import type { Request, Response } from 'express';

import { getMetadataStore, isValidId } from '@/metadata';
import type { IAuthProvider } from '@/metadata/repos/authProviders';
import type { MetadataStore } from '@/metadata/types';
import { recordAuditFromRequest } from '@/rbac/audit';

import type { CompletedSsoLogin, SsoLoginDeniedError } from './loginCompletion';
import { resolveFrontendRedirectUrl } from './policy';

export async function resolveEnabledSsoProviderOrRedirect(
  req: Request,
  res: Response,
  providerId: string,
  expectedProtocol: SsoProviderType,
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
      details: { reason: 'invalid_provider_id', protocol: expectedProtocol },
    });
    res.redirect(
      302,
      resolveFrontendRedirectUrl('/login?err=ssoProviderNotFound'),
    );
    return null;
  }

  const store = getMetadataStore();
  const provider = await store.authProviders.getById(providerId);
  if (!provider || !provider.enabled || provider.type !== expectedProtocol) {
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
        protocol: expectedProtocol,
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

export async function recordAndRedirectSsoSuccess(params: {
  req: Request;
  res: Response;
  store: MetadataStore;
  provider: IAuthProvider;
  completed: CompletedSsoLogin;
  method: SsoProviderType;
  returnTo: string;
}): Promise<void> {
  await params.store.authProviders.recordSuccess(params.provider._id);
  await recordAuditFromRequest(params.req, {
    actorId: params.completed.user._id,
    actorEmail: params.completed.user.email,
    actorType: 'user',
    teamId: params.completed.activeTeamId,
    action: 'auth.login.success',
    targetType: 'auth_provider',
    targetId: params.provider._id,
    outcome: 'allow',
    details: {
      method: params.method,
      providerId: params.provider._id,
      providerName: params.provider.name,
      provisionedNewUser: params.completed.provisionedNewUser,
      linkedExistingUser: params.completed.linkedExistingUser,
    },
  });
  params.res.redirect(302, resolveFrontendRedirectUrl(params.returnTo));
}

export async function recordAndRedirectSsoDenied(params: {
  req: Request;
  res: Response;
  store: MetadataStore;
  provider: IAuthProvider;
  protocol: SsoProviderType;
  err: SsoLoginDeniedError;
}): Promise<void> {
  await params.store.authProviders.recordError(
    params.provider._id,
    params.err.auditReason,
    params.err.message,
  );
  await recordAuditFromRequest(params.req, {
    actorId: null,
    actorEmail: null,
    actorType: 'anonymous',
    action: 'sso.login.denied',
    targetType: 'auth_provider',
    targetId: params.provider._id,
    outcome: 'deny',
    details: {
      protocol: params.protocol,
      reason: params.err.auditReason,
      message: params.err.message,
    },
  });
  params.res.redirect(
    302,
    resolveFrontendRedirectUrl(
      `/login?err=${encodeURIComponent(params.err.queryErrorCode)}`,
    ),
  );
}
