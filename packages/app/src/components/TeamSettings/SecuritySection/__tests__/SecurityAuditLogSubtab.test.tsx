import { fireEvent, screen } from '@testing-library/react';

import { SecurityAuditLogSubtab } from '@/components/TeamSettings/SecuritySection/SecurityAuditLogSubtab';

const mockFetchNextPage = jest.fn();
let mockState: {
  data?: { pages: { data: unknown[]; hasMore: boolean }[] };
  isLoading: boolean;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
};

jest.mock('@/usePrivileges', () => ({
  useSecurityAuditLogs: () => ({
    ...mockState,
    fetchNextPage: mockFetchNextPage,
  }),
}));

const entry = (id: string) => ({
  id,
  timestamp: 1_764_547_200_000,
  actorType: 'user',
  actorEmail: `${id}@example.com`,
  action: 'role.create',
  outcome: 'allow',
  details: {},
});

describe('SecurityAuditLogSubtab', () => {
  beforeEach(() => mockFetchNextPage.mockReset());

  it('shows entries from every loaded page and loads the next on click', () => {
    mockState = {
      data: {
        pages: [
          { data: [entry('a')], hasMore: true },
          { data: [entry('b')], hasMore: true },
        ],
      },
      isLoading: false,
      hasNextPage: true,
      isFetchingNextPage: false,
    };
    renderWithMantine(<SecurityAuditLogSubtab active />);
    expect(screen.getByText('a@example.com')).toBeInTheDocument();
    expect(screen.getByText('b@example.com')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('security-audit-log-load-more'));
    expect(mockFetchNextPage).toHaveBeenCalledTimes(1);
  });

  it('hides Load more on the last page', () => {
    mockState = {
      data: { pages: [{ data: [entry('a')], hasMore: false }] },
      isLoading: false,
      hasNextPage: false,
      isFetchingNextPage: false,
    };
    renderWithMantine(<SecurityAuditLogSubtab active />);
    expect(
      screen.queryByTestId('security-audit-log-load-more'),
    ).not.toBeInTheDocument();
  });

  it('shows the empty state when there are no entries', () => {
    mockState = {
      data: { pages: [{ data: [], hasMore: false }] },
      isLoading: false,
      hasNextPage: false,
      isFetchingNextPage: false,
    };
    renderWithMantine(<SecurityAuditLogSubtab active />);
    expect(screen.getByText('No audit events found')).toBeInTheDocument();
  });
});
