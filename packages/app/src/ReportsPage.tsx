import Head from 'next/head';
import type { ReportJobSummary } from '@couchbase-traces/common-utils/dist/reporting/types';
import {
  ActionIcon,
  Container,
  Group,
  Loader,
  Paper,
  Stack,
  Table,
  Text,
  Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
  IconDownload,
  IconFileAnalytics,
  IconRefresh,
  IconTrash,
} from '@tabler/icons-react';

import { usePageTitle } from '@/brand';
import { Badge } from '@/components/Badge/Badge';
import EmptyState from '@/components/EmptyState';
import { PageHeader } from '@/components/PageHeader';
import { NOW } from '@/config';
import { withAppNav } from '@/layout';
import {
  getReportDownloadUrl,
  useDeleteReportJob,
  useReportJobs,
} from '@/reportsApi';
import { useConfirm } from '@/useConfirm';

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function describeReportSource(job: ReportJobSummary): string {
  const src = job.sourceObject;
  if (src.kind === 'search') {
    return src.savedSearchName || 'Search query';
  }
  if (src.kind === 'dashboard_tile') {
    return src.tileName
      ? `${src.dashboardName ? `${src.dashboardName} / ` : ''}${src.tileName}`
      : 'Dashboard tile';
  }
  return src.dashboardName || 'Dashboard';
}

function StatusBadge({ job }: { job: ReportJobSummary }) {
  const isExpired =
    job.status === 'expired' || Date.parse(job.expiresAt) <= NOW;
  if (isExpired) {
    return <Badge size="sm" state="neutral" text="Expired" />;
  }
  if (job.status === 'completed') {
    return <Badge size="sm" state="success" text="Completed" />;
  }
  if (job.status === 'failed') {
    return <Badge size="sm" state="danger" text="Failed" />;
  }
  if (job.status === 'running') {
    return <Badge size="sm" state="info" text="Running" />;
  }
  return <Badge size="sm" state="warning" text="Queued" />;
}

