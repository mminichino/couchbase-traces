import type { RoutePrivilegeSpec } from './routeRegistry';

const DATA_API_SUBROUTES: readonly [string, string][] = [
  ['GET', '/'],
  ['GET', '/_cluster/health'],
  ['GET', '/_cluster/health/:target'],
  ['POST', '/_bulk'],
  ['PUT', '/_bulk'],
  ['POST', '/:target/_bulk'],
  ['PUT', '/:target/_bulk'],
  ['GET', '/_tasks/:taskId'],
  ['POST', '/_tasks/:taskId/_cancel'],
  ['GET', '/_mget'],
  ['POST', '/_mget'],
  ['GET', '/:target/_mget'],
  ['POST', '/:target/_mget'],
  ['GET', '/_count'],
  ['POST', '/_count'],
  ['GET', '/:target/_count'],
  ['POST', '/:target/_count'],
  ['POST', '/:target/_delete_by_query'],
  ['POST', '/:target/_update_by_query'],
  ['POST', '/:target/_doc'],
  ['PUT', '/:target/_create/:id'],
  ['POST', '/:target/_create/:id'],
  ['PUT', '/:target/_doc/:id'],
  ['POST', '/:target/_doc/:id'],
  ['GET', '/:target/_doc/:id'],
  ['GET', '/:target/_source/:id'],
  ['POST', '/:target/_update/:id'],
  ['DELETE', '/:target/_doc/:id'],
  ['HEAD', '/:target'],
];

const AUTHENTICATED_SPEC: RoutePrivilegeSpec = { kind: 'authenticated' };

/**
 * Generates HTTP route privilege entries for both Data API surfaces:
 * - Mounted mirror `/api/v2/data` on `api-app`
 * - Dedicated listener `data:` (`CBT_DATA_API_PORT`)
 *
 * Fine-grained per-source data privileges (`read`, `createDoc`, `write`,
 * `delete`, RLS, FLS, task ownership) are enforced inside `src/dataApi/`.
 */
export function buildDataApiRoutePrivileges(): Record<
  string,
  RoutePrivilegeSpec
> {
  const out: Record<string, RoutePrivilegeSpec> = {};
  for (const [method, subPath] of DATA_API_SUBROUTES) {
    const mirrorPath =
      subPath === '/' ? '/api/v2/data' : `/api/v2/data${subPath}`;
    out[`${method} ${mirrorPath}`] = AUTHENTICATED_SPEC;
    out[`data:${method} ${subPath}`] = AUTHENTICATED_SPEC;
  }
  return out;
}
