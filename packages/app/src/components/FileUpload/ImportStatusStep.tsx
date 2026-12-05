import Link from 'next/link';
import type { UploadJobStatus } from '@couchbase-traces/common-utils/dist/fileUpload';
import {
  Alert,
  Button,
  Card,
  Code,
  Group,
  Progress,
  SimpleGrid,
  Stack,
  Text,
} from '@mantine/core';
import { IconDownload, IconExternalLink, IconPlus } from '@tabler/icons-react';

import { Badge, type BadgeState } from '@/components/Badge/Badge';
import {
  formatByteSize,
  getUploadErrorsCsvUrl,
  type UploadJobSummary,
  useCancelUploadJob,
  useUploadJob,
} from '@/fileUploadApi';
import { useConfirm } from '@/useConfirm';

export function statusBadgeState(status: UploadJobStatus): BadgeState {
  switch (status) {
    case 'completed':
      return 'success';
    case 'running':
      return 'info';
    case 'pending':
      return 'neutral';
    case 'cancelled':
      return 'warning';
    case 'failed':
      return 'danger';
  }
}

export interface ImportStatusStepProps {
  initialJob: UploadJobSummary;
  canCancel: boolean;
  onReset: () => void;
}

export function ImportStatusStep({
  initialJob,
  canCancel,
  onReset,
}: ImportStatusStepProps) {
  const confirm = useConfirm();
  const { data } = useUploadJob(initialJob._id);
  const cancelMutation = useCancelUploadJob();
  const job = data?.job ?? initialJob;

  const isActive = job.status === 'pending' || job.status === 'running';
  const progressPct =
    job.status === 'completed'
      ? 100
      : job.fileBytes > 0
        ? Math.min(99, Math.round((job.bytesProcessed / job.fileBytes) * 100))
        : 0;

  const handleCancel = async () => {
    const ok = await confirm(
      <>
        Cancel the running import of <b>{job.fileName}</b>? Rows already written
        to <b>{job.targetSourceName}</b> will remain in the source.
      </>,
      'Cancel import',
      { variant: 'danger' },
    );
    if (ok) {
      await cancelMutation.mutateAsync(job._id);
    }
  };

  return (
    <Card withBorder p="lg" radius="sm" data-testid="upload-import-status-step">
      <Stack gap="md">
        <Group justify="space-between" wrap="wrap">
          <Group gap="xs">
            <Text fw={600} size="sm">
              {job.fileName}
            </Text>
            <Badge
              size="sm"
              state={statusBadgeState(job.status)}
              text={job.status}
              data-testid="upload-job-status-badge"
            />
          </Group>
          <Text size="xs" style={{ color: 'var(--color-text-muted)' }}>
            Target source: <Code>{job.targetSourceName}</Code>
          </Text>
        </Group>

        <Progress
          value={progressPct}
          animated={isActive}
          data-testid="upload-job-progress-bar"
        />

        <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="sm">
          <Card withBorder p="sm" radius="sm">
            <Text size="xs" style={{ color: 'var(--color-text-muted)' }}>
              Bytes processed
            </Text>
            <Text fw={600} size="sm">
              {formatByteSize(job.bytesProcessed)} /{' '}
              {formatByteSize(job.fileBytes)}
            </Text>
          </Card>
          <Card withBorder p="sm" radius="sm">
            <Text size="xs" style={{ color: 'var(--color-text-muted)' }}>
              Rows read
            </Text>
            <Text fw={600} size="sm" data-testid="upload-rows-read">
              {job.rowsRead.toLocaleString()}
            </Text>
          </Card>
          <Card withBorder p="sm" radius="sm">
            <Text size="xs" style={{ color: 'var(--color-text-muted)' }}>
              Rows written
            </Text>
            <Text fw={600} size="sm" data-testid="upload-rows-written">
              {job.rowsWritten.toLocaleString()}
            </Text>
          </Card>
          <Card withBorder p="sm" radius="sm">
            <Text size="xs" style={{ color: 'var(--color-text-muted)' }}>
              Rows failed
            </Text>
            <Text fw={600} size="sm" data-testid="upload-rows-failed">
              {job.rowsFailed.toLocaleString()}
            </Text>
          </Card>
        </SimpleGrid>

        {job.fatalError && (
          <Alert variant="danger" title="Import failed">
            {job.fatalError}
          </Alert>
        )}

        {job.status === 'completed' && (
          <Alert variant="success" title="Import complete">
            Imported {job.rowsWritten.toLocaleString()} row(s) into{' '}
            <b>{job.targetSourceName}</b>.
          </Alert>
        )}

        {job.errorSample.length > 0 && (
          <Alert variant="warning" title="Sample row errors">
            <Stack gap={4}>
              {job.errorSample.slice(0, 5).map(err => (
                <Text key={`${err.line}-${err.message}`} size="xs">
                  Line {err.line}: {err.message}
                </Text>
              ))}
            </Stack>
          </Alert>
        )}

        <Group justify="space-between" wrap="wrap" pt="xs">
          <Group gap="xs">
            {isActive && canCancel && (
              <Button
                variant="danger"
                size="xs"
                loading={cancelMutation.isPending}
                onClick={() => {
                  void handleCancel();
                }}
                data-testid="upload-cancel-job-btn"
              >
                Cancel import
              </Button>
            )}
            {job.rowsFailed > 0 && (
              <Button
                component="a"
                href={getUploadErrorsCsvUrl(job._id)}
                variant="secondary"
                size="xs"
                leftSection={<IconDownload size={14} />}
                data-testid="upload-download-errors-btn"
              >
                Download error report (CSV)
              </Button>
            )}
          </Group>

          <Group gap="xs">
            {!isActive && (
              <Button
                variant="secondary"
                size="xs"
                leftSection={<IconPlus size={14} />}
                onClick={onReset}
                data-testid="upload-another-file-btn"
              >
                Upload another file
              </Button>
            )}
            {(job.status === 'completed' || job.rowsWritten > 0) && (
              <Button
                component={Link}
                href={`/search?source=${encodeURIComponent(job.targetSourceId)}`}
                variant="primary"
                size="xs"
                leftSection={<IconExternalLink size={14} />}
                data-testid="upload-open-in-search-btn"
              >
                Open in search
              </Button>
            )}
          </Group>
        </Group>
      </Stack>
    </Card>
  );
}
