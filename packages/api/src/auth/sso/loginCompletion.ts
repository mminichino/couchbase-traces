import {
  computeMembershipReconciliationDiff,
  computeTargetSsoMemberships,
  extractMappedClaims,
} from '@couchbase-traces/common-utils/dist/sso';
import type { Request } from 'express';

import { getMetadataStore } from '@/metadata';
import type { IAuthProvider } from '@/metadata/repos/authProviders';
import type { IUser } from '@/metadata/schemas/user';
import { recordAuditFromRequest } from '@/rbac/audit';

export class SsoLoginDeniedError extends Error {
  constructor(
    public readonly queryErrorCode: string,
    public readonly auditReason: string,
    message: string,
  ) {
    super(message);
    this.name = 'SsoLoginDeniedError';
  }
}

export interface VerifiedSsoAssertion {
  provider: IAuthProvider;
  claims: Record<string, unknown>;
  /** Optional raw ID token (OIDC) or SAML session index for RP/SP logout. */
  idTokenHint?: string;
  samlNameId?: string;
  samlSessionIndex?: string;
}

export interface CompletedSsoLogin {
  user: IUser;
  activeTeamId: string;
  provisionedNewUser: boolean;
  linkedExistingUser: boolean;
  reconciled: {
    added: string[];
    updated: string[];
    removed: string[];
  };
}

/**
 * Shared identity linking, JIT user provisioning, attribute sync, and
 * `origin: sso:<providerId>` membership reconciliation for both OIDC and SAML.
 */
