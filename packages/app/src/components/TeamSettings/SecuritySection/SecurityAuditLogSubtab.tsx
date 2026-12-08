import { useState } from 'react';
import { AuditOutcomeSchema } from '@couchbase-traces/common-utils/dist/rbac';
import {
  Button,
  Card,
  Code,
  Group,
  Select,
  Table,
  Text,
  TextInput,
} from '@mantine/core';
import { IconClipboardList } from '@tabler/icons-react';

import { Badge } from '@/components/Badge/Badge';
import EmptyState from '@/components/EmptyState';
import { useFormatTime } from '@/useFormatTime';
import { useSecurityAuditLogs } from '@/usePrivileges';

const OUTCOME_OPTIONS = [
  { value: '', label: 'All outcomes' },
  { value: 'allow', label: 'Allow' },
  { value: 'deny', label: 'Deny' },
  { value: 'error', label: 'Error' },
];

export function SecurityAuditLogSubtab({ active }: { active: boolean }) {
  const formatTime = useFormatTime();
  const [actionFilter, setActionFilter] = useState('');
  const [actorFilter, setActorFilter] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState<string>('');

  const parsedOutcome = outcomeFilter
    ? AuditOutcomeSchema.parse(outcomeFilter)
    : undefined;

  const { data, isLoading, hasNextPage, isFetchingNextPage, fetchNextPage } =
    useSecurityAuditLogs(
      {
        action: actionFilter.trim() || undefined,
        actorEmail: actorFilter.trim() || undefined,
        outcome: parsedOutcome,
        limit: 50,
      },
      active,
    );

  const entries = data?.pages.flatMap(p => p.data) ?? [];

  return (
    <Card data-testid="security-audit-log-section">
      <Card.Section withBorder py="sm" px="lg">
        <Group gap="sm">
          <TextInput
            placeholder="Filter by action (e.g. role.create)"
            size="xs"
            style={{ flex: 1 }}
            value={actionFilter}
            onChange={e => setActionFilter(e.currentTarget.value)}
          />
          <TextInput
            placeholder="Filter by actor email"
            size="xs"
            style={{ flex: 1 }}
            value={actorFilter}
            onChange={e => setActorFilter(e.currentTarget.value)}
          />
          <Select
            size="xs"
            w={160}
            data={OUTCOME_OPTIONS}
            value={outcomeFilter}
            onChange={v => setOutcomeFilter(v ?? '')}
          />
        </Group>
      </Card.Section>
      <Card.Section>
        {!isLoading && entries.length === 0 ? (
          <EmptyState
            icon={<IconClipboardList size={32} />}
            title="No audit events found"
            description="Security actions such as logins, role changes, and key rotations appear here."
          />
        ) : (
          <Table horizontalSpacing="md" verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Timestamp</Table.Th>
                <Table.Th>Actor</Table.Th>
                <Table.Th>Action</Table.Th>
                <Table.Th>Outcome</Table.Th>
                <Table.Th>Target</Table.Th>
                <Table.Th>Details</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {entries.map(entry => (
                <Table.Tr key={entry.id}>
                  <Table.Td>
                    <Text size="xs">
                      {formatTime(new Date(entry.timestamp).toISOString(), {
                        format: 'withYear',
                      })}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Text size="xs">
                      {entry.actorEmail ?? entry.actorId ?? entry.actorType}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Code>{entry.action}</Code>
                  </Table.Td>
                  <Table.Td>
                    <Badge
                      size="sm"
                      text={entry.outcome}
                      state={
                        entry.outcome === 'allow'
                          ? 'success'
                          : entry.outcome === 'deny'
                            ? 'warning'
                            : 'danger'
                      }
                    />
                  </Table.Td>
                  <Table.Td>
                    <Text size="xs" c="dimmed">
                      {entry.targetType
                        ? `${entry.targetType}${entry.targetId ? `:${entry.targetId}` : ''}`
                        : '—'}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    {Object.keys(entry.details).length > 0 ? (
                      <Code>{JSON.stringify(entry.details)}</Code>
                    ) : (
                      <Text size="xs" c="dimmed">
                        —
                      </Text>
                    )}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
        {hasNextPage && (
          <Group justify="center" p="sm">
            <Button
              variant="secondary"
              size="xs"
              loading={isFetchingNextPage}
              onClick={() => void fetchNextPage()}
              data-testid="security-audit-log-load-more"
            >
              Load more
            </Button>
          </Group>
        )}
      </Card.Section>
    </Card>
  );
}
