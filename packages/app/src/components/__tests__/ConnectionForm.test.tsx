import React from 'react';
import type { CouchbaseConnection } from '@couchbase-traces/common-utils/dist/types';
import { fireEvent, screen, waitFor } from '@testing-library/react';

import { ConnectionForm } from '@/components/ConnectionForm';

import '@testing-library/jest-dom';

declare function renderWithMantine(
  ui: React.ReactElement,
): ReturnType<typeof import('@testing-library/react').render>;

const mockCreateMutate = jest.fn();
const mockUpdateMutate = jest.fn();
const mockScopeWarning: { value: string | null } = { value: null };
jest.mock('@/connection', () => ({
  ...jest.requireActual('@/connection'),
  useCreateConnection: () => ({
    mutate: mockCreateMutate,
    isPending: false,
  }),
  useUpdateConnection: () => ({
    mutate: mockUpdateMutate,
    isPending: false,
  }),
  useDeleteConnection: () => ({
    mutate: jest.fn(),
    isPending: false,
  }),
  useConnectionCredentialScope: () => ({
    data: { scopeWarning: mockScopeWarning.value },
    isLoading: false,
  }),
  testConnectionByKind: jest.fn().mockResolvedValue({ success: true }),
}));

jest.mock('@mantine/notifications', () => ({
  notifications: {
    show: jest.fn(),
  },
}));

const baseConnection: CouchbaseConnection = {
  id: '',
  kind: 'couchbase',
  name: 'Test Connection',
  host: 'couchbase://localhost',
  username: 'Administrator',
  password: '',
};

describe('ConnectionForm', () => {
  beforeEach(() => {
    mockCreateMutate.mockClear();
    mockUpdateMutate.mockClear();
    mockScopeWarning.value = null;
    (
      jest.requireMock('@mantine/notifications') as any
    ).notifications.show.mockClear();
  });

  it('displays broad credential scope warning when present on existing connection', async () => {
    mockScopeWarning.value =
      'Connection credentials grant access to 2 collections outside configured Sources';
    renderWithMantine(
      <ConnectionForm
        connection={{ ...baseConnection, id: 'conn-1' }}
        isNew={false}
      />,
    );
    expect(
      await screen.findByText(/outside configured Sources/i),
    ).toBeInTheDocument();
  });

  it('creates a Couchbase connection', async () => {
    renderWithMantine(
      <ConnectionForm connection={baseConnection} isNew={true} />,
    );

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /Create/i }),
      ).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText('My Couchbase cluster'), {
      target: { value: 'My cluster' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Create/i }));

    await waitFor(() => {
      expect(mockCreateMutate).toHaveBeenCalled();
    });
    const arg = mockCreateMutate.mock.calls[0][0];
    expect(arg.connection.kind).toBe('couchbase');
    expect(arg.connection.host).toBe('couchbase://localhost');
  });
});
