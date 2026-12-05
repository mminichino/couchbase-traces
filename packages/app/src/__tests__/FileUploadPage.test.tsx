import {
  BUILT_IN_ROLES,
  unionRoleDefinitions,
} from '@couchbase-traces/common-utils/dist/rbac';
import { SourceKind } from '@couchbase-traces/common-utils/dist/types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';

import api, { cbtServer } from '@/api';
import { FileUploadPage } from '@/FileUploadPage';

jest.mock('@/useConfirm', () => ({
  useConfirm: () => jest.fn().mockResolvedValue(true),
}));

jest.mock('@/source', () => ({
  useSources: () => ({
    data: [
      {
        id: 'src-otel-logs',
        name: 'OTel Logs',
        kind: SourceKind.Log,
        connection: 'conn-1',
        from: {
          databaseName: 'otel',
          scopeName: 'default',
          tableName: 'otel_logs',
        },
        timestampValueExpression: 'Timestamp',
        defaultTableSelectExpression: 'Timestamp, Body',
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

jest.mock('@/api', () => ({
  __esModule: true,
  default: {
    useMe: jest.fn(),
  },
  cbtServer: jest.fn(),
}));

const mockUseMe: jest.Mock = jest.mocked(api.useMe);
const mockCbtServer: jest.Mock = jest.mocked(cbtServer);

function renderUploadPage() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderWithMantine(
    <QueryClientProvider client={qc}>
      <FileUploadPage />
    </QueryClientProvider>,
  );
}

describe('FileUploadPage wizard', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('blocks viewers without fileUpload permission', () => {
    mockUseMe.mockReturnValue({
      data: {
        effectivePrivileges: unionRoleDefinitions([BUILT_IN_ROLES.viewer]),
      },
      isLoading: false,
    });

    renderUploadPage();
    expect(screen.getByTestId('upload-access-denied')).toBeInTheDocument();
  });

  it('walks through upload -> preview -> target -> completed import with error CSV and search link', async () => {
    mockUseMe.mockReturnValue({
      data: {
        effectivePrivileges: unionRoleDefinitions([BUILT_IN_ROLES.admin]),
      },
      isLoading: false,
    });

    const mockJob = {
      _id: 'job1234567890abcdef',
      team: 'team-1',
      createdBy: 'user-1',
      sessionId: 'sess1234567890abcd',
      fileName: 'events.csv',
      fileBytes: 64,
      gzipped: false,
      targetSourceId: 'src-otel-logs',
      targetSourceName: 'OTel Logs',
      targetSourceAlias: 'otel-logs',
      createdNewSource: false,
      mapping: {
        format: 'csv',
        delimiter: ',',
        quoteChar: '"',
        hasHeader: true,
        emptyAsNull: true,
        timestampField: 'timestamp',
        timestampFormat: 'iso8601',
        timezone: 'UTC',
        dropFields: [],
        fieldRenames: {},
        fieldTypes: {},
        mapToOtelLogs: true,
        staticAttributes: {},
      },
      status: 'completed',
      cancelRequested: false,
      bytesProcessed: 64,
      rowsRead: 3,
      rowsWritten: 2,
      rowsFailed: 1,
      errorSample: [{ line: 3, message: 'Invalid number in latency_ms' }],
      createdAt: '2026-04-18T12:00:00Z',
      updatedAt: '2026-04-18T12:00:01Z',
    };

    mockCbtServer.mockImplementation((url: string) => ({
      json: async () => {
        if (url === 'uploads/config') return { maxBytes: 10 * 1024 * 1024 };
        if (url === 'uploads/jobs') return { jobs: [] };
        if (url === 'uploads/sessions') {
          return {
            session: {
              sessionId: 'sess1234567890abcd',
              teamId: 'team-1',
              userId: 'user-1',
              fileName: 'events.csv',
              totalBytes: 64,
              bytesReceived: 0,
              gzipped: false,
              createdAt: '2026-04-18T12:00:00Z',
              updatedAt: '2026-04-18T12:00:00Z',
            },
          };
        }
        if (url.includes('/chunks')) {
          return {
            session: {
              sessionId: 'sess1234567890abcd',
              teamId: 'team-1',
              userId: 'user-1',
              fileName: 'events.csv',
              totalBytes: 64,
              bytesReceived: 64,
              gzipped: false,
              createdAt: '2026-04-18T12:00:00Z',
              updatedAt: '2026-04-18T12:00:00Z',
            },
          };
        }
        if (url.includes('/analyze')) {
          return {
            analysis: {
              format: 'csv',
              gzipped: false,
              detectedEncoding: 'utf-8',
              lineCountSampled: 2,
              bytesSampled: 64,
              fields: [
                {
                  name: 'timestamp',
                  targetName: 'timestamp',
                  inferredType: 'string',
                  selectedType: 'string',
                  nullable: false,
                  dropped: false,
                  sampleValues: ['2026-04-18T12:00:00Z'],
                },
                {
                  name: 'latency_ms',
                  targetName: 'latency_ms',
                  inferredType: 'number',
                  selectedType: 'number',
                  nullable: false,
                  dropped: false,
                  sampleValues: ['42'],
                },
              ],
              previewRows: [
                { timestamp: '2026-04-18T12:00:00.000Z', latency_ms: 42 },
              ],
              rowErrors: [],
              suggestedMapping: mockJob.mapping,
              warnings: [],
            },
          };
        }
        if (url === 'uploads/validate-target') {
          return {
            compatible: true,
            alias: 'otel-logs',
            timestampField: 'Timestamp',
            otelLogShape: true,
          };
        }
        if (url === 'uploads/import') {
          return { job: mockJob };
        }
        if (url.startsWith('uploads/jobs/')) {
          return { job: mockJob };
        }
        return {};
      },
    }));

    renderUploadPage();

    const csvPayload =
      'timestamp,latency_ms\n2026-04-18T12:00:00Z,42\n2026-04-18T12:00:01Z,19\n';
    const file = new File([csvPayload], 'events.csv', { type: 'text/csv' });
    Object.defineProperty(file, 'slice', {
      value: () => ({
        arrayBuffer: async () => new TextEncoder().encode(csvPayload).buffer,
      }),
    });

    const input = screen.getByLabelText('Upload file input');
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByTestId('upload-preview-step')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('upload-preview-next-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('upload-target-step')).toBeInTheDocument();
    });

    await waitFor(() => {
      expect(screen.getByTestId('upload-start-import-btn')).not.toBeDisabled();
    });

    fireEvent.click(screen.getByTestId('upload-start-import-btn'));

    await waitFor(() => {
      expect(
        screen.getByTestId('upload-import-status-step'),
      ).toBeInTheDocument();
    });

    expect(screen.getByTestId('upload-rows-written')).toHaveTextContent('2');
    expect(screen.getByTestId('upload-rows-failed')).toHaveTextContent('1');
    expect(screen.getByTestId('upload-download-errors-btn')).toHaveAttribute(
      'href',
      `/api/uploads/jobs/${mockJob._id}/errors.csv`,
    );
    expect(screen.getByTestId('upload-open-in-search-btn')).toHaveAttribute(
      'href',
      '/search?source=src-otel-logs',
    );
  });
});
