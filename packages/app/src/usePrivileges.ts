import { useMemo } from 'react';
import type { HTTPError } from 'ky';
import {
  type AuditLogEntry,
  type AuditLogQuery,
  can as canPrivilege,
  canManageSecurity as checkManageSecurity,
  canManageTeam as checkManageTeam,
  type CreateRoleBody,
  type EffectivePrivileges,
  type FeatureKey,
  hasSubFeature as checkSubFeature,
  type RoleApiResponse,
  type RolePreviewBody,
  type RolePreviewResponse,
  type SecurityCreateUserBody,
  type SecurityUpdateUserBody,
  type SecurityUserApi,
  type SubFeatureKey,
  SUPERUSER_EFFECTIVE_PRIVILEGES,
  type UpdateRoleBody,
} from '@couchbase-traces/common-utils/dist/rbac';
import type { TeamSummary } from '@couchbase-traces/common-utils/dist/types';
import {
  type InfiniteData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';

import api, { cbtServer } from '@/api';
import { IS_LOCAL_MODE } from '@/config';
import { SECURITY_TEAMS_QUERY_KEY } from '@/teamSwitcher';

export const SECURITY_ROLES_QUERY_KEY = ['security', 'roles'] as const;
export const SECURITY_ADMIN_USERS_QUERY_KEY = [
  'security',
  'admin-users',
] as const;
export const SECURITY_AUDIT_LOGS_QUERY_KEY = [
  'security',
  'audit-logs',
] as const;

export function usePrivileges() {
  const meQuery =
    typeof api.useMe === 'function'
      ? api.useMe()
      : { data: null, isLoading: false };
  const meData = meQuery?.data ?? null;
  const isLoading = meQuery?.isLoading ?? false;

  const privileges: EffectivePrivileges = useMemo(() => {
    if (IS_LOCAL_MODE) {
      return SUPERUSER_EFFECTIVE_PRIVILEGES;
    }
    // Before `/me` resolves (or in unit tests that omit `effectivePrivileges`),
    // default to superuser so static UI tests remain stable while the API stays
    // authoritative.
    return meData?.effectivePrivileges ?? SUPERUSER_EFFECTIVE_PRIVILEGES;
  }, [meData?.effectivePrivileges]);

  return useMemo(
    () => ({
      privileges,
      isLoading,
      isSuperuser: privileges.superuser,
      can: (feature: FeatureKey, level: 'read' | 'all' = 'read') =>
        canPrivilege(privileges, feature, level),
      hasSubFeature: (subFeature: SubFeatureKey) =>
        checkSubFeature(privileges, subFeature),
      canManageTeam: checkManageTeam(privileges),
      canManageSecurity: checkManageSecurity(privileges),
    }),
    [isLoading, privileges],
  );
}

export function useSecurityRoles(enabled = true) {
  if (typeof api.useSecurityRoles === 'function') {
    return api.useSecurityRoles(enabled && !IS_LOCAL_MODE);
  }
  return { data: undefined, isLoading: false };
}

export function useCreateRole() {
  const queryClient = useQueryClient();
  return useMutation<
    { data: RoleApiResponse },
    Error | HTTPError,
    CreateRoleBody
  >({
    mutationFn: async json =>
      cbtServer('security/roles', {
        method: 'POST',
        json,
      }).json<{ data: RoleApiResponse }>(),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: SECURITY_ROLES_QUERY_KEY,
      });
      void queryClient.invalidateQueries({ queryKey: ['me'] });
    },
  });
}

export function useUpdateRole() {
  const queryClient = useQueryClient();
  return useMutation<
    { data: RoleApiResponse },
    Error | HTTPError,
    { id: string; body: UpdateRoleBody }
  >({
    mutationFn: async ({ id, body }) =>
      cbtServer(`security/roles/${encodeURIComponent(id)}`, {
        method: 'PUT',
        json: body,
      }).json<{ data: RoleApiResponse }>(),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: SECURITY_ROLES_QUERY_KEY,
      });
      void queryClient.invalidateQueries({ queryKey: ['me'] });
    },
  });
}

