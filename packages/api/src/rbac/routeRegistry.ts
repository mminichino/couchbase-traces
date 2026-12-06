import type {
  FeatureKey,
  SubFeatures,
} from '@couchbase-traces/common-utils/dist/rbac';

import { buildDataApiRoutePrivileges } from './dataApiRouteSpecs';

export type RoutePrivilegeSpec =
  | { kind: 'public' }
  | { kind: 'authenticated' }
  | { kind: 'feature'; feature: FeatureKey; level: 'read' | 'all' }
  | {
      kind: 'anyFeature';
      features: readonly FeatureKey[];
      level: 'read' | 'all';
    }
  | {
      kind: 'allFeatures';
      requirements: readonly { feature: FeatureKey; level: 'read' | 'all' }[];
    }
  | { kind: 'subFeature'; subFeature: keyof SubFeatures }
  | { kind: 'manageTeam' }
  | { kind: 'manageTeamOrSecurity' }
  | { kind: 'manageSecurity' }
  | { kind: 'rolePickerRead' };

export const priv = {
  public: (): RoutePrivilegeSpec => ({ kind: 'public' }),
  authenticated: (): RoutePrivilegeSpec => ({ kind: 'authenticated' }),
  feature: (
    feature: FeatureKey,
    level: 'read' | 'all',
  ): RoutePrivilegeSpec => ({
    kind: 'feature',
    feature,
    level,
  }),
  anyFeature: (
    features: readonly FeatureKey[],
    level: 'read' | 'all',
  ): RoutePrivilegeSpec => ({
    kind: 'anyFeature',
    features,
    level,
  }),
  allFeatures: (
    requirements: readonly { feature: FeatureKey; level: 'read' | 'all' }[],
  ): RoutePrivilegeSpec => ({
    kind: 'allFeatures',
    requirements,
  }),
  subFeature: (subFeature: keyof SubFeatures): RoutePrivilegeSpec => ({
    kind: 'subFeature',
    subFeature,
  }),
  manageTeam: (): RoutePrivilegeSpec => ({ kind: 'manageTeam' }),
  manageTeamOrSecurity: (): RoutePrivilegeSpec => ({
    kind: 'manageTeamOrSecurity',
  }),
  manageSecurity: (): RoutePrivilegeSpec => ({ kind: 'manageSecurity' }),
  rolePickerRead: (): RoutePrivilegeSpec => ({ kind: 'rolePickerRead' }),
};

/**
 * Exhaustive HTTP route privilege registry (`"<METHOD> <PATH>"`) across:
 * - Main API app (`packages/api/src/api-app.ts`, including `/mcp` and `/api/v2`)
 * - Standalone OpAMP app (`packages/api/src/opamp/app.ts`, prefixed `opamp:`)
 *
 * Verified 1-to-1 against live Express stacks by
 * `packages/api/src/rbac/__tests__/routeRegistry.test.ts`.
 */
export const HTTP_ROUTE_PRIVILEGES: Readonly<
  Record<string, RoutePrivilegeSpec>
