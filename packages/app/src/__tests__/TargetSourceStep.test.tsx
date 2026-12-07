import { UploadMappingSchema } from '@couchbase-traces/common-utils/dist/fileUpload';
import { SourceKind } from '@couchbase-traces/common-utils/dist/types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { screen } from '@testing-library/react';

import { TargetSourceStep } from '@/components/FileUpload/TargetSourceStep';

jest.mock('@/usePrivileges', () => ({
  usePrivileges: () => ({ can: () => true }),
}));

jest.mock('@/source', () => ({
  useSources: () => ({
    data: [
      {
        id: 'src-1',
        name: 'Logs',
        kind: SourceKind.Log,
        connection: 'conn-1',
      },
    ],
    isLoading: false,
  }),
}));

jest.mock('@/connection', () => ({
  useConnections: () => ({
    data: [{ id: 'conn-1', name: 'Main Couchbase', kind: 'couchbase' }],
    isLoading: false,
  }),
}));

jest.mock('@/fileUploadApi', () => ({
  extractApiErrorMessage: jest.fn(),
  useStartUploadImport: () => ({ isPending: false, mutateAsync: jest.fn() }),
  validateUploadTarget: jest.fn().mockResolvedValue({
    compatible: true,
    issues: [],
  }),
}));

const mapping = UploadMappingSchema.parse({
  format: 'csv',
  mapToOtelLogs: false,
});

function renderStep(canProvisionSources?: boolean) {
  const qc = new QueryClient();
  return renderWithMantine(
    <QueryClientProvider client={qc}>
      <TargetSourceStep
        sessionId="s1"
        fileName="events.csv"
        fields={[]}
        mapping={mapping}
        onChangeMapping={jest.fn()}
        onBack={jest.fn()}
        onStarted={jest.fn()}
        canProvisionSources={canProvisionSources}
      />
    </QueryClientProvider>,
  );
}

describe('TargetSourceStep new source option', () => {
  it('offers "New source" when the server can provision collections', () => {
    renderStep(true);
    expect(screen.getByText('New source')).toBeInTheDocument();
    expect(screen.getByText('Existing source')).toBeInTheDocument();
  });

  it('offers "New source" by default for servers that do not report the flag', () => {
    renderStep();
    expect(screen.getByText('New source')).toBeInTheDocument();
  });

  it('hides "New source" when no provisioning credential is configured', () => {
    renderStep(false);
    expect(screen.queryByText('New source')).not.toBeInTheDocument();
    expect(screen.getByText('Existing source')).toBeInTheDocument();
  });
});
