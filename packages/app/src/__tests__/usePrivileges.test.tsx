import {
  BUILT_IN_ROLES,
  unionRoleDefinitions,
} from '@couchbase-traces/common-utils/dist/rbac';
import { screen } from '@testing-library/react';

import api from '@/api';
import CreateOrgApiKeyModal from '@/components/TeamSettings/CreateOrgApiKeyModal';
import { usePrivileges } from '@/usePrivileges';

jest.mock('@/api', () => ({
  __esModule: true,
  default: {
    useMe: jest.fn(),
    useCreateOrgApiKey: jest.fn(),
    useSecurityRoles: jest.fn(),
  },
  cbtServer: jest.fn(),
}));

const mockUseMe: jest.Mock = jest.mocked(api.useMe);
const mockUseCreateOrgApiKey: jest.Mock = jest.mocked(api.useCreateOrgApiKey);
const mockUseSecurityRoles: jest.Mock = jest.mocked(api.useSecurityRoles);

function PrivilegesProbe() {
  const { can, canManageTeam, canManageSecurity, isSuperuser } =
    usePrivileges();
  return (
    <div>
      <span data-testid="dash-read">{String(can('dashboards', 'read'))}</span>
      <span data-testid="dash-all">{String(can('dashboards', 'all'))}</span>
      <span data-testid="manage-team">{String(canManageTeam)}</span>
      <span data-testid="manage-security">{String(canManageSecurity)}</span>
      <span data-testid="superuser">{String(isSuperuser)}</span>
    </div>
  );
}

describe('usePrivileges and org API key role scoping', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseCreateOrgApiKey.mockReturnValue({
      mutate: jest.fn(),
      isPending: false,
    });
    mockUseSecurityRoles.mockReturnValue({
      data: {
        data: Object.values(BUILT_IN_ROLES),
      },
      isLoading: false,
    });
  });

  it('reflects viewer effective privileges accurately', () => {
    mockUseMe.mockReturnValue({
      data: {
        effectivePrivileges: unionRoleDefinitions([BUILT_IN_ROLES.viewer]),
      },
      isLoading: false,
    });

    renderWithMantine(<PrivilegesProbe />);
    expect(screen.getByTestId('dash-read')).toHaveTextContent('true');
    expect(screen.getByTestId('dash-all')).toHaveTextContent('false');
    expect(screen.getByTestId('manage-team')).toHaveTextContent('false');
    expect(screen.getByTestId('manage-security')).toHaveTextContent('false');
    expect(screen.getByTestId('superuser')).toHaveTextContent('false');
  });

  it('reflects team admin effective privileges without manageSecurity', () => {
    mockUseMe.mockReturnValue({
      data: {
        effectivePrivileges: unionRoleDefinitions([BUILT_IN_ROLES.admin]),
      },
      isLoading: false,
    });

    renderWithMantine(<PrivilegesProbe />);
    expect(screen.getByTestId('dash-all')).toHaveTextContent('true');
    expect(screen.getByTestId('manage-team')).toHaveTextContent('true');
    expect(screen.getByTestId('manage-security')).toHaveTextContent('false');
    expect(screen.getByTestId('superuser')).toHaveTextContent('false');
  });

  it('limits CreateOrgApiKeyModal role picker options to privilege subsets of the creator', () => {
    mockUseMe.mockReturnValue({
      data: {
        effectivePrivileges: unionRoleDefinitions([BUILT_IN_ROLES.admin]),
      },
      isLoading: false,
    });

    renderWithMantine(<CreateOrgApiKeyModal opened onClose={() => {}} />);
    expect(screen.getByText('Roles')).toBeInTheDocument();
    // Superuser exceeds admin's privileges and must not appear as a selectable option
    expect(screen.queryByText('Superuser')).not.toBeInTheDocument();
  });
});