> = {
  // Public & auth routes (root.ts)
  'GET /health': priv.public(),
  'GET /ready': priv.public(),
  'GET /installation': priv.public(),
  'POST /login/password': priv.public(),
  'POST /register/password': priv.public(),
  'GET /logout': priv.public(),
  'GET /team/invite/:token': priv.public(),
  'POST /team/setup/:token': priv.public(),

  // Public SSO endpoints (/auth)
  'GET /auth/providers': priv.public(),
  'GET /auth/oidc/:providerId/login': priv.public(),
  'GET /auth/oidc/:providerId/callback': priv.public(),
  'GET /auth/saml/:providerId/metadata': priv.public(),
  'GET /auth/saml/:providerId/login': priv.public(),
  'POST /auth/saml/:providerId/acs': priv.public(),
  'GET /auth/saml/:providerId/slo': priv.public(),
  'POST /auth/saml/:providerId/slo': priv.public(),

  // MCP HTTP transport (/mcp)
  'GET /mcp': priv.public(),
  'DELETE /mcp': priv.public(),
  'POST /mcp': priv.feature('mcp', 'read'),

  // AI assistant (/ai)
  'POST /ai/assistant': priv.feature('ai', 'read'),

  // Alerts (/alerts)
  'GET /alerts': priv.feature('alerts', 'read'),
  'GET /alerts/:id': priv.feature('alerts', 'read'),
  'GET /alerts/:id/evaluations': priv.feature('alerts', 'read'),
  'GET /alerts/:id/history': priv.feature('alerts', 'read'),
  'POST /alerts': priv.feature('alerts', 'all'),
  'PUT /alerts/:id': priv.feature('alerts', 'all'),
  'DELETE /alerts/:id': priv.feature('alerts', 'all'),
  'POST /alerts/:id/silenced': priv.feature('alerts', 'all'),
  'DELETE /alerts/:id/silenced': priv.feature('alerts', 'all'),

  // Dashboards & preset dashboard filters (/dashboards)
  'GET /dashboards': priv.feature('dashboards', 'read'),
  'GET /dashboards/:id': priv.feature('dashboards', 'read'),
  'POST /dashboards': priv.feature('dashboards', 'all'),
  'PATCH /dashboards/:id': priv.feature('dashboards', 'all'),
  'DELETE /dashboards/:id': priv.feature('dashboards', 'all'),
  'GET /dashboards/preset/:presetDashboard/filters': priv.feature(
    'presetViews',
    'read',
  ),
  'PUT /dashboards/preset/:presetDashboard/filter': priv.feature(
    'presetViews',
    'all',
  ),
  'POST /dashboards/preset/:presetDashboard/filter': priv.feature(
    'presetViews',
    'all',
  ),
  'DELETE /dashboards/preset/:presetDashboard/filter/:id': priv.feature(
    'presetViews',
    'all',
  ),

  // Current user profile & workspace switching (/me)
  'GET /me': priv.authenticated(),
  'POST /me/active-team': priv.authenticated(),
  'PATCH /me/accessKey': priv.feature('apiKeys', 'read'),
  'POST /me/onboarding/task': priv.authenticated(),
  'PATCH /me/onboarding/dismiss': priv.authenticated(),

  // Security administration: teams & memberships (/security/teams)
  'GET /security/teams': priv.manageSecurity(),
  'GET /security/teams/users': priv.manageSecurity(),
  'POST /security/teams': priv.manageSecurity(),
  'PATCH /security/teams/:id': priv.manageTeamOrSecurity(),
  'DELETE /security/teams/:id': priv.manageSecurity(),
  'GET /security/teams/:id/delete-status': priv.manageSecurity(),
  'GET /security/teams/:id/members': priv.manageTeamOrSecurity(),
  'POST /security/teams/:id/members': priv.manageSecurity(),
  'PATCH /security/teams/:id/members/:userId': priv.manageSecurity(),
  'DELETE /security/teams/:id/members/:userId': priv.manageSecurity(),
  'DELETE /security/teams/:id/invitations/:inviteId': priv.manageSecurity(),

  // Security administration: users (/security/users)
  'GET /security/users': priv.manageSecurity(),
  'POST /security/users': priv.manageSecurity(),
  'PATCH /security/users/:id': priv.manageSecurity(),
  'POST /security/users/:id/reset-password': priv.manageSecurity(),
  'DELETE /security/users/:id': priv.manageSecurity(),

  // Security administration: roles (/security/roles)
  'GET /security/roles': priv.rolePickerRead(),
  'POST /security/roles': priv.manageSecurity(),
  'POST /security/roles/preview': priv.manageSecurity(),
  'PUT /security/roles/:id': priv.manageSecurity(),
  'DELETE /security/roles/:id': priv.manageSecurity(),

  // Security administration: audit logs (/security/audit-logs)
  'GET /security/audit-logs': priv.manageSecurity(),

  // Security administration: SSO providers (/security/sso)
  'GET /security/sso/providers': priv.manageSecurity(),
  'POST /security/sso/providers': priv.manageSecurity(),
  'POST /security/sso/providers/test': priv.manageSecurity(),
  'POST /security/sso/providers/:id/test': priv.manageSecurity(),
  'PATCH /security/sso/providers/:id': priv.manageSecurity(),
  'DELETE /security/sso/providers/:id': priv.manageSecurity(),
  'POST /security/sso/saml/parse-metadata': priv.manageSecurity(),
  'POST /security/sso/saml/generate-keypair': priv.manageSecurity(),
  'POST /security/sso/providers/:id/refresh-metadata': priv.manageSecurity(),

  // Team settings & org API keys (/team)
  'GET /team': priv.authenticated(),
  'PATCH /team/apiKey': priv.manageTeam(),
  'PATCH /team/name': priv.manageTeam(),
  'PATCH /team/query-settings': priv.feature('sources', 'all'),
  'POST /team/invitation': priv.manageSecurity(),
  'GET /team/invitations': priv.manageTeamOrSecurity(),
  'DELETE /team/invitation/:id': priv.manageSecurity(),
  'GET /team/members': priv.manageTeamOrSecurity(),
  'DELETE /team/member/:id': priv.manageSecurity(),
  'GET /team/tags': priv.authenticated(),
  'GET /team/api-keys': priv.feature('apiKeys', 'all'),
  'POST /team/api-keys': priv.feature('apiKeys', 'all'),
  'PATCH /team/api-keys/:id': priv.feature('apiKeys', 'all'),
  'DELETE /team/api-keys/:id': priv.feature('apiKeys', 'all'),

  // Webhooks (/webhooks)
  'GET /webhooks': priv.feature('webhooks', 'read'),
  'POST /webhooks': priv.feature('webhooks', 'all'),
  'PUT /webhooks/:id': priv.feature('webhooks', 'all'),
  'DELETE /webhooks/:id': priv.feature('webhooks', 'all'),
  'POST /webhooks/test': priv.feature('webhooks', 'all'),

  // Connections (/connections)
  'GET /connections': priv.feature('sources', 'read'),
  'POST /connections': priv.feature('sources', 'all'),
  'PUT /connections/:id': priv.feature('sources', 'all'),
  'DELETE /connections/:id': priv.feature('sources', 'all'),
  'GET /connections/:id/keyspaces': priv.feature('sources', 'all'),
  'GET /connections/:id/version': priv.authenticated(),
  'GET /connections/:id/credential-scope': priv.feature('sources', 'all'),

  // Sources (/sources)
  'GET /sources': priv.feature('sources', 'read'),
  'POST /sources': priv.feature('sources', 'all'),
  'PUT /sources/:id': priv.feature('sources', 'all'),
  'DELETE /sources/:id': priv.feature('sources', 'all'),

  // Saved searches (/saved-search)
  'GET /saved-search': priv.feature('search', 'read'),
  'POST /saved-search': priv.feature('search', 'all'),
  'PATCH /saved-search/:id': priv.feature('search', 'all'),
  'DELETE /saved-search/:id': priv.feature('search', 'all'),

  // Favorites (/favorites)
  'GET /favorites': priv.authenticated(),
  'PUT /favorites': priv.authenticated(),
  'DELETE /favorites/:resourceType/:resourceId': priv.authenticated(),

  // Pinned filters (/pinned-filters)
  'GET /pinned-filters': priv.feature('search', 'read'),
  'PUT /pinned-filters': priv.feature('search', 'all'),

  // Couchbase cluster monitor (/couchbase/cluster)
  'GET /couchbase/cluster/:connectionId/status': priv.feature(
    'clusterMonitor',
    'read',
  ),
  'GET /couchbase/cluster/:connectionId/infrastructure': priv.feature(
    'clusterMonitor',
    'read',
  ),
  'GET /couchbase/cluster/:connectionId/queries': priv.feature(
    'clusterMonitor',
    'read',
  ),

  // Couchbase data plane (/couchbase)
  'POST /couchbase/test': priv.feature('sources', 'all'),
  'POST /couchbase/test-source': priv.feature('sources', 'all'),
  'POST /couchbase/query': priv.feature('rawQuery', 'read'),
  'POST /couchbase/query-config': priv.anyFeature(
    [
      'search',
      'charts',
      'dashboards',
      'traces',
      'sessions',
      'presetViews',
      'alerts',
      'rawQuery',
    ],
    'read',
  ),
  'POST /couchbase/metadata': priv.anyFeature(
    [
      'search',
      'charts',
      'dashboards',
      'traces',
      'sessions',
      'presetViews',
      'sources',
      'alerts',
      'rawQuery',
    ],
    'read',
  ),
  'POST /couchbase/service-map': priv.anyFeature(
    ['traces', 'presetViews'],
    'read',
  ),
  'POST /couchbase/sessions-list': priv.feature('sessions', 'read'),

  // Infrastructure-as-Code (/iac)
  'GET /iac/import-manifest': priv.feature('iac', 'read'),

  // File upload (/uploads)
  'GET /uploads/config': priv.feature('fileUpload', 'read'),
  'POST /uploads/sessions': priv.feature('fileUpload', 'all'),
  'POST /uploads/sessions/:id/chunks': priv.feature('fileUpload', 'all'),
  'POST /uploads/sessions/:id/analyze': priv.feature('fileUpload', 'all'),
  'POST /uploads/validate-target': priv.feature('fileUpload', 'all'),
  'POST /uploads/import': priv.feature('fileUpload', 'all'),
  'GET /uploads/jobs': priv.feature('fileUpload', 'read'),
  'GET /uploads/jobs/:id': priv.feature('fileUpload', 'read'),
  'POST /uploads/jobs/:id/cancel': priv.feature('fileUpload', 'all'),
  'GET /uploads/jobs/:id/errors.csv': priv.feature('fileUpload', 'read'),

  // Reporting & data exports (/reports & /internal/reporter)
  'POST /reports/render-session': priv.public(),
  'GET /reports/config': priv.authenticated(),
  'POST /reports/stream': priv.anyFeature(['search', 'dashboards'], 'read'),
  'POST /reports': priv.anyFeature(['search', 'dashboards'], 'read'),
  'GET /reports': priv.authenticated(),
  'GET /reports/:id': priv.authenticated(),
  'GET /reports/:id/download': priv.authenticated(),
  'DELETE /reports/:id': priv.authenticated(),
  'POST /internal/reporter/claim': priv.public(),
  'POST /internal/reporter/jobs/:id/heartbeat': priv.public(),
  'PUT /internal/reporter/jobs/:id/chunks/:index': priv.public(),
  'POST /internal/reporter/jobs/:id/complete': priv.public(),
  'POST /internal/reporter/jobs/:id/fail': priv.public(),

  // External API v2 (/api/v2)
  'GET /api/v2': priv.authenticated(),
  'GET /api/v2/alerts': priv.feature('alerts', 'read'),
  'GET /api/v2/alerts/:id': priv.feature('alerts', 'read'),
  'POST /api/v2/alerts': priv.feature('alerts', 'all'),
  'PUT /api/v2/alerts/:id': priv.feature('alerts', 'all'),
  'DELETE /api/v2/alerts/:id': priv.feature('alerts', 'all'),
  'POST /api/v2/charts/series': priv.feature('charts', 'read'),
  'GET /api/v2/connections': priv.feature('sources', 'read'),
  'GET /api/v2/connections/:id': priv.feature('sources', 'read'),
  'POST /api/v2/connections': priv.feature('sources', 'all'),
  'PUT /api/v2/connections/:id': priv.feature('sources', 'all'),
  'DELETE /api/v2/connections/:id': priv.feature('sources', 'all'),
  'GET /api/v2/dashboards': priv.feature('dashboards', 'read'),
  'GET /api/v2/dashboards/:id': priv.feature('dashboards', 'read'),
  'POST /api/v2/dashboards/validate': priv.feature('dashboards', 'read'),
  'POST /api/v2/dashboards': priv.feature('dashboards', 'all'),
  'PUT /api/v2/dashboards/:id': priv.feature('dashboards', 'all'),
  'DELETE /api/v2/dashboards/:id': priv.feature('dashboards', 'all'),
  'GET /api/v2/sources': priv.feature('sources', 'read'),
  'GET /api/v2/sources/:id': priv.feature('sources', 'read'),
  'POST /api/v2/sources': priv.feature('sources', 'all'),
  'PUT /api/v2/sources/:id': priv.feature('sources', 'all'),
  'DELETE /api/v2/sources/:id': priv.feature('sources', 'all'),
  'GET /api/v2/saved-searches': priv.feature('search', 'read'),
  'GET /api/v2/saved-searches/:id': priv.feature('search', 'read'),
  'POST /api/v2/saved-searches': priv.feature('search', 'all'),
  'PUT /api/v2/saved-searches/:id': priv.feature('search', 'all'),
  'DELETE /api/v2/saved-searches/:id': priv.feature('search', 'all'),
  'POST /api/v2/search': priv.feature('search', 'read'),
  'POST /api/v2/reports': priv.anyFeature(['search', 'dashboards'], 'read'),
  'GET /api/v2/reports/:id': priv.authenticated(),
  'GET /api/v2/reports/:id/download': priv.authenticated(),
  'DELETE /api/v2/reports/:id': priv.authenticated(),
  'GET /api/v2/webhooks': priv.feature('webhooks', 'read'),
  'POST /api/v2/webhooks/validate': priv.feature('webhooks', 'read'),
  'POST /api/v2/webhooks': priv.feature('webhooks', 'all'),
  'PUT /api/v2/webhooks/:id': priv.feature('webhooks', 'all'),
  'DELETE /api/v2/webhooks/:id': priv.feature('webhooks', 'all'),
  'GET /api/v2/team': priv.authenticated(),
  'GET /api/v2/team/members': priv.manageTeamOrSecurity(),
  'POST /api/v2/team/invitation': priv.manageSecurity(),
  'GET /api/v2/team/invitations': priv.manageTeamOrSecurity(),
  'DELETE /api/v2/team/invitation/:id': priv.manageSecurity(),
  'DELETE /api/v2/team/member/:id': priv.manageSecurity(),

  // Standalone OpAMP sub-application
  'opamp:POST /v1/opamp': priv.public(),
  'opamp:GET /health': priv.public(),
  'opamp:GET /ready': priv.public(),

  // Data API (/api/v2/data + standalone data: sub-application)
  ...buildDataApiRoutePrivileges(),
};

