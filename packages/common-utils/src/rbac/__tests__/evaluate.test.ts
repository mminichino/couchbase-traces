import {
  buildFeaturesMap,
  BUILT_IN_ROLE_IDS,
  BUILT_IN_ROLES,
  can,
  canManageSecurity,
  canManageTeam,
  dataPrivilegesFor,
  FEATURE_KEYS,
  getBuiltInRole,
  hasDataPrivilege,
  hasFeature,
  hasSubFeature,
  intersectEffectivePrivileges,
  isBuiltInRoleId,
  isPrivilegeSubset,
  matchSourcePattern,
  type PrincipalContext,
  resolveEffectivePrivileges,
  resolveSourceAccess,
  type RoleDefinition,
  SUPERUSER_EFFECTIVE_PRIVILEGES,
  unionRoleDefinitions,
} from '@/rbac';

const basePrincipal: PrincipalContext = {
  userId: '507f1f77bcf86cd799439011',
  email: 'alice@example.com',
  name: 'Alice',
  isSuperuser: false,
  activeTeamId: '507f1f77bcf86cd799439022',
  memberTeamIds: ['507f1f77bcf86cd799439022'],
};

describe('RBAC built-in roles and privilege engine', () => {
  it('defines immutable built-in roles viewer, editor, admin, superuser', () => {
    expect(BUILT_IN_ROLE_IDS).toEqual([
      'viewer',
      'editor',
      'admin',
      'superuser',
    ]);
    for (const id of BUILT_IN_ROLE_IDS) {
      expect(isBuiltInRoleId(id)).toBe(true);
      const role = getBuiltInRole(id);
      expect(role?.builtIn).toBe(true);
      expect(Object.isFrozen(role)).toBe(true);
      expect(Object.isFrozen(role?.features)).toBe(true);
    }
    expect(isBuiltInRoleId('custom-role')).toBe(false);
    expect(getBuiltInRole('custom-role')).toBeUndefined();
  });

  it('enforces viewer feature matrix: read on standard features, none on fileUpload/rawQuery/iac', () => {
    const eff = resolveEffectivePrivileges({
      principal: basePrincipal,
      teamRoles: [BUILT_IN_ROLES.viewer],
      membershipRoles: [],
    });

    expect(eff.superuser).toBe(false);
    expect(can(eff, 'search', 'read')).toBe(true);
    expect(can(eff, 'search', 'all')).toBe(false);
    expect(can(eff, 'dashboards', 'read')).toBe(true);
    expect(can(eff, 'dashboards', 'all')).toBe(false);
    expect(can(eff, 'sources', 'read')).toBe(true);
    expect(can(eff, 'sources', 'all')).toBe(false);
    expect(can(eff, 'apiKeys', 'read')).toBe(true);
    expect(can(eff, 'apiKeys', 'all')).toBe(false);
    expect(can(eff, 'fileUpload', 'read')).toBe(false);
    expect(can(eff, 'rawQuery', 'read')).toBe(false);
    expect(can(eff, 'iac', 'read')).toBe(false);
    expect(hasSubFeature(eff, 'searchExportData')).toBe(false);
    expect(hasSubFeature(eff, 'dashboardsExportData')).toBe(false);
    expect(hasSubFeature(eff, 'dashboardsExportPdf')).toBe(false);
    expect(canManageTeam(eff)).toBe(false);
    expect(canManageSecurity(eff)).toBe(false);
    expect(hasDataPrivilege(eff, 'logs-prod', 'read')).toBe(true);
    expect(hasDataPrivilege(eff, 'logs-prod', 'write')).toBe(false);
  });

  it('enforces editor feature matrix: all on content, read on sources/apiKeys/iac/rawQuery, none on fileUpload', () => {
    const eff = resolveEffectivePrivileges({
      principal: basePrincipal,
      teamRoles: [],
      membershipRoles: [BUILT_IN_ROLES.editor],
    });

    expect(can(eff, 'search', 'all')).toBe(true);
    expect(can(eff, 'dashboards', 'all')).toBe(true);
    expect(can(eff, 'alerts', 'all')).toBe(true);
    expect(can(eff, 'webhooks', 'all')).toBe(true);
    expect(can(eff, 'sources', 'read')).toBe(true);
    expect(can(eff, 'sources', 'all')).toBe(false);
    expect(can(eff, 'apiKeys', 'read')).toBe(true);
    expect(can(eff, 'apiKeys', 'all')).toBe(false);
    expect(can(eff, 'iac', 'read')).toBe(true);
    expect(can(eff, 'iac', 'all')).toBe(false);
    expect(can(eff, 'rawQuery', 'read')).toBe(true);
    expect(can(eff, 'rawQuery', 'all')).toBe(false);
    expect(can(eff, 'fileUpload', 'read')).toBe(false);
    expect(hasSubFeature(eff, 'searchExportData')).toBe(true);
    expect(hasSubFeature(eff, 'dashboardsExportPdf')).toBe(true);
    expect(canManageTeam(eff)).toBe(false);
    expect(canManageSecurity(eff)).toBe(false);
  });

  it('enforces admin vs superuser boundary: admin manages team, superuser manages security', () => {
    const adminEff = resolveEffectivePrivileges({
      principal: basePrincipal,
      teamRoles: [],
      membershipRoles: [BUILT_IN_ROLES.admin],
    });

    for (const key of FEATURE_KEYS) {
      expect(hasFeature(adminEff, key, 'all')).toBe(true);
    }
    expect(canManageTeam(adminEff)).toBe(true);
    expect(canManageSecurity(adminEff)).toBe(false);
    expect(adminEff.superuser).toBe(false);
    expect(adminEff.systemKeyspaces).toBe(true);
    expect(hasDataPrivilege(adminEff, 'any-source', 'manage')).toBe(true);
    expect(hasDataPrivilege(adminEff, 'any-source', 'delete')).toBe(true);

    const superEff = resolveEffectivePrivileges({
      principal: { ...basePrincipal, isSuperuser: true },
      teamRoles: [],
      membershipRoles: [],
    });
    expect(superEff.superuser).toBe(true);
    expect(canManageTeam(superEff)).toBe(true);
    expect(canManageSecurity(superEff)).toBe(true);
    expect(superEff.systemKeyspaces).toBe(true);
  });

  it('unions team roles and membership roles by taking max feature level and ORing sub-features', () => {
    const customUploadRole: RoleDefinition = {
      id: 'role-uploader',
      name: 'Uploader',
      description: 'Can upload files to logs-*',
      builtIn: false,
      superuser: false,
      features: buildFeaturesMap('none', {
        fileUpload: 'all',
        dashboards: 'read',
      }),
      subFeatures: {
        searchExportData: true,
        dashboardsExportData: false,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: false, manageSecurity: false },
      sourceGrants: [
        {
          sourcePatterns: ['logs-*'],
          privileges: ['write'],
        },
      ],
      systemKeyspaces: false,
    };

    const eff = resolveEffectivePrivileges({
      principal: basePrincipal,
      teamRoles: [BUILT_IN_ROLES.viewer],
      membershipRoles: [customUploadRole],
    });

    expect(eff.roleIds).toEqual(['viewer', 'role-uploader']);
    expect(can(eff, 'fileUpload', 'all')).toBe(true);
    expect(can(eff, 'search', 'read')).toBe(true);
    expect(can(eff, 'search', 'all')).toBe(false);
    expect(hasSubFeature(eff, 'searchExportData')).toBe(true);
    expect(hasSubFeature(eff, 'dashboardsExportPdf')).toBe(false);
    // `write` expands to include `createDoc` on logs-app, while viewer gives `read` everywhere
    expect(dataPrivilegesFor(eff, 'logs-app')).toEqual(
      expect.arrayContaining(['read', 'write', 'createDoc']),
    );
    expect(dataPrivilegesFor(eff, 'metrics-app')).toEqual(['read']);
  });

  it('grants zero capabilities when both teamRoles and membershipRoles are empty', () => {
    const eff = resolveEffectivePrivileges({
      principal: basePrincipal,
      teamRoles: [],
      membershipRoles: [],
    });
    for (const key of FEATURE_KEYS) {
      expect(can(eff, key, 'read')).toBe(false);
    }
    expect(canManageTeam(eff)).toBe(false);
    expect(canManageSecurity(eff)).toBe(false);
    expect(dataPrivilegesFor(eff, 'logs-prod')).toEqual([]);
  });

  it('matches wildcard source patterns and merges row/field restrictions accurately', () => {
    expect(matchSourcePattern('*', 'anything')).toBe(true);
    expect(matchSourcePattern('logs-*', 'logs-prod-eu')).toBe(true);
    expect(matchSourcePattern('logs-*', 'traces-prod')).toBe(false);
    expect(matchSourcePattern('*-prod-*', 'metrics-prod-us')).toBe(true);
    expect(matchSourcePattern('', 'logs')).toBe(false);

    const restrictedRole: RoleDefinition = {
      id: 'r1',
      name: 'Restricted',
      description: '',
      builtIn: false,
      superuser: false,
      features: buildFeaturesMap('read'),
      subFeatures: {
        searchExportData: false,
        dashboardsExportData: false,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: false, manageSecurity: false },
      sourceGrants: [
        {
          sourcePatterns: ['logs-*'],
          privileges: ['read'],
          rowFilter: { language: 'lucene', expression: 'env:staging' },
          fieldGrant: { allow: ['Timestamp', 'Body'], except: ['Body.secret'] },
        },
      ],
      systemKeyspaces: false,
    };

    const effRestricted = unionRoleDefinitions([restrictedRole]);
    const access1 = resolveSourceAccess(effRestricted, {
      id: 'src1',
      name: 'Logs Staging',
    });
    expect(access1.matched).toBe(true);
    expect(access1.unrestrictedRows).toBe(false);
    expect(access1.rowFilters).toHaveLength(1);
    expect(access1.unrestrictedFields).toBe(false);
    expect(access1.fieldGrants).toHaveLength(1);

    // Unioning with an unrestricted viewer role lifts row/field restrictions
    const effUnioned = unionRoleDefinitions([
      restrictedRole,
      BUILT_IN_ROLES.viewer,
    ]);
    const access2 = resolveSourceAccess(effUnioned, {
      id: 'src1',
      name: 'Logs Staging',
    });
    expect(access2.unrestrictedRows).toBe(true);
    expect(access2.rowFilters).toEqual([]);
    expect(access2.unrestrictedFields).toBe(true);
    expect(access2.fieldGrants).toEqual([]);
  });

  it('caps org API key privileges to key roles intersected with creator current privileges', () => {
    // Key was created with `admin`, then creator was later demoted to `viewer`.
    const creatorNowViewer = unionRoleDefinitions([BUILT_IN_ROLES.viewer]);
    const keyEff = resolveEffectivePrivileges({
      principal: { ...basePrincipal, isSuperuser: true }, // ignored for orgKeyRoleCap
      teamRoles: [BUILT_IN_ROLES.admin], // ignored for orgKeyRoleCap
      membershipRoles: [],
      orgKeyRoleCap: [BUILT_IN_ROLES.admin],
      creatorEffective: creatorNowViewer,
    });

    expect(keyEff.superuser).toBe(false);
    expect(can(keyEff, 'dashboards', 'read')).toBe(true);
    expect(can(keyEff, 'dashboards', 'all')).toBe(false);
    expect(canManageTeam(keyEff)).toBe(false);
    expect(hasDataPrivilege(keyEff, 'logs-prod', 'read')).toBe(true);
    expect(hasDataPrivilege(keyEff, 'logs-prod', 'write')).toBe(false);

    // Intersecting with superuser preserves key role bounds
    const keyWithSuperCreator = intersectEffectivePrivileges(
      unionRoleDefinitions([BUILT_IN_ROLES.editor]),
      SUPERUSER_EFFECTIVE_PRIVILEGES,
    );
    expect(keyWithSuperCreator.superuser).toBe(false);
    expect(can(keyWithSuperCreator, 'dashboards', 'all')).toBe(true);
    expect(can(keyWithSuperCreator, 'sources', 'all')).toBe(false);
  });

  it('detects privilege escalation attempts via isPrivilegeSubset', () => {
    const editorEff = unionRoleDefinitions([BUILT_IN_ROLES.editor]);
    const viewerEff = unionRoleDefinitions([BUILT_IN_ROLES.viewer]);
    const adminEff = unionRoleDefinitions([BUILT_IN_ROLES.admin]);

    expect(isPrivilegeSubset(viewerEff, editorEff)).toEqual({
      allowed: true,
      violations: [],
    });

    const escalation = isPrivilegeSubset(adminEff, editorEff);
    expect(escalation.allowed).toBe(false);
    expect(escalation.violations).toEqual(
      expect.arrayContaining([
        'teamAdmin.manageTeam',
        'systemKeyspaces',
        'feature:sources:all',
        'feature:apiKeys:all',
      ]),
    );

    expect(
      isPrivilegeSubset(SUPERUSER_EFFECTIVE_PRIVILEGES, adminEff).allowed,
    ).toBe(false);
    expect(
      isPrivilegeSubset(adminEff, SUPERUSER_EFFECTIVE_PRIVILEGES).allowed,
    ).toBe(true);
  });
});
