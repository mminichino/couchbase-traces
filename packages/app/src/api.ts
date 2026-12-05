import { use, useCallback } from 'react';
import Router from 'next/router';
import type { HTTPError, Options, ResponsePromise } from 'ky';
import ky from 'ky-universal';
import { isMetadataId } from '@couchbase-traces/common-utils/dist/core/ids';
import type {
  Alert,
  AlertApiResponse,
  AlertEvaluationsApiResponse,
  AlertHistoryRangeApiResponse,
  AlertsApiResponse,
  CreateOrgApiKeyApiResponse,
  CreateOrgApiKeyRequest,
  InstallationApiResponse,
  MeApiResponse,
  OnboardingDataApiResponse,
  OnboardingTaskId,
  OrgApiKeyApiResponse,
  OrgApiKeysApiResponse,
  PresetDashboard,
  PresetDashboardFilter,
  RotateAccessKeyApiResponse,
  RotateApiKeyApiResponse,
  TagResourceType,
  TeamApiResponse,
  TeamInvitationsApiResponse,
  TeamMembersApiResponse,
  TeamQuerySettingsUpdate,
  TeamTagsApiResponse,
  UpdateQuerySettingsApiResponse,
  WebhookCreateApiResponse,
  WebhooksApiResponse,
  WebhookTestApiResponse,
  WebhookUpdateApiResponse,
} from '@couchbase-traces/common-utils/dist/types';
import {
  AlertSource,
  AlertState,
} from '@couchbase-traces/common-utils/dist/types';
import {
  keepPreviousData,
  QueryClient,
  QueryClientContext,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';

const detachedQueryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

type ServicesResponse = {
  data: Record<
    string,
    Array<{
      'deployment.environment'?: string;
      'k8s.namespace.name'?: string;
      'k8s.pod.name'?: string;
      'k8s.pod.uid'?: string;
    }>
  >;
};

function loginHook(request: Request, options: any, response: Response) {
  // marketing pages
  const WHITELIST_PATHS = [
    '/',
    '/forgot',
    '/join-team',
    '/login',
    '/register',
    '/reset-password',
  ];
  if (!WHITELIST_PATHS.includes(Router.pathname) && response.status === 401) {
    try {
      window.sessionStorage.setItem('cbt-login-redirect-url', Router.asPath);
    } catch (e: any) {
      console.error(e);
    }
    Router.push('/login');
  }
}

const server = ky.create({
  prefixUrl: '/api',
  credentials: 'include',
  hooks: {
    afterResponse: [loginHook],
  },
  timeout: false,
});

const ORG_API_KEYS_QUERY_KEY = ['team', 'api-keys'];

export const cbtServer = (
  url: string,
  options?: Options | undefined,
): ResponsePromise => {
  return server(url, {
    ...options,
  });
};

// Standalone export so other mutation hooks in this file can compose it.
export function useCompleteOnboardingTask() {
  const queryClient = useQueryClient();
  return useMutation<
    OnboardingDataApiResponse,
    Error | HTTPError,
    OnboardingTaskId
  >({
    mutationFn: async (taskId: OnboardingTaskId) =>
      cbtServer('me/onboarding/task', {
        method: 'POST',
        json: { taskId },
      }).json<OnboardingDataApiResponse>(),
    onSuccess: data => {
      // Union completedTasks (not replace) so an out-of-order response can't
      // drop a newer task; keep isDismissed from the cache since a concurrent
      // dismiss's state isn't reflected in this response.
      queryClient.setQueryData<MeApiResponse | null>(['me'], prev => {
        if (prev?.onboardingData == null) {
          return prev == null
            ? prev
            : { ...prev, onboardingData: data.onboardingData };
        }
        const merged = new Set([
          ...prev.onboardingData.completedTasks,
          ...data.onboardingData.completedTasks,
        ]);
        return {
          ...prev,
          onboardingData: {
            ...prev.onboardingData,
            completedTasks: [...merged],
          },
        };
      });
    },
  });
}

// Patches the `me` cache in place (no request, no invalidation) after the
// backend has already recorded a task server-side. Invalidating `['me']` would
// refetch for every useMe consumer (metadata, evalstore settings, AppNav) for
// a change only the sidebar cares about.
export function useMarkOnboardingTaskComplete() {
  const queryClient = useQueryClient();
  return useCallback(
    (taskId: OnboardingTaskId) => {
      queryClient.setQueryData<MeApiResponse | null>(['me'], prev => {
        // `?.`: this runs in dashboard/alert mutation onSuccess, and a throw
        // would flip a succeeded save to "Unable to save".
        if (prev?.onboardingData == null) {
          return prev;
        }
        if (prev.onboardingData.completedTasks.includes(taskId)) {
          return prev;
        }
        return {
          ...prev,
          onboardingData: {
            ...prev.onboardingData,
            completedTasks: [...prev.onboardingData.completedTasks, taskId],
          },
        };
      });
    },
    [queryClient],
  );
}

const ALERTS_PAGE_SIZE = 100;

type AlertsQueryParams = {
  /** Case-insensitive substring of the alert's display name. */
  search?: string | null;
  tag?: string | null;
  source?: AlertSource | null;
  state?: AlertState | null;
  /** A user id; narrows the list to alerts that user created. */
  createdBy?: string | null;
};

/**
 * Drops blank filters so the query key is a function of what is actually sent:
 * the several spellings of "no filter" (`undefined`, `null`, `''`) can't each
 * open their own cache entry.
 */
function normalizeAlertsQueryParams(params: AlertsQueryParams) {
  const search = params.search?.trim();
  return {
    ...(search ? { search } : {}),
    ...(params.tag ? { tag: params.tag } : {}),
    ...(params.source ? { source: params.source } : {}),
    ...(params.state ? { state: params.state } : {}),
    ...(params.createdBy ? { createdBy: params.createdBy } : {}),
  };
}

const TAGS_QUERY_KEY_PREFIX = ['team/tags'] as const;

/** Invalidates every cached tag list */
export function useInvalidateTags() {
  const queryClient = useQueryClient();
  return useCallback(
    () => queryClient.invalidateQueries({ queryKey: TAGS_QUERY_KEY_PREFIX }),
    [queryClient],
  );
}

const api = {
  useCreateAlert() {
    const markOnboardingTaskComplete = useMarkOnboardingTaskComplete();
    const invalidateTags = useInvalidateTags();
    return useMutation<{ data: Alert }, Error, Alert>({
      mutationFn: async alert =>
        server('alerts', {
          method: 'POST',
          json: alert,
        }).json(),
      // Backend records the task; just sync the cache.
      onSuccess: () => {
        invalidateTags();
        markOnboardingTaskComplete('alert');
      },
    });
  },
  useUpdateAlert() {
    const markOnboardingTaskComplete = useMarkOnboardingTaskComplete();
    const invalidateTags = useInvalidateTags();
    return useMutation<{ data: Alert }, Error, { id: string } & Alert>({
      mutationFn: async alert =>
        server(`alerts/${alert.id}`, {
          method: 'PUT',
          json: alert,
        }).json(),
      onSuccess: () => {
        invalidateTags();
        markOnboardingTaskComplete('alert');
      },
    });
  },
  useDeleteAlert() {
    const invalidateTags = useInvalidateTags();
    return useMutation<void, Error, string>({
      mutationFn: async (alertId: string) => {
        await server(`alerts/${alertId}`, {
          method: 'DELETE',
        });
      },
      onSuccess: () => {
        invalidateTags();
      },
    });
  },
  useSilenceAlert() {
    return useMutation<void, Error, { alertId: string; mutedUntil: string }>({
      mutationFn: async ({ alertId, mutedUntil }) => {
        await server(`alerts/${alertId}/silenced`, {
          method: 'POST',
          json: { mutedUntil },
        });
      },
    });
  },
  useUnsilenceAlert() {
    return useMutation<void, Error, string>({
      mutationFn: async (alertId: string) => {
        await server(`alerts/${alertId}/silenced`, {
          method: 'DELETE',
        });
      },
    });
  },
  usePresetDashboardFilters(
    presetDashboard: PresetDashboard,
    sourceId: string,
    enabled: boolean = true,
  ) {
    return useQuery({
      queryKey: [`dashboards`, `preset`, presetDashboard, `filters`, sourceId],
      queryFn: () =>
        cbtServer(`dashboards/preset/${presetDashboard}/filters/`, {
          method: 'GET',
          searchParams: { sourceId },
        }).json<PresetDashboardFilter[]>(),
      enabled: !!sourceId && enabled,
    });
  },
  useCreatePresetDashboardFilter() {
    return useMutation<PresetDashboardFilter, Error, PresetDashboardFilter>({
      mutationFn: async (filter: PresetDashboardFilter) =>
        cbtServer(`dashboards/preset/${filter.presetDashboard}/filter`, {
          method: 'POST',
          json: { filter },
        }).json<PresetDashboardFilter>(),
    });
  },
  useUpdatePresetDashboardFilter() {
    return useMutation<PresetDashboardFilter, Error, PresetDashboardFilter>({
      mutationFn: async (filter: PresetDashboardFilter) =>
        cbtServer(`dashboards/preset/${filter.presetDashboard}/filter`, {
          method: 'PUT',
          json: { filter },
        }).json<PresetDashboardFilter>(),
    });
  },
  useDeletePresetDashboardFilter() {
    return useMutation<
      PresetDashboardFilter,
      Error,
      { id: string; presetDashboard: PresetDashboard }
    >({
      mutationFn: async ({
        id,
        presetDashboard,
      }: {
        id: string;
        presetDashboard: PresetDashboard;
      }) =>
        cbtServer(`dashboards/preset/${presetDashboard}/filter/${id}`, {
          method: 'DELETE',
        }).json<PresetDashboardFilter>(),
    });
  },
  getAlertsQueryKey: () => ['alerts'] as const,
  getAlertQueryKey: (alertId: string | undefined) =>
    ['alert', alertId] as const,
  useAlerts(
    params: AlertsQueryParams = {},
    { enabled = true }: { enabled?: boolean } = {},
  ) {
    const normalized = normalizeAlertsQueryParams(params);
    return useInfiniteQuery({
      enabled,
      queryKey: ['alerts', normalized] as const,
      queryFn: ({ pageParam: cursor }) =>
        cbtServer(`alerts`, {
          searchParams: {
            limit: ALERTS_PAGE_SIZE,
            ...normalized,
            ...(cursor != null && { cursor }),
          },
        }).json<AlertsApiResponse>(),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: lastPage =>
        lastPage.hasMore ? lastPage.nextCursor : undefined,
      placeholderData: keepPreviousData,
    });
  },
  useAlert(alertId: string | undefined) {
    return useQuery({
      queryKey: api.getAlertQueryKey(alertId),
      queryFn: () => cbtServer(`alerts/${alertId}`).json<AlertApiResponse>(),
      // A malformed id can never exist; skipping the request lets the page
      // show its not-found state instead of surfacing the API's 400.
      enabled: isMetadataId(alertId),
    });
  },
  getAlertHistoryQueryKey: (
    alertId: string | undefined,
    startTime: number,
    endTime: number,
  ) => ['alertHistory', alertId, startTime, endTime] as const,
  // Fetches alert firing/recovery transitions within a time range, for drawing
  // annotations on dashboard charts. Bounds are quantized to the minute so a
  // live/auto-refreshing dashboard doesn't produce a new query key (and refetch
  // every alerted tile) on every sub-minute tick.
  useAlertHistory(
    alertId: string | undefined,
    dateRange: [Date, Date],
    { enabled = true }: { enabled?: boolean } = {},
  ) {
    const BUCKET_MS = 60_000;
    const startTime =
      Math.floor(dateRange[0].getTime() / BUCKET_MS) * BUCKET_MS;
    const endTime = Math.floor(dateRange[1].getTime() / BUCKET_MS) * BUCKET_MS;
    return useQuery({
      queryKey: api.getAlertHistoryQueryKey(alertId, startTime, endTime),
      queryFn: () =>
        cbtServer(`alerts/${alertId}/history`, {
          method: 'GET',
          searchParams: { startTime, endTime },
        }).json<AlertHistoryRangeApiResponse>(),
      enabled: enabled && alertId != null,
    });
  },
  getAlertEvaluationsQueryKey: (
    alertId: string | undefined,
    startTime: number,
    endTime: number,
  ) => ['alertEvaluations', alertId, startTime, endTime] as const,
  // Paginated evaluation history for the alert detail page: one entry per
  // evaluation window (newest first), scoped to the given date range and
  // including errors recorded for each window. Older pages are keyed off the
  // server-provided `nextBefore` cursor, which advances even across gaps with
  // no evaluations. Bounds are quantized to the minute so live ticks don't
  // produce a new query key on every render.
  useAlertEvaluations(alertId: string | undefined, dateRange: [Date, Date]) {
    const BUCKET_MS = 60_000;
    const startTime =
      Math.floor(dateRange[0].getTime() / BUCKET_MS) * BUCKET_MS;
    const endTime = Math.floor(dateRange[1].getTime() / BUCKET_MS) * BUCKET_MS;
    return useInfiniteQuery({
      queryKey: api.getAlertEvaluationsQueryKey(alertId, startTime, endTime),
      queryFn: ({ pageParam }) =>
        cbtServer(`alerts/${alertId}/evaluations`, {
          method: 'GET',
          searchParams: {
            startTime,
            endTime,
            ...(pageParam != null && { before: pageParam }),
          },
        }).json<AlertEvaluationsApiResponse>(),
      initialPageParam: undefined as number | undefined,
      getNextPageParam: lastPage =>
        lastPage.hasMore ? lastPage.nextBefore : undefined,
      enabled: alertId != null && startTime < endTime,
    });
  },
  useServices() {
    return useQuery({
      queryKey: [`services`],
      queryFn: () =>
        cbtServer(`chart/services`, {
          method: 'GET',
        }).json<ServicesResponse>(),
    });
  },
  useRotateTeamApiKey() {
    const queryClient = useQueryClient();
    return useMutation<RotateApiKeyApiResponse, Error | HTTPError>({
      mutationFn: async () =>
        cbtServer(`team/apiKey`, {
          method: 'PATCH',
        }).json<RotateApiKeyApiResponse>(),
      // The API key exists on both the me and team response
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['me'] });
        queryClient.invalidateQueries({ queryKey: ['team'] });
      },
    });
  },
  useRotatePersonalAccessKey() {
    const queryClient = useQueryClient();
    return useMutation<RotateAccessKeyApiResponse, Error | HTTPError>({
      mutationFn: async () =>
        cbtServer(`me/accessKey`, {
          method: 'PATCH',
        }).json<RotateAccessKeyApiResponse>(),
      // Seed the cache from the response rather than refetching `me`. The old
      // key is already revoked by the time this runs, so a refetch that fails
      // would leave every `useMe` consumer rendering a dead credential with no
      // way to reach the new one short of a reload.
      onSuccess: data => {
        queryClient.setQueryData<MeApiResponse | null>(['me'], prev =>
          prev == null ? prev : { ...prev, accessKey: data.newAccessKey },
        );
      },
    });
  },
  useOrgApiKeys() {
    return useQuery<OrgApiKeysApiResponse>({
      queryKey: ORG_API_KEYS_QUERY_KEY,
      queryFn: () => cbtServer('team/api-keys').json<OrgApiKeysApiResponse>(),
    });
  },
  useCreateOrgApiKey() {
    const queryClient = useQueryClient();
    return useMutation<
      CreateOrgApiKeyApiResponse,
      Error | HTTPError,
      CreateOrgApiKeyRequest
    >({
      mutationFn: async json =>
        cbtServer('team/api-keys', {
          method: 'POST',
          json,
        }).json<CreateOrgApiKeyApiResponse>(),
      onSuccess: () =>
        queryClient.invalidateQueries({ queryKey: ORG_API_KEYS_QUERY_KEY }),
    });
  },
  useUpdateOrgApiKey() {
    const queryClient = useQueryClient();
    return useMutation<
      OrgApiKeyApiResponse,
      Error | HTTPError,
      { id: string; description: string }
    >({
      mutationFn: async ({ id, description }) =>
        cbtServer(`team/api-keys/${id}`, {
          method: 'PATCH',
          json: { description },
        }).json<OrgApiKeyApiResponse>(),
      onSuccess: () =>
        queryClient.invalidateQueries({ queryKey: ORG_API_KEYS_QUERY_KEY }),
    });
  },
  useDeleteOrgApiKey() {
    const queryClient = useQueryClient();
    return useMutation<unknown, Error | HTTPError, { id: string }>({
      mutationFn: async ({ id }) =>
        cbtServer(`team/api-keys/${id}`, { method: 'DELETE' }),
      onSuccess: () =>
        queryClient.invalidateQueries({ queryKey: ORG_API_KEYS_QUERY_KEY }),
    });
  },
  useDismissOnboarding() {
    const queryClient = useQueryClient();
    return useMutation<OnboardingDataApiResponse, Error | HTTPError, boolean>({
      mutationFn: async (isDismissed: boolean) =>
        cbtServer('me/onboarding/dismiss', {
          method: 'PATCH',
          json: { isDismissed },
        }).json<OnboardingDataApiResponse>(),
      onSuccess: data => {
        queryClient.setQueryData<MeApiResponse | null>(['me'], prev =>
          prev == null
            ? prev
            : { ...prev, onboardingData: data.onboardingData },
        );
      },
    });
  },
  useDeleteTeamMember() {
    return useMutation<
      { message: string },
      Error | HTTPError,
      { userId: string }
    >({
      mutationFn: async ({ userId }: { userId: string }) =>
        cbtServer(`team/member/${userId}`, {
          method: 'DELETE',
        }).json<{ message: string }>(),
    });
  },
  useTeamInvitations(options?: { enabled?: boolean }) {
    return useQuery<TeamInvitationsApiResponse>({
      queryKey: [`team/invitations`],
      queryFn: () =>
        cbtServer(`team/invitations`).json<TeamInvitationsApiResponse>(),
      enabled: options?.enabled ?? true,
    });
  },
  useSecurityRoles(enabled = true) {
    return useQuery<{
      data: import('@couchbase-traces/common-utils/dist/rbac').RoleApiResponse[];
    }>({
      queryKey: ['security', 'roles'],
      queryFn: () =>
        cbtServer('security/roles').json<{
          data: import('@couchbase-traces/common-utils/dist/rbac').RoleApiResponse[];
        }>(),
      enabled,
    });
  },
  useSaveTeamInvitation() {
    return useMutation<
      { url: string },
      Error | HTTPError,
      { name?: string; email: string }
    >({
      mutationFn: async ({ name, email }: { name?: string; email: string }) =>
        cbtServer(`team/invitation`, {
          method: 'POST',
          json: {
            name,
            email,
          },
        }).json<{ url: string }>(),
    });
  },
  useDeleteTeamInvitation() {
    return useMutation({
      mutationFn: async ({ id }: { id: string }) =>
        cbtServer(`team/invitation/${id}`, {
          method: 'DELETE',
        }).json<{ message: string }>(),
    });
  },
  useInstallation() {
    return useQuery<InstallationApiResponse | undefined, Error>({
      queryKey: [`installation`],
      queryFn: () => {
        return cbtServer(`installation`).json<InstallationApiResponse>();
      },
    });
  },
  useMe() {
    const contextQueryClient = use(QueryClientContext);
    return useQuery<MeApiResponse | null>(
      {
        queryKey: [`me`],
        queryFn: () => {
          return cbtServer(`me`).json<MeApiResponse>();
        },
        enabled: contextQueryClient != null,
        staleTime: 1000 * 60,
        refetchOnWindowFocus: 'always',
      },
      contextQueryClient ?? detachedQueryClient,
    );
  },
  useTeam() {
    return useQuery({
      queryKey: [`team`],
      queryFn: () => {
        return cbtServer(`team`).json<TeamApiResponse>();
      },
      retry: 1,
    });
  },
  useTeamMembers() {
    return useQuery<TeamMembersApiResponse>({
      queryKey: [`team/members`],
      queryFn: () => cbtServer(`team/members`).json<TeamMembersApiResponse>(),
    });
  },
  useSetTeamName() {
    const queryClient = useQueryClient();
    return useMutation<{ name: string }, HTTPError, { name: string }>({
      mutationFn: async ({ name }) =>
        cbtServer(`team/name`, {
          method: 'PATCH',
          json: { name },
        }).json<{ name: string }>(),
      // The name lives in both the `team` and `me` responses
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['me'] });
        queryClient.invalidateQueries({ queryKey: ['team'] });
      },
    });
  },
  useUpdateQuerySettings() {
    return useMutation<
      UpdateQuerySettingsApiResponse,
      HTTPError,
      TeamQuerySettingsUpdate
    >({
      mutationFn: async settings =>
        cbtServer(`team/query-settings`, {
          method: 'PATCH',
          json: settings,
        }).json<UpdateQuerySettingsApiResponse>(),
    });
  },
  getTagsQueryKey: (resourceType?: TagResourceType) =>
    [...TAGS_QUERY_KEY_PREFIX, resourceType ?? null] as const,
  /** Tags that have been added to resources, optionally narrowed to one resource type. */
  useTags(resourceType?: TagResourceType) {
    return useQuery({
      queryKey: api.getTagsQueryKey(resourceType),
      queryFn: () =>
        cbtServer('team/tags', {
          searchParams: resourceType ? { resourceType } : undefined,
        }).json<TeamTagsApiResponse>(),
    });
  },
  useSaveWebhook() {
    const queryClient = useQueryClient();
    return useMutation<
      WebhookCreateApiResponse,
      Error | HTTPError,
      {
        service: string;
        url: string;
        name: string;
        description: string;
        titleEmoji?: boolean;
        queryParams?: Record<string, string>;
        headers?: Record<string, string>;
        body?: string;
        secret?: string;
        previousSecret?: string;
      }
    >({
      mutationFn: async ({
        service,
        url,
        name,
        description,
        titleEmoji,
        queryParams,
        headers,
        body,
        secret,
        previousSecret,
      }) =>
        cbtServer(`webhooks`, {
          method: 'POST',
          json: {
            name,
            service,
            url,
            description,
            titleEmoji,
            queryParams: queryParams || {},
            headers: headers || {},
            body,
            ...(secret ? { secret } : {}),
            ...(previousSecret ? { previousSecret } : {}),
          },
        }).json<WebhookCreateApiResponse>(),
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['webhooks'] });
      },
    });
  },
  useUpdateWebhook() {
    const queryClient = useQueryClient();
    return useMutation<
      WebhookUpdateApiResponse,
      Error | HTTPError,
      {
        id: string;
        service: string;
        url: string;
        name: string;
        description: string;
        titleEmoji?: boolean;
        queryParams?: Record<string, string>;
        headers?: Record<string, string>;
        body?: string;
        secret?: string;
        previousSecret?: string;
      }
    >({
      mutationFn: async ({
        id,
        service,
        url,
        name,
        description,
        titleEmoji,
        queryParams,
        headers,
        body,
        secret,
        previousSecret,
      }) =>
        cbtServer(`webhooks/${id}`, {
          method: 'PUT',
          json: {
            name,
            service,
            url,
            description,
            titleEmoji,
            queryParams: queryParams || {},
            headers: headers || {},
            body,
            secret,
            previousSecret,
          },
        }).json<WebhookUpdateApiResponse>(),
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['webhooks'] });
      },
    });
  },
  useWebhooks(services: string[]) {
    return useQuery<WebhooksApiResponse, Error>({
      // Prefixed so webhook mutations can invalidate every service variant.
      queryKey: ['webhooks', ...services],
      queryFn: () =>
        cbtServer('webhooks', {
          method: 'GET',
          searchParams: [...services.map(service => ['service', service])],
        }).json<WebhooksApiResponse>(),
      staleTime: 1000 * 60,
    });
  },
  useDeleteWebhook() {
    const queryClient = useQueryClient();
    return useMutation<
      Record<string, never>,
      Error | HTTPError,
      { id: string }
    >({
      mutationFn: async ({ id }: { id: string }) =>
        cbtServer(`webhooks/${id}`, {
          method: 'DELETE',
        }).json(),
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['webhooks'] });
      },
    });
  },
  useTestWebhook() {
    return useMutation<
      WebhookTestApiResponse,
      Error | HTTPError,
      {
        service: string;
        url: string;
        queryParams?: Record<string, string>;
        headers?: Record<string, string>;
        body?: string;
        secret?: string;
        previousSecret?: string;
        webhookId?: string;
      }
    >({
      mutationFn: async ({
        service,
        url,
        queryParams,
        headers,
        body,
        secret,
        previousSecret,
        webhookId,
      }) =>
        cbtServer(`webhooks/test`, {
          method: 'POST',
          json: {
            service,
            url,
            queryParams: queryParams || {},
            headers: headers || {},
            body,
            ...(secret ? { secret } : {}),
            ...(previousSecret ? { previousSecret } : {}),
            ...(webhookId && { webhookId }),
          },
        }).json<WebhookTestApiResponse>(),
    });
  },
  useRegisterPassword() {
    return useMutation<
      { status: string },
      Error,
      { email: string; password: string; confirmPassword: string }
    >({
      mutationFn: async ({ email, password, confirmPassword }) =>
        cbtServer(`register/password`, {
          method: 'POST',
          json: {
            email,
            password,
            confirmPassword,
          },
        }).json<{ status: string }>(),
    });
  },
};
export default api;
