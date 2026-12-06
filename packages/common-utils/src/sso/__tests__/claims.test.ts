import {
  computeMembershipReconciliationDiff,
  computeTargetSsoMemberships,
  extractMappedClaims,
  matchesGroupPattern,
  ssoMembershipOrigin,
} from '@/sso/claims';
import { ClaimMappingSchema } from '@/sso/types';

describe('SSO claim extraction, group pattern matching, and origin-isolated reconciliation', () => {
  const defaultMapping = ClaimMappingSchema.parse({});

  it('extracts nested claim paths, normalizes groups, and resolves email verification', () => {
    const mapping = ClaimMappingSchema.parse({
      email: 'profile.mail',
      emailVerified: 'profile.verified',
      name: 'profile.displayName',
      groups: 'authz.roles',
      extraAttributes: {
        department: 'org.dept',
        regions: 'org.regions',
      },
    });

    const extracted = extractMappedClaims(
      {
        sub: 'user-123',
        profile: {
          mail: '  Alice.SRE@Example.COM ',
          verified: 'true',
          displayName: 'Alice SRE',
        },
        authz: {
          roles: ['sre-admins', 'dev-team', 'sre-admins', '  '],
        },
        org: {
          dept: 'Infrastructure',
          regions: ['us-east', 'eu-west'],
        },
      },
      mapping,
    );

    expect(extracted).toEqual({
      subject: 'user-123',
      email: 'alice.sre@example.com',
      emailVerified: true,
      name: 'Alice SRE',
      groups: ['sre-admins', 'dev-team'],
      extraAttributes: {
        department: 'Infrastructure',
        regions: ['us-east', 'eu-west'],
      },
    });

    // Comma-separated string groups are also split cleanly
    const csvGroups = extractMappedClaims(
      {
        sub: 'u2',
        email: 'bob@example.com',
        email_verified: false,
        groups: 'team-a, team-b , team-a',
      },
      defaultMapping,
    );
    expect(csvGroups.groups).toEqual(['team-a', 'team-b']);
    expect(csvGroups.emailVerified).toBe(false);
  });

  it('matches exact, glob, and regex group patterns safely', () => {
    expect(matchesGroupPattern('sre-admins', 'sre-admins', 'exact')).toBe(true);
    expect(matchesGroupPattern('sre-admin', 'sre-admins', 'exact')).toBe(false);

    expect(matchesGroupPattern('eng-platform', 'eng-*', 'glob')).toBe(true);
    expect(matchesGroupPattern('ops-platform', 'eng-*', 'glob')).toBe(false);

    expect(matchesGroupPattern('sre-prod', '^sre-(prod|stage)$', 'regex')).toBe(
      true,
    );
    expect(matchesGroupPattern('sre-dev', '^sre-(prod|stage)$', 'regex')).toBe(
      false,
    );
    // Invalid regex never throws — returns false
    expect(matchesGroupPattern('anything', '[unclosed', 'regex')).toBe(false);
  });

  it('unions roleIds across multiple matching rules for the same team and falls back to defaultTeamId only when zero rules match', () => {
    const validTeams = new Set(['team-eng', 'team-fallback']);
    const rules = [
      {
        matchType: 'glob' as const,
        groupPattern: 'eng-*',
        teamId: 'team-eng',
        roleIds: ['viewer'],
      },
      {
        matchType: 'exact' as const,
        groupPattern: 'eng-leads',
        teamId: 'team-eng',
        roleIds: ['editor', 'team-admin'],
      },
    ];

    const matched = computeTargetSsoMemberships(
      ['eng-backend', 'eng-leads'],
      rules,
      {
        validTeamIds: validTeams,
        defaultTeamId: 'team-fallback',
        defaultRoleIds: ['viewer'],
      },
    );
    expect(matched).toEqual([
      { teamId: 'team-eng', roleIds: ['editor', 'team-admin', 'viewer'] },
    ]);

    const fallback = computeTargetSsoMemberships(['marketing'], rules, {
      validTeamIds: validTeams,
      defaultTeamId: 'team-fallback',
      defaultRoleIds: ['viewer'],
    });
    expect(fallback).toEqual([
      { teamId: 'team-fallback', roleIds: ['viewer'] },
    ]);
  });

  it('strictly preserves local and other-IdP memberships during reconciliation', () => {
    const providerA = 'prov-okta';
    const providerB = 'prov-entra';

    const existing = [
      { teamId: 'team-local', roleIds: ['team-admin'], origin: 'local' },
      {
        teamId: 'team-other-sso',
        roleIds: ['editor'],
        origin: ssoMembershipOrigin(providerB),
      },
      {
        teamId: 'team-stale-okta',
        roleIds: ['viewer'],
        origin: ssoMembershipOrigin(providerA),
      },
      {
        teamId: 'team-updated-okta',
        roleIds: ['viewer'],
        origin: ssoMembershipOrigin(providerA),
      },
    ];

    const targetRoles = [
      { teamId: 'team-local', roleIds: ['viewer'] }, // Must NOT overwrite local membership!
      { teamId: 'team-updated-okta', roleIds: ['editor'] }, // Must update roles!
      { teamId: 'team-new-okta', roleIds: ['viewer'] }, // Must add!
    ];

    const diff = computeMembershipReconciliationDiff(
      existing,
      targetRoles,
      providerA,
    );

    expect(diff.toAdd).toEqual([
      {
        teamId: 'team-new-okta',
        roleIds: ['viewer'],
        origin: 'sso:prov-okta',
      },
    ]);
    expect(diff.toUpdate).toEqual([
      {
        teamId: 'team-updated-okta',
        previousRoleIds: ['viewer'],
        roleIds: ['editor'],
        origin: 'sso:prov-okta',
      },
    ]);
    expect(diff.toRemove).toEqual([
      { teamId: 'team-stale-okta', origin: 'sso:prov-okta' },
    ]);
    expect(diff.resultingTeamIds.sort()).toEqual(
      [
        'team-local',
        'team-other-sso',
        'team-updated-okta',
        'team-new-okta',
      ].sort(),
    );
  });
});
