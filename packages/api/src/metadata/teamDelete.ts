import { AdminTeamProtectedError } from '@/metadata/errors';
import { type Id, isValidId } from '@/metadata/ids';
import { iso } from '@/metadata/schemas/common';
import { FavoriteDocSchema } from '@/metadata/schemas/favorite';
import type { MetadataStore } from '@/metadata/types';
import { releaseUnique } from '@/metadata/unique';

export type TeamDeleteStatus = {
  teamId: Id;
  state: 'running' | 'completed' | 'failed';
  startedAt: string;
  completedAt?: string;
  deletedCounts: Record<string, number>;
  error?: string;
};

export const teamDeleteStatusKey = (teamId: Id) => `team_delete::${teamId}`;

export async function getTeamDeleteStatus(
  store: MetadataStore,
  teamId: Id,
): Promise<TeamDeleteStatus | null> {
  if (!isValidId(teamId)) return null;
  const doc = await store.kv.get<TeamDeleteStatus>(
    'system',
    teamDeleteStatusKey(teamId),
  );
  return doc?.value ?? null;
}

async function deleteCollectionWhere(
  store: MetadataStore,
  collection:
    | 'connections'
    | 'sources'
    | 'saved_searches'
    | 'pinned_filters'
    | 'preset_dashboard_filters'
    | 'data_tasks'
    | 'upload_jobs',
  teamId: Id,
): Promise<number> {
  let total = 0;
  for (;;) {
    const rows = await store.find.find<unknown>(collection, {
      where: { team: teamId },
      limit: 500,
    });
    if (rows.length === 0) break;
    for (const row of rows) {
      if (await store.kv.remove(collection, row.key)) total++;
    }
  }
  return total;
}

/**
 * Synchronously executes the full cascade delete of a team already marked
 * `deletingAt`. Safe to retry on partial failure (every step is idempotent).
 */
