import type { ReportJobSummary } from '@couchbase-traces/common-utils/dist/reporting/types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';

import {
  AppNavContext,
  AppNavUserMenu,
} from '@/components/AppNav/AppNav.components';
import { SearchExportMenu } from '@/components/Reports/SearchExportMenu';
import { ReportsPage } from '@/ReportsPage';

const mockConfirm = jest.fn().mockResolvedValue(true);
const mockCbtServer = jest.fn<unknown, [string, { method?: string }?]>();

jest.mock('@/useConfirm', () => ({
  useConfirm: () => mockConfirm,
}));

jest.mock('@/api', () => ({
  __esModule: true,
  default: {
    useMe: jest.fn(),
  },
  cbtServer: (...args: [string, { method?: string }?]) =>
    mockCbtServer(...args),
}));

function makeSampleJob(
  overrides: Partial<ReportJobSummary> = {},
): ReportJobSummary {
  return {
    id: 'job-123',
    team: 'team-1',
    ownerId: 'user-1',
    ownerEmail: 'alice@example.com',
    ownerName: 'Alice',
    type: 'csv',
    sourceObject: {
      kind: 'search',
      sourceId: 'src-1',
      savedSearchName: 'Error logs',
      select: 'Timestamp, Body',
      where: 'level:error',
      whereLanguage: 'lucene',
      orderBy: '',
      filters: [],
      dateRange: ['2026-12-05T00:00:00.000Z', '2026-12-05T01:00:00.000Z'],
    },
    options: { includeBom: false },
    status: 'completed',
    progress: { rowsExported: 420, bytesWritten: 16384 },
    fileName: 'Error_logs-2026-12-05.csv',
    contentType: 'text/csv; charset=utf-8',
    sizeBytes: 16384,
    rowCount: 420,
    truncated: false,
    chunkCount: 1,
    error: null,
    attempts: 1,
    maxAttempts: 3,
    startedAt: '2026-12-05T01:00:01.000Z',
    completedAt: '2026-12-05T01:00:03.000Z',
    expiresAt: '2099-12-12T01:00:03.000Z',
    createdAt: '2026-12-05T01:00:00.000Z',
    updatedAt: '2026-12-05T01:00:03.000Z',
    downloadUrl: '/api/reports/job-123/download',
    ...overrides,
  };
}

function renderWithQuery(ui: React.ReactElement) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderWithMantine(
    <QueryClientProvider client={qc}>{ui}</QueryClientProvider>,
  );
}

describe('ReportsPage, SearchExportMenu & AppNavUserMenu', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders empty state when no report jobs exist', async () => {
    mockCbtServer.mockReturnValue({
      json: async () => ({ jobs: [], canViewAllTeamJobs: false }),
    });

    renderWithQuery(<ReportsPage />);

    expect(await screen.findByText('No reports yet')).toBeInTheDocument();
  });

  it('renders report jobs, team owner column, truncated badge, download link, and delete confirmation', async () => {
    const job1 = makeSampleJob();
    const job2 = makeSampleJob({
      id: 'job-456',
      fileName: 'Service_Overview-2026-12-05.zip',
      type: 'zip',
      truncated: true,
      ownerEmail: 'bob@example.com',
      sourceObject: {
        kind: 'dashboard',
        dashboardId: 'dash-1',
        dashboardName: 'Service Overview',
        tileFormat: 'csv',
        filters: [],
        dateRange: ['2026-12-05T00:00:00.000Z', '2026-12-05T01:00:00.000Z'],
        layout: 'print',
        paperFormat: 'A4',
        landscape: false,
      },
    });

    mockCbtServer.mockImplementation(
      (url: string, opts?: { method?: string }) => {
        if (url === 'reports' && !opts?.method) {
          return {
            json: async () => ({
              jobs: [job1, job2],
              canViewAllTeamJobs: true,
            }),
          };
        }
        if (url === 'reports/job-123' && opts?.method === 'DELETE') {
          return Promise.resolve({});
        }
        return { json: async () => ({ jobs: [], canViewAllTeamJobs: true }) };
      },
    );

    renderWithQuery(<ReportsPage />);

    expect(
      await screen.findByText('Error_logs-2026-12-05.csv'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Service_Overview-2026-12-05.zip'),
    ).toBeInTheDocument();
    expect(screen.getByText('Truncated')).toBeInTheDocument();
    expect(screen.getByText('alice@example.com')).toBeInTheDocument();
    expect(screen.getByText('bob@example.com')).toBeInTheDocument();

    const dlLink = screen.getByTestId('report-download-job-123');
    expect(dlLink).toHaveAttribute('href', '/api/reports/job-123/download');

    fireEvent.click(screen.getByTestId('report-delete-job-123'));
    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalled();
      expect(mockCbtServer).toHaveBeenCalledWith('reports/job-123', {
        method: 'DELETE',
      });
    });
  });

  it('queues background export via SearchExportMenu when API responds with 202', async () => {
    const queuedJob = makeSampleJob({ status: 'queued' });
    mockCbtServer.mockReturnValue(
      Promise.resolve({
        status: 202,
        json: async () => ({ mode: 'job', job: queuedJob }),
      }),
    );

    renderWithQuery(
      <SearchExportMenu
        sourceId="src-1"
        savedSearchName="Error logs"
        select="Timestamp, Body"
        where="level:error"
        whereLanguage="lucene"
        orderBy=""
        filters={[]}
        dateRange={[
          new Date('2026-12-05T00:00:00.000Z'),
          new Date('2026-12-05T01:00:00.000Z'),
        ]}
        columns={['Timestamp', 'Body']}
      />,
    );

    fireEvent.click(screen.getByTestId('search-export-button'));
    const csvItem = await screen.findByTestId('search-export-csv-item');
    fireEvent.click(csvItem);

    await waitFor(() => {
      expect(mockCbtServer).toHaveBeenCalledWith(
        'reports/stream',
        expect.objectContaining({
          method: 'POST',
        }),
      );
    });
  });

  it('exposes Reports link in AppNavUserMenu', async () => {
    renderWithMantine(
      <AppNavContext value={{ isCollapsed: false, pathname: '/search' }}>
        <AppNavUserMenu userName="Alice" teamName="Core Team" />
      </AppNavContext>,
    );

    fireEvent.click(screen.getByTestId('user-menu-trigger'));
    const reportsLink = await screen.findByTestId('reports-menu-item');
    expect(reportsLink).toHaveAttribute('href', '/reports');
  });
});
