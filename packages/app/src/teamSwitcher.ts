import { useRouter } from 'next/router';
import type { HTTPError } from 'ky';
import type { TeamSummary } from '@couchbase-traces/common-utils/dist/types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { cbtServer } from '@/api';

export type SecurityTeamsResponse = {
  data: TeamSummary[];
};

export type SecurityUsersResponse = {
  data: Array<{
    _id: string;
    email: string;
    name?: string;
  }>;
};

export type SecurityTeamMembersResponse = {
  members: Array<{
    _id: string;
    email: string;
    name?: string;
    hasPasswordAuth?: boolean;
    isCurrentUser: boolean;
    roleIds?: string[];
    origin?: string;
    providerName?: string;
  }>;
  invitations: Array<{
    _id: string;
    createdAt: string;
    email: string;
    name?: string;
    url: string;
  }>;
};

export type TeamInvitePreview = {
  email: string;
  teamId: string;
  teamName: string;
  existingUser: boolean;
  isLoggedInAsInvitee: boolean;
};

export type AddSecurityTeamMemberResponse =
  | {
      added: true;
      user: { _id: string; email: string; name?: string };
    }
  | {
      added: false;
      invited: true;
      email: string;
      invitationId: string;
      url: string;
    };

export const SECURITY_TEAMS_QUERY_KEY = ['security', 'teams'] as const;
export const SECURITY_USERS_QUERY_KEY = ['security', 'teams', 'users'] as const;

export function useSwitchTeam() {
  const queryClient = useQueryClient();
  const router = useRouter();

  return useMutation<
    { activeTeamId: string; team: TeamSummary },
    Error | HTTPError,
    { teamId: string }
  >({
    mutationFn: async ({ teamId }) =>
      cbtServer('me/active-team', {
        method: 'POST',
        json: { teamId },
      }).json<{ activeTeamId: string; team: TeamSummary }>(),
    onSuccess: async () => {
      // Navigate away from team-specific detail routes or source-pinned URLs
      // before resetting queries so the outgoing team's IDs do not 404.
      if (router.pathname === '/dashboards/[dashboardId]') {
        await router.push('/dashboards/list');
      } else if (router.pathname === '/search/[savedSearchId]') {
        await router.push('/search');
      } else if ('source' in router.query) {
        const nextQuery = { ...router.query };
        delete nextQuery.source;
        await router.replace(
          { pathname: router.pathname, query: nextQuery },
          undefined,
          { shallow: true },
        );
      }

      queryClient.removeQueries({
        predicate: q => q.queryKey[0] !== 'me',
      });
      await queryClient.invalidateQueries();
    },
  });
}

export function useTeamInvitePreview(token: string | undefined) {
  return useQuery<TeamInvitePreview, Error | HTTPError>({
    queryKey: ['team-invite-preview', token],
    queryFn: () =>
      cbtServer(
        `team/invite/${encodeURIComponent(token ?? '')}`,
      ).json<TeamInvitePreview>(),
    enabled: Boolean(token && token.length > 0),
    retry: false,
  });
}

export function useSecurityTeams(enabled = true) {
  return useQuery<SecurityTeamsResponse>({
    queryKey: SECURITY_TEAMS_QUERY_KEY,
    queryFn: () => cbtServer('security/teams').json<SecurityTeamsResponse>(),
    enabled,
  });
}

export function useSecurityUsers(enabled = true) {
  return useQuery<SecurityUsersResponse>({
    queryKey: SECURITY_USERS_QUERY_KEY,
    queryFn: () =>
      cbtServer('security/teams/users').json<SecurityUsersResponse>(),
    enabled,
  });
}

export function useCreateSecurityTeam() {
  const queryClient = useQueryClient();
  return useMutation<
    TeamSummary,
    Error | HTTPError,
    { name: string; seedDefaults?: boolean; memberUserIds?: string[] }
  >({
    mutationFn: async json =>
      cbtServer('security/teams', {
        method: 'POST',
        json,
      }).json<TeamSummary>(),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: SECURITY_TEAMS_QUERY_KEY,
      });
      void queryClient.invalidateQueries({ queryKey: ['me'] });
    },
  });
}

