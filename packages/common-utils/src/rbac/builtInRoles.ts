import {
  DATA_PRIVILEGES,
  FEATURE_KEYS,
  type FeatureLevel,
  type FeaturesMap,
  type RoleDefinition,
} from './privileges';

export const BUILT_IN_ROLE_IDS = [
  'viewer',
  'editor',
  'admin',
  'superuser',
] as const;

export type BuiltInRoleId = (typeof BUILT_IN_ROLE_IDS)[number];

const BUILT_IN_ID_SET: ReadonlySet<string> = new Set(BUILT_IN_ROLE_IDS);

export function isBuiltInRoleId(id: string): id is BuiltInRoleId {
  return BUILT_IN_ID_SET.has(id);
}

export function createFeaturesMap(
  mapper: (key: (typeof FEATURE_KEYS)[number]) => FeatureLevel,
): FeaturesMap {
  return {
    search: mapper('search'),
    charts: mapper('charts'),
    dashboards: mapper('dashboards'),
    traces: mapper('traces'),
    sessions: mapper('sessions'),
    presetViews: mapper('presetViews'),
    alerts: mapper('alerts'),
    webhooks: mapper('webhooks'),
    sources: mapper('sources'),
    apiKeys: mapper('apiKeys'),
    ai: mapper('ai'),
    mcp: mapper('mcp'),
    clusterMonitor: mapper('clusterMonitor'),
    iac: mapper('iac'),
    fileUpload: mapper('fileUpload'),
    rawQuery: mapper('rawQuery'),
  };
}

export function buildFeaturesMap(
  base: FeatureLevel,
  overrides: Partial<FeaturesMap> = {},
): FeaturesMap {
  return { ...createFeaturesMap(() => base), ...overrides };
}

function deepFreeze<T>(obj: T): T {
  if (obj !== null && typeof obj === 'object') {
    Object.freeze(obj);
    for (const val of Object.values(obj)) {
      deepFreeze(val);
    }
  }
  return obj;
}

const VIEWER_ROLE: RoleDefinition = deepFreeze({
  id: 'viewer',
  name: 'Viewer',
  description:
    'Read-only access to search, charts, dashboards, traces, sessions, alerts, and sources.',
  builtIn: true,
  superuser: false,
  features: buildFeaturesMap('read', {
    iac: 'none',
    fileUpload: 'none',
    rawQuery: 'none',
  }),
  subFeatures: {
    searchExportData: false,
    dashboardsExportData: false,
    dashboardsExportPdf: false,
  },
  teamAdmin: {
    manageTeam: false,
    manageSecurity: false,
  },
  sourceGrants: [
    {
      sourcePatterns: ['*'],
      privileges: ['read'],
    },
  ],
  systemKeyspaces: false,
});

const EDITOR_ROLE: RoleDefinition = deepFreeze({
  id: 'editor',
  name: 'Editor',
  description:
    'Create and edit saved searches, dashboards, alerts, and webhooks; read sources and run queries.',
  builtIn: true,
  superuser: false,
  features: buildFeaturesMap('all', {
    sources: 'read',
    apiKeys: 'read',
    iac: 'read',
    fileUpload: 'none',
    rawQuery: 'read',
  }),
  subFeatures: {
    searchExportData: true,
    dashboardsExportData: true,
    dashboardsExportPdf: true,
  },
  teamAdmin: {
    manageTeam: false,
    manageSecurity: false,
  },
  sourceGrants: [
    {
      sourcePatterns: ['*'],
      privileges: ['read'],
    },
  ],
  systemKeyspaces: false,
});

const ADMIN_ROLE: RoleDefinition = deepFreeze({
  id: 'admin',
  name: 'Admin',
  description:
    'Full access within a team, including sources, connections, organization API keys, and team settings.',
  builtIn: true,
  superuser: false,
  features: buildFeaturesMap('all'),
  subFeatures: {
    searchExportData: true,
    dashboardsExportData: true,
    dashboardsExportPdf: true,
  },
  teamAdmin: {
    manageTeam: true,
    manageSecurity: false,
  },
  sourceGrants: [
    {
      sourcePatterns: ['*'],
      privileges: [...DATA_PRIVILEGES],
    },
  ],
  systemKeyspaces: true,
});

const SUPERUSER_ROLE: RoleDefinition = deepFreeze({
  id: 'superuser',
  name: 'Superuser',
  description:
    'Global administrator across all teams, users, memberships, roles, SSO providers, and audit logs.',
  builtIn: true,
  superuser: true,
  features: buildFeaturesMap('all'),
  subFeatures: {
    searchExportData: true,
    dashboardsExportData: true,
    dashboardsExportPdf: true,
  },
  teamAdmin: {
    manageTeam: true,
    manageSecurity: true,
  },
  sourceGrants: [
    {
      sourcePatterns: ['*'],
      privileges: [...DATA_PRIVILEGES],
    },
  ],
  systemKeyspaces: true,
});

export const BUILT_IN_ROLES: Readonly<Record<BuiltInRoleId, RoleDefinition>> =
  Object.freeze({
    viewer: VIEWER_ROLE,
    editor: EDITOR_ROLE,
    admin: ADMIN_ROLE,
    superuser: SUPERUSER_ROLE,
  });

export const BUILT_IN_ROLE_LIST: readonly RoleDefinition[] = Object.freeze([
  VIEWER_ROLE,
  EDITOR_ROLE,
  ADMIN_ROLE,
  SUPERUSER_ROLE,
]);

export function getBuiltInRole(id: string): RoleDefinition | undefined {
  switch (id) {
    case 'viewer':
      return BUILT_IN_ROLES.viewer;
    case 'editor':
      return BUILT_IN_ROLES.editor;
    case 'admin':
      return BUILT_IN_ROLES.admin;
    case 'superuser':
      return BUILT_IN_ROLES.superuser;
    default:
      return undefined;
  }
}
