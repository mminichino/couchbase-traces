import type { PublicAuthConfigResponse } from '@couchbase-traces/common-utils/dist/sso';
import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen } from '@testing-library/react';

import AuthPage from '@/AuthPage';
import { getSsoAuthErrorMessage } from '@/sso';

let mockRouterQuery: Record<string, string | string[] | undefined> = {};
let mockAuthProvidersData: PublicAuthConfigResponse | undefined = {
  providers: [],
  localLoginPolicy: 'all',
};

jest.mock('next/router', () => ({
  useRouter: () => ({
    push: jest.fn(),
    query: mockRouterQuery,
    pathname: '/login',
  }),
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({
    children,
    href,
  }: {
    children: React.ReactNode;
    href: string;
  }) => <a href={href}>{children}</a>,
}));

jest.mock('next-seo', () => ({
  NextSeo: () => null,
}));

jest.mock('@/api', () => ({
  __esModule: true,
  default: {
    useTeam: () => ({ data: undefined, isLoading: false }),
    useInstallation: () => ({ data: { isTeamExisting: true } }),
    useRegisterPassword: () => ({ mutateAsync: jest.fn(), isPending: false }),
  },
}));

jest.mock('@/sso', () => {
  const actual: typeof import('@/sso') = jest.requireActual('@/sso');
  return {
    ...actual,
    usePublicAuthProviders: () => ({
      data: mockAuthProvidersData,
      isLoading: false,
    }),
  };
});

jest.mock('@/brand', () => ({
  useBrandDisplayName: () => 'Couchbase Traces',
  usePageTitle: (t: string) => t,
}));

jest.mock('@/LandingHeader', () => ({
  __esModule: true,
  default: () => <div data-testid="landing-header" />,
}));

jest.mock('@/config', () => ({
  IS_LOCAL_MODE: false,
  IS_OSS: true,
}));

function renderAuth(action: 'login' | 'register') {
  return render(
    <MantineProvider>
      <AuthPage action={action} />
    </MantineProvider>,
  );
}

describe('AuthPage', () => {
  beforeEach(() => {
    mockRouterQuery = {};
    mockAuthProvidersData = {
      providers: [],
      localLoginPolicy: 'all',
    };
  });

  it('renders the login form', () => {
    renderAuth('login');
    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^password$/i)).toBeInTheDocument();
  });

  it('renders the register form with confirm password', () => {
    renderAuth('register');
    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
    expect(screen.getByText(/confirm password/i)).toBeInTheDocument();
  });

  it('renders enabled SSO provider buttons and preserves returnTo query', () => {
    mockRouterQuery = { returnTo: '/dashboards/123' };
    mockAuthProvidersData = {
      localLoginPolicy: 'all',
      providers: [
        {
          id: 'prov-okta',
          type: 'oidc',
          name: 'Okta Workforce',
          buttonLabel: 'Continue with Okta',
          order: 0,
          loginPath: '/auth/oidc/prov-okta/login',
        },
      ],
    };

    renderAuth('login');
    const ssoBtn = screen.getByTestId('sso-login-button-prov-okta');
    expect(ssoBtn).toHaveTextContent('Continue with Okta');
    expect(ssoBtn).toHaveAttribute(
      'href',
      '/api/auth/oidc/prov-okta/login?returnTo=%2Fdashboards%2F123',
    );
  });

  it('collapses password fields under superusers localLoginPolicy and reveals emergency superuser login on toggle', () => {
    mockAuthProvidersData = {
      localLoginPolicy: 'superusers',
      providers: [
        {
          id: 'prov-kc',
          type: 'oidc',
          name: 'Keycloak',
          buttonLabel: 'Sign in with Keycloak',
          order: 0,
          loginPath: '/auth/oidc/prov-kc/login',
        },
      ],
    };

    renderAuth('login');
    expect(screen.queryByLabelText(/^password$/i)).not.toBeInTheDocument();

    const toggle = screen.getByTestId('emergency-superuser-login-toggle');
    fireEvent.click(toggle);
    expect(screen.getByLabelText(/^password$/i)).toBeInTheDocument();
  });

  it('displays translated SSO error alerts from URL query parameters', () => {
    mockRouterQuery = { err: 'ssoNoTeam' };
    renderAuth('login');
    const expectedMsg = getSsoAuthErrorMessage('ssoNoTeam');
    expect(expectedMsg).toBeTruthy();
    expect(screen.getByText(expectedMsg ?? '')).toBeInTheDocument();
  });
});