export function useRenameSecurityTeam() {
  const queryClient = useQueryClient();
  return useMutation<
    TeamSummary,
    Error | HTTPError,
    { id: string; name: string }
  >({
    mutationFn: async ({ id, name }) =>
      cbtServer(`security/teams/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        json: { name },
      }).json<TeamSummary>(),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: SECURITY_TEAMS_QUERY_KEY,
      });
      void queryClient.invalidateQueries({ queryKey: ['me'] });
      void queryClient.invalidateQueries({ queryKey: ['team'] });
    },
  });
}

export function useDeleteSecurityTeam() {
  const queryClient = useQueryClient();
  return useMutation<
    { teamId: string; state: string },
    Error | HTTPError,
    { id: string }
  >({
    mutationFn: async ({ id }) =>
      cbtServer(`security/teams/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }).json<{ teamId: string; state: string }>(),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: SECURITY_TEAMS_QUERY_KEY,
      });
      void queryClient.invalidateQueries({ queryKey: ['me'] });
    },
  });
}

export function useSecurityTeamMembers(teamId: string | null) {
  return useQuery<SecurityTeamMembersResponse>({
    queryKey: [...SECURITY_TEAMS_QUERY_KEY, teamId, 'members'],
    queryFn: () =>
      cbtServer(
        `security/teams/${encodeURIComponent(teamId ?? '')}/members`,
      ).json<SecurityTeamMembersResponse>(),
    enabled: Boolean(teamId),
  });
}

function invalidateTeamMembershipQueries(
  queryClient: ReturnType<typeof useQueryClient>,
  teamId: string,
) {
  void queryClient.invalidateQueries({
    queryKey: [...SECURITY_TEAMS_QUERY_KEY, teamId, 'members'],
  });
  void queryClient.invalidateQueries({ queryKey: SECURITY_TEAMS_QUERY_KEY });
  void queryClient.invalidateQueries({ queryKey: ['me'] });
}

export function useAddSecurityTeamMember() {
  const queryClient = useQueryClient();
  return useMutation<
    AddSecurityTeamMemberResponse,
    Error | HTTPError,
    {
      teamId: string;
      userId?: string;
      email?: string;
      name?: string;
      addExistingDirectly?: boolean;
    }
  >({
    mutationFn: async ({ teamId, ...body }) =>
      cbtServer(`security/teams/${encodeURIComponent(teamId)}/members`, {
        method: 'POST',
        json: body,
      }).json<AddSecurityTeamMemberResponse>(),
    onSuccess: (_data, vars) =>
      invalidateTeamMembershipQueries(queryClient, vars.teamId),
  });
}

export function useRemoveSecurityTeamMember() {
  const queryClient = useQueryClient();
  return useMutation<
    { message: string },
    Error | HTTPError,
    { teamId: string; userId: string }
  >({
    mutationFn: async ({ teamId, userId }) =>
      cbtServer(
        `security/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}`,
        { method: 'DELETE' },
      ).json<{ message: string }>(),
    onSuccess: (_data, vars) =>
      invalidateTeamMembershipQueries(queryClient, vars.teamId),
  });
}

export function useDeleteSecurityTeamInvite() {
  const queryClient = useQueryClient();
  return useMutation<
    { message: string },
    Error | HTTPError,
    { teamId: string; inviteId: string }
  >({
    mutationFn: async ({ teamId, inviteId }) =>
      cbtServer(
        `security/teams/${encodeURIComponent(teamId)}/invitations/${encodeURIComponent(inviteId)}`,
        { method: 'DELETE' },
      ).json<{ message: string }>(),
    onSuccess: (_data, vars) => {
      void queryClient.invalidateQueries({
        queryKey: [...SECURITY_TEAMS_QUERY_KEY, vars.teamId, 'members'],
      });
    },
  });
}