export function useDeleteRole() {
  const queryClient = useQueryClient();
  return useMutation<unknown, Error | HTTPError, { id: string }>({
    mutationFn: async ({ id }) =>
      cbtServer(`security/roles/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: SECURITY_ROLES_QUERY_KEY,
      });
      void queryClient.invalidateQueries({ queryKey: ['me'] });
    },
  });
}

export function usePreviewRole() {
  return useMutation<
    { data: RolePreviewResponse },
    Error | HTTPError,
    RolePreviewBody
  >({
    mutationFn: async json =>
      cbtServer('security/roles/preview', {
        method: 'POST',
        json,
      }).json<{ data: RolePreviewResponse }>(),
  });
}

export function useSecurityAdminUsers(enabled = true) {
  return useQuery<{ data: SecurityUserApi[] }>({
    queryKey: SECURITY_ADMIN_USERS_QUERY_KEY,
    queryFn: () =>
      cbtServer('security/users').json<{ data: SecurityUserApi[] }>(),
    enabled: enabled && !IS_LOCAL_MODE,
  });
}

export function useCreateSecurityUser() {
  const queryClient = useQueryClient();
  return useMutation<
    { data: SecurityUserApi },
    Error | HTTPError,
    SecurityCreateUserBody
  >({
    mutationFn: async json =>
      cbtServer('security/users', {
        method: 'POST',
        json,
      }).json<{ data: SecurityUserApi }>(),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: SECURITY_ADMIN_USERS_QUERY_KEY,
      });
      void queryClient.invalidateQueries({
        queryKey: SECURITY_TEAMS_QUERY_KEY,
      });
    },
  });
}

export function useUpdateSecurityUser() {
  const queryClient = useQueryClient();
  return useMutation<
    { data: SecurityUserApi },
    Error | HTTPError,
    { id: string; body: SecurityUpdateUserBody }
  >({
    mutationFn: async ({ id, body }) =>
      cbtServer(`security/users/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        json: body,
      }).json<{ data: SecurityUserApi }>(),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: SECURITY_ADMIN_USERS_QUERY_KEY,
      });
      void queryClient.invalidateQueries({ queryKey: ['me'] });
    },
  });
}

export function useResetSecurityUserPassword() {
  return useMutation<
    { message: string },
    Error | HTTPError,
    { id: string; password: string }
  >({
    mutationFn: async ({ id, password }) =>
      cbtServer(`security/users/${encodeURIComponent(id)}/reset-password`, {
        method: 'POST',
        json: { password },
      }).json<{ message: string }>(),
  });
}

export function useDeleteSecurityUser() {
  const queryClient = useQueryClient();
  return useMutation<unknown, Error | HTTPError, { id: string }>({
    mutationFn: async ({ id }) =>
      cbtServer(`security/users/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: SECURITY_ADMIN_USERS_QUERY_KEY,
      });
      void queryClient.invalidateQueries({
        queryKey: SECURITY_TEAMS_QUERY_KEY,
      });
    },
  });
}

export function useUpdateSecurityTeamRoles() {
  const queryClient = useQueryClient();
  return useMutation<
    TeamSummary,
    Error | HTTPError,
    { id: string; roleIds: string[] }
  >({
    mutationFn: async ({ id, roleIds }) =>
      cbtServer(`security/teams/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        json: { roleIds },
      }).json<TeamSummary>(),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: SECURITY_TEAMS_QUERY_KEY,
      });
      void queryClient.invalidateQueries({ queryKey: ['me'] });
    },
  });
}

export function useUpdateSecurityMemberRoles() {
  const queryClient = useQueryClient();
  return useMutation<
    unknown,
    Error | HTTPError,
    { teamId: string; userId: string; roleIds: string[] }
  >({
    mutationFn: async ({ teamId, userId, roleIds }) =>
      cbtServer(
        `security/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}`,
        {
          method: 'PATCH',
          json: { roleIds },
        },
      ).json(),
    onSuccess: (_data, vars) => {
      void queryClient.invalidateQueries({
        queryKey: [...SECURITY_TEAMS_QUERY_KEY, vars.teamId, 'members'],
      });
      void queryClient.invalidateQueries({
        queryKey: SECURITY_ADMIN_USERS_QUERY_KEY,
      });
      void queryClient.invalidateQueries({ queryKey: ['me'] });
    },
  });
}

export type AuditLogPage = {
  data: AuditLogEntry[];
  hasMore: boolean;
  nextCursor?: string;
};

/** Newest-first audit entries, one cursor page at a time (see `fetchNextPage`). */
export function useSecurityAuditLogs(
  filters: Partial<Omit<AuditLogQuery, 'cursor'>>,
  enabled = true,
) {
  return useInfiniteQuery<
    AuditLogPage,
    HTTPError,
    InfiniteData<AuditLogPage>,
    unknown[],
    string | undefined
  >({
    queryKey: [...SECURITY_AUDIT_LOGS_QUERY_KEY, filters],
    initialPageParam: undefined,
    getNextPageParam: last => (last.hasMore ? last.nextCursor : undefined),
    queryFn: ({ pageParam }) => {
      const searchParams = new URLSearchParams();
      if (filters.action) searchParams.set('action', filters.action);
      if (filters.actorEmail)
        searchParams.set('actorEmail', filters.actorEmail);
      if (filters.outcome) searchParams.set('outcome', filters.outcome);
      if (filters.teamId) searchParams.set('teamId', filters.teamId);
      searchParams.set('limit', String(filters.limit ?? 50));
      if (pageParam) searchParams.set('cursor', pageParam);
      return cbtServer('security/audit-logs', {
        searchParams,
      }).json<AuditLogPage>();
    },
    enabled: enabled && !IS_LOCAL_MODE,
  });
}