export async function reconcileAndCompleteSsoLogin(
  req: Request,
  assertion: VerifiedSsoAssertion,
): Promise<CompletedSsoLogin> {
  const store = getMetadataStore();
  const { provider, claims } = assertion;
  const extracted = extractMappedClaims(claims, provider.claimMapping);

  if (!extracted.subject) {
    throw new SsoLoginDeniedError(
      'ssoMissingSubject',
      'missing_subject',
      `IdP assertion did not contain mapped subject claim "${provider.claimMapping.subject}"`,
    );
  }

  if (!extracted.email) {
    throw new SsoLoginDeniedError(
      'ssoMissingEmail',
      'missing_email',
      `IdP assertion did not contain mapped email claim "${provider.claimMapping.email}"`,
    );
  }

  if (provider.allowedEmailDomains.length > 0) {
    const atIdx = extracted.email.lastIndexOf('@');
    const domain = atIdx >= 0 ? extracted.email.slice(atIdx + 1) : '';
    const allowed = provider.allowedEmailDomains.some(
      d => d.toLowerCase() === domain.toLowerCase(),
    );
    if (!allowed) {
      throw new SsoLoginDeniedError(
        'ssoDomainDenied',
        'email_domain_not_allowed',
        `Email domain "${domain}" is not permitted for provider "${provider.name}"`,
      );
    }
  }

  const allTeams = await store.teams.listAll();
  const validTeamIds = new Set(allTeams.map(t => t._id));
  const targetSsoMemberships = computeTargetSsoMemberships(
    extracted.groups,
    provider.groupMappings,
    {
      validTeamIds,
      defaultTeamId: provider.defaultTeamId,
      defaultRoleIds: provider.defaultRoleIds,
    },
  );

  // 1. Resolve existing linked identity or evaluate email-linking / JIT policy
  const existingIdentity = await store.identities.get(
    provider._id,
    extracted.subject,
  );
  let user: IUser | null = existingIdentity
    ? await store.users.getById(existingIdentity.userId)
    : null;

  let provisionedNewUser = false;
  let linkedExistingUser = false;

  if (!user) {
    const existingByEmail = await store.users.getByEmail(extracted.email);
    if (existingByEmail) {
      if (existingByEmail.isVirtual) {
        throw new SsoLoginDeniedError(
          'ssoUnlinkedEmail',
          'email_matches_virtual_account',
          'Cannot link SSO identity to a virtual API key principal',
        );
      }
      const canTrustEmail =
        provider.linkByVerifiedEmail &&
        (extracted.emailVerified || provider.trustUnverifiedEmail);
      if (!canTrustEmail) {
        throw new SsoLoginDeniedError(
          'ssoUnlinkedEmail',
          'email_already_exists_unlinked',
          `Local account for "${extracted.email}" already exists and verified-email linking is not satisfied`,
        );
      }
      user = existingByEmail;
      linkedExistingUser = true;
    } else if (!provider.jitProvisioning) {
      throw new SsoLoginDeniedError(
        'ssoJitDisabled',
        'jit_provisioning_disabled',
        `No account exists for "${extracted.email}" and JIT provisioning is disabled`,
      );
    }
  }

  if (user?.isDisabled) {
    throw new SsoLoginDeniedError(
      'accountDisabled',
      'user_disabled',
      `Account "${user.email}" is disabled`,
    );
  }

  // 2. Compute membership reconciliation diff before creating a brand-new user
  const existingMemberships = user
    ? await store.memberships.listByUser(user._id)
    : [];
  const diff = computeMembershipReconciliationDiff(
    existingMemberships.map(m => ({
      teamId: m.teamId,
      roleIds: m.roleIds,
      origin: m.origin,
    })),
    targetSsoMemberships,
    provider._id,
    validTeamIds,
  );

  // Apply removals & updates FIRST for an existing user so revoked IdP groups
  // immediately drop stale `origin: sso:<providerId>` memberships even when the
  // user is subsequently denied login for having 0 remaining teams!
  if (user) {
    for (const rem of diff.toRemove) {
      await store.memberships.remove(rem.teamId, user._id);
    }
    for (const upd of diff.toUpdate) {
      await store.memberships.setRoles(upd.teamId, user._id, upd.roleIds);
    }
    for (const add of diff.toAdd) {
      await store.memberships.add({
        teamId: add.teamId,
        userId: user._id,
        roleIds: add.roleIds,
        origin: add.origin,
      });
    }

    if (
      diff.toAdd.length > 0 ||
      diff.toUpdate.length > 0 ||
      diff.toRemove.length > 0
    ) {
      await recordAuditFromRequest(req, {
        actorId: user._id,
        actorEmail: user.email,
        actorType: 'user',
        action: 'sso.memberships.reconciled',
        targetType: 'user',
        targetId: user._id,
        outcome: 'allow',
        details: {
          providerId: provider._id,
          providerName: provider.name,
          addedTeams: diff.toAdd.map(a => a.teamId),
          updatedTeams: diff.toUpdate.map(u => u.teamId),
          removedTeams: diff.toRemove.map(r => r.teamId),
        },
      });
    }
  }

  if (diff.resultingTeamIds.length === 0) {
    throw new SsoLoginDeniedError(
      'ssoNoTeam',
      'no_mapped_teams',
      `User "${extracted.email}" has no mapped team memberships for groups [${extracted.groups.join(', ')}]`,
    );
  }

  const preferredActiveTeam =
    user && diff.resultingTeamIds.includes(user.defaultTeam)
      ? user.defaultTeam
      : diff.resultingTeamIds[0];

  // 3. JIT-provision brand-new user now that at least one team is guaranteed
  if (!user) {
    user = await store.users.createSsoUser({
      email: extracted.email,
      name: extracted.name,
      team: preferredActiveTeam,
      attributes:
        Object.keys(extracted.extraAttributes).length > 0
          ? extracted.extraAttributes
          : undefined,
    });
    provisionedNewUser = true;

    for (const add of diff.toAdd) {
      await store.memberships.add({
        teamId: add.teamId,
        userId: user._id,
        roleIds: add.roleIds,
        origin: add.origin,
      });
    }

    await recordAuditFromRequest(req, {
      actorId: user._id,
      actorEmail: user.email,
      actorType: 'user',
      teamId: preferredActiveTeam,
      action: 'sso.user.jit_provisioned',
      targetType: 'user',
      targetId: user._id,
      outcome: 'allow',
      details: {
        providerId: provider._id,
        providerName: provider.name,
        email: user.email,
        teams: diff.resultingTeamIds,
      },
    });
  } else {
    // Sync display name and mapped extraAttributes on existing user
    if (extracted.name && extracted.name !== user.name) {
      user = (await store.users.setName(user._id, extracted.name)) ?? user;
    }
    if (Object.keys(provider.claimMapping.extraAttributes ?? {}).length > 0) {
      const attrMap = new Map<string, string | string[]>(
        Object.entries(user.attributes ?? {}),
      );
      const extractedMap = new Map<string, string | string[]>(
        Object.entries(extracted.extraAttributes),
      );
      for (const attrKey of Object.keys(
        provider.claimMapping.extraAttributes,
      )) {
        const mappedVal = extractedMap.get(attrKey);
        if (mappedVal !== undefined) {
          attrMap.set(attrKey, mappedVal);
        } else {
          attrMap.delete(attrKey);
        }
      }
      user =
        (await store.users.setAttributes(
          user._id,
          Object.fromEntries(attrMap),
        )) ?? user;
    }
    if (!diff.resultingTeamIds.includes(user.defaultTeam)) {
      user =
        (await store.users.setDefaultTeam(user._id, preferredActiveTeam)) ??
        user;
    }
  }

  // 4. Upsert external identity binding
  await store.identities.upsert({
    providerId: provider._id,
    subject: extracted.subject,
    userId: user._id,
    email: extracted.email,
    name: extracted.name,
    lastGroups: extracted.groups,
  });

  if (linkedExistingUser) {
    await recordAuditFromRequest(req, {
      actorId: user._id,
      actorEmail: user.email,
      actorType: 'user',
      teamId: preferredActiveTeam,
      action: 'sso.identity.linked_by_email',
      targetType: 'user',
      targetId: user._id,
      outcome: 'allow',
      details: {
        providerId: provider._id,
        providerName: provider.name,
        subject: extracted.subject,
      },
    });
  }

  return {
    user,
    activeTeamId: preferredActiveTeam,
    provisionedNewUser,
    linkedExistingUser,
    reconciled: {
      added: diff.toAdd.map(a => a.teamId),
      updated: diff.toUpdate.map(u => u.teamId),
      removed: diff.toRemove.map(r => r.teamId),
    },
  };
}

export async function establishSsoSession(
  req: Request,
  completed: CompletedSsoLogin,
  provider: IAuthProvider,
  extras?: {
    idTokenHint?: string;
    samlNameId?: string;
    samlSessionIndex?: string;
  },
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    if (typeof req.session?.regenerate === 'function') {
      req.session.regenerate(err => (err ? reject(err) : resolve()));
    } else {
      resolve();
    }
  });

  await new Promise<void>((resolve, reject) => {
    req.login(completed.user, err => (err ? reject(err) : resolve()));
  });

  if (req.session) {
    req.session.activeTeamId = completed.activeTeamId;
    req.session.ssoProviderId = provider._id;
    if (extras?.idTokenHint) {
      req.session.ssoIdToken = extras.idTokenHint;
    }
    if (extras?.samlNameId) {
      req.session.ssoSamlNameId = extras.samlNameId;
    }
    if (extras?.samlSessionIndex) {
      req.session.ssoSamlSessionIndex = extras.samlSessionIndex;
    }
    if (typeof req.session.save === 'function') {
      await new Promise<void>((resolve, reject) => {
        req.session.save(err => (err ? reject(err) : resolve()));
      });
    }
  }
}
