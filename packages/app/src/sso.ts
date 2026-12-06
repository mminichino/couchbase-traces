import type { HTTPError } from 'ky';
import type {
  AuthProviderApi,
  CreateAuthProviderBody,
  GeneratedSamlSpKeypair,
  GenerateSamlSpKeypairBody,
  LocalLoginPolicy,
  OidcProviderInput,
  ParsedSamlIdpMetadata,
  ParseSamlIdpMetadataBody,
  PublicAuthConfigResponse,
  SamlProviderInput,
  SsoProviderTestResult,
  SsoProviderType,
  UpdateAuthProviderBody,
} from '@couchbase-traces/common-utils/dist/sso';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { cbtServer } from '@/api';
import { IS_LOCAL_MODE } from '@/config';
import { SECURITY_TEAMS_QUERY_KEY } from '@/teamSwitcher';
import { SECURITY_ADMIN_USERS_QUERY_KEY } from '@/usePrivileges';

export const PUBLIC_AUTH_PROVIDERS_QUERY_KEY = ['auth', 'providers'] as const;
export const SECURITY_SSO_PROVIDERS_QUERY_KEY = [
  'security',
  'sso',
  'providers',
] as const;

export type SecuritySsoProvidersResponse = {
  providers: AuthProviderApi[];
  localLoginPolicy: LocalLoginPolicy;
};

export type TestUnsavedAuthProviderBody = {
  type?: SsoProviderType;
  oidc?: OidcProviderInput;
  saml?: SamlProviderInput;
};

export function usePublicAuthProviders(enabled = true) {
  return useQuery<PublicAuthConfigResponse>({
    queryKey: PUBLIC_AUTH_PROVIDERS_QUERY_KEY,
    queryFn: () => cbtServer('auth/providers').json<PublicAuthConfigResponse>(),
    enabled: enabled && !IS_LOCAL_MODE,
    staleTime: 30_000,
  });
}

export function useSsoProviders(enabled = true) {
  return useQuery<SecuritySsoProvidersResponse>({
    queryKey: SECURITY_SSO_PROVIDERS_QUERY_KEY,
    queryFn: () =>
      cbtServer('security/sso/providers').json<SecuritySsoProvidersResponse>(),
    enabled: enabled && !IS_LOCAL_MODE,
  });
}

export function useCreateSsoProvider() {
  const queryClient = useQueryClient();
  return useMutation<
    { data: AuthProviderApi },
    Error | HTTPError,
    CreateAuthProviderBody
  >({
    mutationFn: async json =>
      cbtServer('security/sso/providers', {
        method: 'POST',
        json,
      }).json<{ data: AuthProviderApi }>(),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: SECURITY_SSO_PROVIDERS_QUERY_KEY,
      });
      void queryClient.invalidateQueries({
        queryKey: PUBLIC_AUTH_PROVIDERS_QUERY_KEY,
      });
    },
  });
}

export function useUpdateSsoProvider() {
  const queryClient = useQueryClient();
  return useMutation<
    { data: AuthProviderApi },
    Error | HTTPError,
    { id: string; body: UpdateAuthProviderBody }
  >({
    mutationFn: async ({ id, body }) =>
      cbtServer(`security/sso/providers/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        json: body,
      }).json<{ data: AuthProviderApi }>(),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: SECURITY_SSO_PROVIDERS_QUERY_KEY,
      });
      void queryClient.invalidateQueries({
        queryKey: PUBLIC_AUTH_PROVIDERS_QUERY_KEY,
      });
    },
  });
}

export function useDeleteSsoProvider() {
  const queryClient = useQueryClient();
  return useMutation<
    { removedMemberships: number; removedIdentities: number },
    Error | HTTPError,
    { id: string }
  >({
    mutationFn: async ({ id }) =>
      cbtServer(`security/sso/providers/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }).json<{ removedMemberships: number; removedIdentities: number }>(),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: SECURITY_SSO_PROVIDERS_QUERY_KEY,
      });
      void queryClient.invalidateQueries({
        queryKey: PUBLIC_AUTH_PROVIDERS_QUERY_KEY,
      });
      void queryClient.invalidateQueries({
        queryKey: SECURITY_ADMIN_USERS_QUERY_KEY,
      });
      void queryClient.invalidateQueries({
        queryKey: SECURITY_TEAMS_QUERY_KEY,
      });
    },
  });
}

export function useTestSavedSsoProvider() {
  const queryClient = useQueryClient();
  return useMutation<SsoProviderTestResult, Error | HTTPError, { id: string }>({
    mutationFn: async ({ id }) =>
      cbtServer(`security/sso/providers/${encodeURIComponent(id)}/test`, {
        method: 'POST',
      }).json<SsoProviderTestResult>(),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: SECURITY_SSO_PROVIDERS_QUERY_KEY,
      });
    },
  });
}

export function useTestUnsavedSsoProvider() {
  return useMutation<
    SsoProviderTestResult,
    Error | HTTPError,
    TestUnsavedAuthProviderBody
  >({
    mutationFn: async json =>
      cbtServer('security/sso/providers/test', {
        method: 'POST',
        json,
      }).json<SsoProviderTestResult>(),
  });
}

export function useParseSamlMetadata() {
  return useMutation<
    { data: ParsedSamlIdpMetadata },
    Error | HTTPError,
    ParseSamlIdpMetadataBody
  >({
    mutationFn: async json =>
      cbtServer('security/sso/saml/parse-metadata', {
        method: 'POST',
        json,
      }).json<{ data: ParsedSamlIdpMetadata }>(),
  });
}

export function useGenerateSamlSpKeypair() {
  return useMutation<
    { data: GeneratedSamlSpKeypair },
    Error | HTTPError,
    GenerateSamlSpKeypairBody
  >({
    mutationFn: async json =>
      cbtServer('security/sso/saml/generate-keypair', {
        method: 'POST',
        json,
      }).json<{ data: GeneratedSamlSpKeypair }>(),
  });
}

export function useRefreshSamlMetadata() {
  const queryClient = useQueryClient();
  return useMutation<
    { data: AuthProviderApi },
    Error | HTTPError,
    { id: string }
  >({
    mutationFn: async ({ id }) =>
      cbtServer(
        `security/sso/providers/${encodeURIComponent(id)}/refresh-metadata`,
        {
          method: 'POST',
        },
      ).json<{ data: AuthProviderApi }>(),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: SECURITY_SSO_PROVIDERS_QUERY_KEY,
      });
    },
  });
}

export function getSsoAuthErrorMessage(
  err: string | string[] | undefined,
): string | null {
  const code = Array.isArray(err) ? err[0] : err;
  switch (code) {
    case 'ssoFailed':
      return 'Single sign-on failed while verifying your identity provider response. Please try again or contact an administrator.';
    case 'ssoInvalidState':
      return 'Your single sign-on session expired or was already used. Please start signing in again.';
    case 'ssoNoTeam':
      return 'Your single sign-on account is not mapped to any team. Ask an administrator to check group mappings.';
    case 'ssoDomainDenied':
      return 'Your email domain is not permitted for this single sign-on provider.';
    case 'ssoUnverifiedEmail':
      return 'Your identity provider did not report a verified email address.';
    case 'ssoUnlinkedEmail':
      return 'An account with this email already exists and automatic email linking is disabled or unverified.';
    case 'ssoJitDisabled':
      return 'Automatic account provisioning is disabled for this single sign-on provider.';
    case 'ssoUserDisabled':
      return 'Your user account has been disabled by an administrator.';
    case 'ssoProviderNotFound':
      return 'The requested single sign-on provider is unavailable or disabled.';
    default:
      return null;
  }
}