export function ReportsPage() {
  const title = usePageTitle('Reports');
  const confirm = useConfirm();
  const { data, isLoading, refetch, isFetching } = useReportJobs(true);
  const deleteMutation = useDeleteReportJob();

  const jobs = data?.jobs ?? [];
  const showOwnerCol = data?.canViewAllTeamJobs ?? false;

  const handleDelete = async (job: ReportJobSummary) => {
    const ok = await confirm(
      <>
        Delete report <b>{job.fileName}</b>? Any stored artifact chunks will be
        removed immediately.
      </>,
      'Delete',
      { variant: 'danger' },
    );
    if (!ok) return;
    try {
      await deleteMutation.mutateAsync({ id: job.id });
      notifications.show({
        color: 'green',
        message: 'Report deleted',
      });
    } catch (err) {
      notifications.show({
        color: 'red',
        message:
          err instanceof Error ? err.message : 'Unable to delete report job',
      });
    }
  };

  return (
    <div
      data-testid="reports-page"
      style={{ display: 'flex', flexDirection: 'column', minHeight: '100%' }}
    >
      <Head>
        <title>{title}</title>
      </Head>
      <PageHeader title="Reports" />
      <Container maw={1200} w="100%" py="md">
        <Stack gap="md">
          <Group justify="space-between" align="center">
            <Text size="sm" style={{ color: 'var(--color-text-muted)' }}>
              {showOwnerCol
                ? 'Generated exports and scheduled report jobs across your team.'
                : 'Your generated data exports and background report jobs.'}
            </Text>
            <Tooltip label="Refresh reports">
              <ActionIcon
                variant="secondary"
                size="input-xs"
                aria-label="Refresh reports"
                data-testid="reports-refresh-button"
                onClick={() => void refetch()}
                loading={isFetching}
              >
                <IconRefresh size={14} />
              </ActionIcon>
            </Tooltip>
          </Group>

          {isLoading ? (
            <Group justify="center" py="xl">
              <Loader size="sm" />
            </Group>
          ) : jobs.length === 0 ? (
            <EmptyState
              icon={<IconFileAnalytics size={32} />}
              title="No reports yet"
              description="Large CSV, NDJSON, and dashboard ZIP exports appear here while running and remain available to download until expiration."
              variant="card"
            />
          ) : (
            <Paper
              withBorder
              p={0}
              style={{ overflowX: 'auto', borderColor: 'var(--color-border)' }}
            >
              <Table
                highlightOnHover
                verticalSpacing="xs"
                horizontalSpacing="sm"
              >
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>File</Table.Th>
                    <Table.Th>Source</Table.Th>
                    <Table.Th>Format</Table.Th>
                    <Table.Th>Status</Table.Th>
                    <Table.Th>Rows / size</Table.Th>
                    {showOwnerCol && <Table.Th>Owner</Table.Th>}
                    <Table.Th>Created</Table.Th>
                    <Table.Th ta="right">Actions</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {jobs.map(job => {
                    const isExpired =
                      job.status === 'expired' ||
                      Date.parse(job.expiresAt) <= NOW;
                    const canDownload =
                      job.status === 'completed' && !isExpired;
                    return (
                      <Table.Tr
                        key={job.id}
                        data-testid={`report-job-row-${job.id}`}
                      >
                        <Table.Td>
                          <Stack gap={2}>
                            <Text size="sm" fw={500}>
                              {job.fileName}
                            </Text>
                            {job.error && (
                              <Text size="xs" variant="danger">
                                {job.error}
                              </Text>
                            )}
                          </Stack>
                        </Table.Td>
                        <Table.Td>
                          <Text size="sm">{describeReportSource(job)}</Text>
                        </Table.Td>
                        <Table.Td>
                          <Badge
                            size="sm"
                            state="neutral"
                            text={job.type.toUpperCase()}
                          />
                        </Table.Td>
                        <Table.Td>
                          <Group gap={6} wrap="nowrap">
                            <StatusBadge job={job} />
                            {job.truncated && (
                              <Badge
                                size="sm"
                                state="warning"
                                text="Truncated"
                              />
                            )}
                          </Group>
                        </Table.Td>
                        <Table.Td>
                          <Text size="xs">
                            {job.type === 'pdf' || job.type === 'png'
                              ? formatBytes(
                                  job.sizeBytes || job.progress.bytesWritten,
                                )
                              : `${(
                                  job.rowCount || job.progress.rowsExported
                                ).toLocaleString()} rows · ${formatBytes(job.sizeBytes)}`}
                          </Text>
                        </Table.Td>
                        {showOwnerCol && (
                          <Table.Td>
                            <Text size="xs">
                              {job.ownerEmail || job.ownerName || job.ownerId}
                            </Text>
                          </Table.Td>
                        )}
                        <Table.Td>
                          <Text size="xs">
                            {new Date(job.createdAt).toLocaleString()}
                          </Text>
                        </Table.Td>
                        <Table.Td>
                          <Group gap={6} justify="flex-end" wrap="nowrap">
                            {canDownload && (
                              <Tooltip label="Download artifact">
                                <ActionIcon
                                  component="a"
                                  href={getReportDownloadUrl(job.id)}
                                  variant="secondary"
                                  size="sm"
                                  aria-label={`Download ${job.fileName}`}
                                  data-testid={`report-download-${job.id}`}
                                >
                                  <IconDownload size={14} />
                                </ActionIcon>
                              </Tooltip>
                            )}
                            <Tooltip label="Delete report">
                              <ActionIcon
                                variant="danger"
                                size="sm"
                                aria-label={`Delete ${job.fileName}`}
                                data-testid={`report-delete-${job.id}`}
                                onClick={() => void handleDelete(job)}
                              >
                                <IconTrash size={14} />
                              </ActionIcon>
                            </Tooltip>
                          </Group>
                        </Table.Td>
                      </Table.Tr>
                    );
                  })}
                </Table.Tbody>
              </Table>
            </Paper>
          )}
        </Stack>
      </Container>
    </div>
  );
}

ReportsPage.getLayout = withAppNav;

export default ReportsPage;
