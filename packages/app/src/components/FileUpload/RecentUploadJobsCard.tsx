import Link from 'next/link';
import {
  Anchor,
  Button,
  Card,
  Group,
  ScrollArea,
  Stack,
  Table,
  Text,
} from '@mantine/core';
import { IconDownload, IconExternalLink } from '@tabler/icons-react';

import { Badge } from '@/components/Badge/Badge';
import {
  formatByteSize,
  getUploadErrorsCsvUrl,
  type UploadJobSummary,
} from '@/fileUploadApi';

import { statusBadgeState } from './ImportStatusStep';

export interface RecentUploadJobsCardProps {
  jobs: UploadJobSummary[];
  onInspectJob: (job: UploadJobSummary) => void;
}

export function RecentUploadJobsCard({
  jobs,
  onInspectJob,
}: RecentUploadJobsCardProps) {
  if (jobs.length === 0) return null;

  return (
    <Card withBorder p="md" radius="sm" data-testid="upload-recent-jobs-card">
      <Stack gap="sm">
        <Text fw={600} size="sm">
          Recent import jobs
        </Text>
        <ScrollArea>
          <Table striped highlightOnHover withTableBorder>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>File</Table.Th>
                <Table.Th>Target source</Table.Th>
                <Table.Th>Status</Table.Th>
                <Table.Th>Written / failed</Table.Th>
                <Table.Th>Size</Table.Th>
                <Table.Th>Actions</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {jobs.map(job => (
                <Table.Tr key={job._id}>
                  <Table.Td>
                    <Button
                      variant="link"
                      size="compact-xs"
                      onClick={() => onInspectJob(job)}
                    >
                      {job.fileName}
                    </Button>
                  </Table.Td>
                  <Table.Td>
                    <Text size="xs">{job.targetSourceName}</Text>
                  </Table.Td>
                  <Table.Td>
                    <Badge
                      size="sm"
                      state={statusBadgeState(job.status)}
                      text={job.status}
                    />
                  </Table.Td>
                  <Table.Td>
                    <Text size="xs">
                      {job.rowsWritten.toLocaleString()} /{' '}
                      {job.rowsFailed.toLocaleString()}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Text size="xs">{formatByteSize(job.fileBytes)}</Text>
                  </Table.Td>
                  <Table.Td>
                    <Group gap="xs">
                      {job.rowsFailed > 0 && (
                        <Anchor href={getUploadErrorsCsvUrl(job._id)} size="xs">
                          <Group gap={4}>
                            <IconDownload size={12} />
                            <span>Errors CSV</span>
                          </Group>
                        </Anchor>
                      )}
                      {job.rowsWritten > 0 && (
                        <Anchor
                          component={Link}
                          href={`/search?source=${encodeURIComponent(job.targetSourceId)}`}
                          size="xs"
                        >
                          <Group gap={4}>
                            <IconExternalLink size={12} />
                            <span>Search</span>
                          </Group>
                        </Anchor>
                      )}
                    </Group>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </ScrollArea>
      </Stack>
    </Card>
  );
}