/**
 * Exhaustive MCP tool privilege registry (enforced inside `createRegisterTool`
 * in addition to `feature('mcp', 'read')` on `POST /mcp`).
 */
export const MCP_TOOL_PRIVILEGES: Readonly<Record<string, RoutePrivilegeSpec>> =
  {
    cbt_list_sources: priv.feature('sources', 'read'),
    cbt_describe_source: priv.feature('sources', 'read'),
    cbt_describe_table: priv.feature('sources', 'read'),
    cbt_list_metrics: priv.feature('sources', 'read'),
    cbt_describe_metric: priv.feature('sources', 'read'),
    cbt_save_source: priv.feature('sources', 'all'),
    cbt_delete_source: priv.feature('sources', 'all'),

    cbt_search: priv.feature('search', 'read'),
    cbt_timeseries: priv.feature('charts', 'read'),
    cbt_table: priv.feature('charts', 'read'),
    cbt_emerging_signals: priv.feature('search', 'read'),
    cbt_event_deltas: priv.feature('search', 'read'),
    cbt_event_patterns: priv.feature('search', 'read'),
    cbt_service_health: priv.feature('traces', 'read'),
    cbt_sql: priv.feature('rawQuery', 'read'),

    cbt_trace_waterfall: priv.feature('traces', 'read'),
    cbt_trace_top_time_consuming_operations: priv.feature('traces', 'read'),

    cbt_search_dashboards: priv.feature('dashboards', 'read'),
    cbt_get_dashboard: priv.feature('dashboards', 'read'),
    cbt_get_dashboard_tile: priv.feature('dashboards', 'read'),
    cbt_query_tile: priv.feature('dashboards', 'read'),
    cbt_query_tiles: priv.feature('dashboards', 'read'),
    cbt_save_dashboard: priv.feature('dashboards', 'all'),
    cbt_patch_dashboard: priv.feature('dashboards', 'all'),
    cbt_delete_dashboard: priv.feature('dashboards', 'all'),

    cbt_get_saved_search: priv.feature('search', 'read'),
    cbt_save_saved_search: priv.feature('search', 'all'),

    cbt_get_alert: priv.feature('alerts', 'read'),
    cbt_save_alert: priv.feature('alerts', 'all'),
    cbt_get_webhook: priv.feature('webhooks', 'read'),
    cbt_save_webhook: priv.feature('webhooks', 'all'),
    cbt_delete_webhook: priv.feature('webhooks', 'all'),
  };