export async function runTeamCascadeDelete(
  store: MetadataStore,
  teamId: Id,
  now: () => Date = () => new Date(),
): Promise<TeamDeleteStatus> {
  const existing = await store.teams.getById(teamId, { includeDeleting: true });
  if (existing?.isAdminTeam) {
    throw new AdminTeamProtectedError();
  }

  const prior = await getTeamDeleteStatus(store, teamId);
  const startedAt = prior?.startedAt ?? iso(now());
  const deletedCounts: Record<string, number> = {
    ...(prior?.deletedCounts ?? {}),
  };

  const writeStatus = async (patch: Partial<TeamDeleteStatus>) => {
    const next: TeamDeleteStatus = {
      teamId,
      state: 'running',
      startedAt,
      deletedCounts,
      ...patch,
    };
    await store.kv.upsert('system', teamDeleteStatusKey(teamId), next);
    return next;
  };

  await writeStatus({ state: 'running' });

  try {
    // 1. Remove memberships first and re-home users whose defaultTeam was teamId.
    const teamMemberships = await store.memberships.listByTeam(teamId);
    let removedMemberships = 0;
    for (const m of teamMemberships) {
      if (await store.memberships.remove(teamId, m.userId)) {
        removedMemberships++;
      }
      const user = await store.users.getById(m.userId);
      if (user && !user.isVirtual && user.defaultTeam === teamId) {
        const remaining = await store.memberships.listByUser(m.userId);
        if (remaining.length > 0) {
          await store.users.setDefaultTeam(m.userId, remaining[0].teamId);
        }
      }
    }
    deletedCounts.memberships =
      (deletedCounts.memberships ?? 0) + removedMemberships;

    // 2. Alerts and their alert_history rows.
    let removedAlerts = 0;
    let removedHistory = 0;
    for (;;) {
      const alerts = await store.find.find<unknown>('alerts', {
        where: { team: teamId },
        limit: 500,
      });
      if (alerts.length === 0) break;
      for (const a of alerts) {
        for (;;) {
          const hist = await store.find.find<unknown>('alert_history', {
            where: { alert: a.key },
            limit: 500,
          });
          if (hist.length === 0) break;
          for (const h of hist) {
            if (await store.kv.remove('alert_history', h.key)) removedHistory++;
          }
        }
        if (await store.kv.remove('alerts', a.key)) removedAlerts++;
      }
    }
    deletedCounts.alerts = (deletedCounts.alerts ?? 0) + removedAlerts;
    deletedCounts.alert_history =
      (deletedCounts.alert_history ?? 0) + removedHistory;

    // 3. Dashboards (via delete so provisioned unique claims are freed).
    let removedDashboards = 0;
    for (;;) {
      const dashboards = await store.find.find<unknown>('dashboards', {
        where: { team: teamId },
        limit: 500,
      });
      if (dashboards.length === 0) break;
      for (const d of dashboards) {
        if ((await store.dashboards.delete(teamId, d.key)) != null) {
          removedDashboards++;
        } else if (await store.kv.remove('dashboards', d.key)) {
          removedDashboards++;
        }
      }
    }
    deletedCounts.dashboards =
      (deletedCounts.dashboards ?? 0) + removedDashboards;

    // 4. Webhooks (via delete so webhook unique claims are freed).
    let removedWebhooks = 0;
    for (;;) {
      const webhooks = await store.find.find<unknown>('webhooks', {
        where: { team: teamId },
        limit: 500,
      });
      if (webhooks.length === 0) break;
      for (const w of webhooks) {
        if ((await store.webhooks.delete(teamId, w.key)) != null) {
          removedWebhooks++;
        } else if (await store.kv.remove('webhooks', w.key)) {
          removedWebhooks++;
        }
      }
    }
    deletedCounts.webhooks = (deletedCounts.webhooks ?? 0) + removedWebhooks;

    // 5. Favorites (releasing favorite unique claims).
    let removedFavorites = 0;
    for (;;) {
      const favs = await store.find.find<unknown>('favorites', {
        where: { team: teamId },
        limit: 500,
      });
      if (favs.length === 0) break;
      for (const f of favs) {
        const parsed = FavoriteDocSchema.safeParse(f.value);
        await store.kv.remove('favorites', f.key);
        if (parsed.success) {
          await releaseUnique(
            store.kv,
            'favorite',
            [
              parsed.data.team,
              parsed.data.user,
              parsed.data.resourceType,
              parsed.data.resourceId,
            ],
            f.key,
          );
        }
        removedFavorites++;
      }
    }
    deletedCounts.favorites = (deletedCounts.favorites ?? 0) + removedFavorites;

    // 6. Invites (via consume so invite_token and invite_member claims are freed).
    const invites = await store.teamInvites.listByTeam(teamId);
    for (const inv of invites) {
      await store.teamInvites.consume(inv._id);
    }
    deletedCounts.team_invites =
      (deletedCounts.team_invites ?? 0) + invites.length;

    // 7. Virtual users / org API keys belonging to teamId.
    let removedVirtualUsers = 0;
    for (;;) {
      const vUsers = await store.find.find<unknown>('users', {
        where: { team: teamId, isVirtual: true },
        limit: 500,
      });
      if (vUsers.length === 0) break;
      for (const u of vUsers) {
        if (await store.users.remove(u.key)) removedVirtualUsers++;
      }
    }
    deletedCounts.virtual_users =
      (deletedCounts.virtual_users ?? 0) + removedVirtualUsers;

    // 8. Sources (via delete so source_alias unique claims are freed) + remaining collections.
    let removedSources = 0;
    for (;;) {
      const sources = await store.find.find<unknown>('sources', {
        where: { team: teamId },
        limit: 500,
      });
      if (sources.length === 0) break;
      for (const s of sources) {
        if ((await store.sources.delete(teamId, s.key)) != null) {
          removedSources++;
        } else if (await store.kv.remove('sources', s.key)) {
          removedSources++;
        }
      }
    }
    deletedCounts.sources = (deletedCounts.sources ?? 0) + removedSources;
    deletedCounts.saved_searches =
      (deletedCounts.saved_searches ?? 0) +
      (await deleteCollectionWhere(store, 'saved_searches', teamId));
    deletedCounts.connections =
      (deletedCounts.connections ?? 0) +
      (await deleteCollectionWhere(store, 'connections', teamId));
    deletedCounts.pinned_filters =
      (deletedCounts.pinned_filters ?? 0) +
      (await deleteCollectionWhere(store, 'pinned_filters', teamId));
    deletedCounts.preset_dashboard_filters =
      (deletedCounts.preset_dashboard_filters ?? 0) +
      (await deleteCollectionWhere(store, 'preset_dashboard_filters', teamId));
    deletedCounts.data_tasks =
      (deletedCounts.data_tasks ?? 0) +
      (await deleteCollectionWhere(store, 'data_tasks', teamId));
    deletedCounts.upload_jobs =
      (deletedCounts.upload_jobs ?? 0) +
      (await deleteCollectionWhere(store, 'upload_jobs', teamId));

    let removedReportJobs = 0;
    for (;;) {
      const reportJobs = await store.reportJobs.listByTeam(teamId, {
        limit: 200,
      });
      if (reportJobs.length === 0) break;
      for (const rj of reportJobs) {
        if (await store.reportJobs.deleteJobAndChunks(teamId, rj.id)) {
          removedReportJobs++;
        }
      }
    }
    deletedCounts.report_jobs =
      (deletedCounts.report_jobs ?? 0) + removedReportJobs;

    // 9. Remove the team document itself.
    await store.teams.remove(teamId);

    return await writeStatus({
      state: 'completed',
      completedAt: iso(now()),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return await writeStatus({
      state: 'failed',
      error: message,
    });
  }
}

/**
 * Soft-marks `teamId` as deleting (synchronously excluding it from every read
 * and active-team check) and kicks off background cascade cleanup.
 */
export async function initiateTeamCascadeDelete(
  store: MetadataStore,
  teamId: Id,
  o: {
    now?: () => Date;
    onBackgroundError?: (err: unknown) => void;
  } = {},
): Promise<{ started: boolean; background: Promise<TeamDeleteStatus> }> {
  const now = o.now ?? (() => new Date());
  const marked = await store.teams.markDeleting(teamId);
  if (!marked) {
    const existing = await store.teams.getById(teamId, {
      includeDeleting: true,
    });
    if (!existing) {
      return {
        started: false,
        background: Promise.resolve({
          teamId,
          state: 'completed',
          startedAt: iso(now()),
          completedAt: iso(now()),
          deletedCounts: {},
        }),
      };
    }
  }
  const background = runTeamCascadeDelete(store, teamId, now);
  background.catch(err => {
    o.onBackgroundError?.(err);
  });
  return { started: true, background };
}
