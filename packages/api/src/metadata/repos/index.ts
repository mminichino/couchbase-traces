import { AlertHistoryRepository } from '@/metadata/repos/alertHistories';
import { AlertRepository } from '@/metadata/repos/alerts';
import { AuditLogRepository } from '@/metadata/repos/auditLogs';
import { AuthProviderRepository } from '@/metadata/repos/authProviders';
import { ConnectionRepository } from '@/metadata/repos/connections';
import { DashboardRepository } from '@/metadata/repos/dashboards';
import { DataTaskRepository } from '@/metadata/repos/dataTasks';
import type { RepoDeps } from '@/metadata/repos/docs';
import { FavoriteRepository } from '@/metadata/repos/favorites';
import { IdentityRepository } from '@/metadata/repos/identities';
import { MembershipRepository } from '@/metadata/repos/memberships';
import { PinnedFilterRepository } from '@/metadata/repos/pinnedFilters';
import { PresetDashboardFilterRepository } from '@/metadata/repos/presetDashboardFilters';
import { ReportJobRepository } from '@/metadata/repos/reportJobs';
import { RoleRepository } from '@/metadata/repos/roles';
import { SavedSearchRepository } from '@/metadata/repos/savedSearches';
import { SourceRepository } from '@/metadata/repos/sources';
import { TagRepository } from '@/metadata/repos/tags';
import { TeamInviteRepository } from '@/metadata/repos/teamInvites';
import { TeamRepository } from '@/metadata/repos/teams';
import { UploadJobRepository } from '@/metadata/repos/uploadJobs';
import { UserRepository } from '@/metadata/repos/users';
import { WebhookRepository } from '@/metadata/repos/webhooks';
import type {
  MetaCollection,
  MetaKv,
  MetaTransactions,
} from '@/metadata/types';
import { invalidatePrivilegeCache } from '@/rbac/privilegeCache';

const RBAC_COLLECTIONS = new Set<MetaCollection>([
  'teams',
  'memberships',
  'roles',
]);

function wrapRbacInvalidatingKv(getKv: () => MetaKv): MetaKv {
  const maybeInvalidate = async (c: MetaCollection) => {
    if (RBAC_COLLECTIONS.has(c)) {
      await invalidatePrivilegeCache(getKv());
    }
  };
  return {
    get: (c, key) => getKv().get(c, key),
    getMany: (c, keys) => getKv().getMany(c, keys),
    insert: async (c, key, value, o) => {
      const cas = await getKv().insert(c, key, value, o);
      await maybeInvalidate(c);
      return cas;
    },
    replace: async (c, key, value, o) => {
      const cas = await getKv().replace(c, key, value, o);
      await maybeInvalidate(c);
      return cas;
    },
    upsert: async (c, key, value, o) => {
      const cas = await getKv().upsert(c, key, value, o);
      await maybeInvalidate(c);
      return cas;
    },
    remove: async (c, key, o) => {
      const ok = await getKv().remove(c, key, o);
      if (ok) await maybeInvalidate(c);
      return ok;
    },
    touch: (c, key, expiry) => getKv().touch(c, key, expiry),
    upsertBinary: (c, key, value, o) => getKv().upsertBinary(c, key, value, o),
    getBinary: (c, key) => getKv().getBinary(c, key),
    increment: (c, key, o) => getKv().increment(c, key, o),
  };
}

/**
 * The entity repositories switched so far (C1: identity, C2: connections and
 * sources, C3: saved searches, dashboards, favorites, pinned and preset
 * filters, webhooks, tags, C4: alerts and their history, A2: roles and audit logs).
 */
export type Repositories = {
  teams: TeamRepository;
  users: UserRepository;
  memberships: MembershipRepository;
  roles: RoleRepository;
  auditLogs: AuditLogRepository;
  teamInvites: TeamInviteRepository;
  connections: ConnectionRepository;
  sources: SourceRepository;
  savedSearches: SavedSearchRepository;
  dashboards: DashboardRepository;
  favorites: FavoriteRepository;
  pinnedFilters: PinnedFilterRepository;
  presetDashboardFilters: PresetDashboardFilterRepository;
  webhooks: WebhookRepository;
  tags: TagRepository;
  alerts: AlertRepository;
  alertHistory: AlertHistoryRepository;
  dataTasks: DataTaskRepository;
  uploadJobs: UploadJobRepository;
  reportJobs: ReportJobRepository;
  authProviders: AuthProviderRepository;
  identities: IdentityRepository;
};

export function createRepositories(deps: RepoDeps): Repositories {
  const wrappedKv = wrapRbacInvalidatingKv(() => deps.kv);
  // Transactions only serve team deletion and member removal, and write
  // through the SDK rather than the wrapped kv, so they invalidate here.
  const wrappedTx: MetaTransactions = {
    run: async fn => {
      const out = await deps.tx.run(fn);
      await invalidatePrivilegeCache(deps.kv);
      return out;
    },
  };
  const rbacDeps: RepoDeps = {
    get kv() {
      return wrappedKv;
    },
    get find() {
      return deps.find;
    },
    get tx() {
      return wrappedTx;
    },
    get queries() {
      return deps.queries;
    },
    get now() {
      return deps.now;
    },
  };
  return {
    teams: new TeamRepository(rbacDeps),
    users: new UserRepository(rbacDeps),
    memberships: new MembershipRepository(rbacDeps),
    roles: new RoleRepository(rbacDeps),
    auditLogs: new AuditLogRepository(deps),
    teamInvites: new TeamInviteRepository(deps),
    connections: new ConnectionRepository(deps),
    sources: new SourceRepository(deps),
    savedSearches: new SavedSearchRepository(deps),
    dashboards: new DashboardRepository(deps),
    favorites: new FavoriteRepository(deps),
    pinnedFilters: new PinnedFilterRepository(deps),
    presetDashboardFilters: new PresetDashboardFilterRepository(deps),
    webhooks: new WebhookRepository(deps),
    tags: new TagRepository(deps),
    alerts: new AlertRepository(deps),
    alertHistory: new AlertHistoryRepository(deps),
    dataTasks: new DataTaskRepository(deps),
    uploadJobs: new UploadJobRepository(deps),
    reportJobs: new ReportJobRepository(deps),
    authProviders: new AuthProviderRepository(deps),
    identities: new IdentityRepository(deps),
  };
}
