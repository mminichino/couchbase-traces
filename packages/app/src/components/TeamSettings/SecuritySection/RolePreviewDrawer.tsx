import { useMemo, useState } from 'react';
import type { SourceGrant } from '@couchbase-traces/common-utils/dist/rbac';
import type { TSource } from '@couchbase-traces/common-utils/dist/types';
import {
  Alert,
  Button,
  Code,
  Collapse,
  Drawer,
  Group,
  ScrollArea,
  Select,
  Stack,
  Table,
  Text,
  Textarea,
  TextInput,
} from '@mantine/core';
import { IconDatabaseSearch, IconPlayerPlay } from '@tabler/icons-react';

import { Badge } from '@/components/Badge/Badge';
import { CopySnippet } from '@/components/CollectorOnboarding/CopySnippet';
import EmptyState from '@/components/EmptyState';
import { readTeamErrorMessage } from '@/components/TeamSettings/TeamsManagementSection';
import { usePreviewRole } from '@/usePrivileges';

import { parsePrincipalAttributesText } from './grantDraft';

function formatCellValue(value: unknown): string {
  if (value == null) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function RolePreviewDrawer({
  opened,
  initialSourceId,
  sourceGrants,
  sources,
  onClose,
}: {
  opened: boolean;
  initialSourceId?: string;
  sourceGrants: SourceGrant[];
  sources: readonly TSource[];
  onClose: () => void;
}) {
  const previewableSources = sources;
  const [sourceIdOverride, setSourceIdOverride] = useState<string | null>(null);
  const selectedSourceId =
    sourceIdOverride ?? initialSourceId ?? previewableSources[0]?.id ?? '';
  const [simEmail, setSimEmail] = useState('');
  const [simName, setSimName] = useState('');
  const [simTeams, setSimTeams] = useState('');
  const [simAttributesText, setSimAttributesText] = useState('');
  const [showPrincipalOverrides, setShowPrincipalOverrides] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);

  const previewMutation = usePreviewRole();

  const handleClose = () => {
    setSourceIdOverride(null);
    onClose();
  };

  const handleRunPreview = () => {
    if (!selectedSourceId) return;
    setRequestError(null);
    const parsedAttrs = parsePrincipalAttributesText(simAttributesText);
    const teams = simTeams
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);

    const hasOverride =
      Boolean(simEmail.trim()) ||
      Boolean(simName.trim()) ||
      teams.length > 0 ||
      Object.keys(parsedAttrs).length > 0;

    previewMutation.mutate(
      {
        sourceId: selectedSourceId,
        sourceGrants,
        dryRun: false,
        limit: 5,
        ...(hasOverride
          ? {
              previewPrincipal: {
                ...(simEmail.trim() ? { email: simEmail.trim() } : {}),
                ...(simName.trim() ? { name: simName.trim() } : {}),
                ...(teams.length > 0 ? { teams } : {}),
                ...(Object.keys(parsedAttrs).length > 0
                  ? { attributes: parsedAttrs }
                  : {}),
              },
            }
          : {}),
      },
      {
        onError: async err => {
          setRequestError(await readTeamErrorMessage(err, 'Preview failed'));
        },
      },
    );
  };

  const result = previewMutation.data?.data;
  const sampleRows = useMemo(
    () => result?.sampleRows ?? [],
    [result?.sampleRows],
  );
  const sampleColumns = useMemo(() => {
    const keys = new Set<string>();
    for (const row of sampleRows) {
      for (const k of Object.keys(row)) {
        keys.add(k);
      }
    }
    return [...keys];
  }, [sampleRows]);
  const keyedSampleRows = useMemo(() => {
    const seen = new Map<string, number>();
    return sampleRows.map(row => {
      const fingerprint = JSON.stringify(row);
      const count = (seen.get(fingerprint) ?? 0) + 1;
      seen.set(fingerprint, count);
      return { key: `${fingerprint}#${count}`, row };
    });
  }, [sampleRows]);

  return (
    <Drawer
      opened={opened}
      onClose={handleClose}
      position="right"
      size="xl"
      title="Preview source access"
      scrollAreaComponent={ScrollArea.Autosize}
    >
      <Stack gap="md" data-testid="role-preview-drawer">
        <Group align="flex-end" gap="sm" wrap="nowrap">
          <Select
            style={{ flex: 1 }}
            data-testid="role-preview-source-select"
            label="Data source"
            placeholder="Select a source"
            value={selectedSourceId || null}
            onChange={val => setSourceIdOverride(val ?? '')}
            data={previewableSources.map(s => ({
              value: s.id,
              label: `${s.name} (${s.kind})`,
            }))}
          />
          <Button
            data-testid="run-role-preview-button"
            variant="primary"
            disabled={!selectedSourceId || sourceGrants.length === 0}
            loading={previewMutation.isPending}
            leftSection={<IconPlayerPlay size={14} />}
            onClick={handleRunPreview}
          >
            Run preview
          </Button>
        </Group>

        <Group>
          <Button
            size="compact-xs"
            variant="subtle"
            onClick={() => setShowPrincipalOverrides(v => !v)}
          >
            {showPrincipalOverrides
              ? 'Hide simulated user attributes'
              : 'Simulate user attributes for {{user.*}} templates'}
          </Button>
        </Group>

        <Collapse expanded={showPrincipalOverrides}>
          <Stack gap="xs">
            <Group grow gap="xs">
              <TextInput
                label="User email"
                placeholder="alice@example.com"
                value={simEmail}
                onChange={e => setSimEmail(e.currentTarget.value)}
              />
              <TextInput
                label="User name"
                placeholder="Alice"
                value={simName}
                onChange={e => setSimName(e.currentTarget.value)}
              />
            </Group>
            <TextInput
              label="Member team IDs (comma-separated)"
              placeholder="team-eng, team-sre"
              value={simTeams}
              onChange={e => setSimTeams(e.currentTarget.value)}
            />
            <Textarea
              label="Custom attributes (one key=value per line)"
              placeholder={'dept=checkout\nregion=us-east,eu-west'}
              rows={2}
              value={simAttributesText}
              onChange={e => setSimAttributesText(e.currentTarget.value)}
            />
          </Stack>
        </Collapse>

        {requestError && (
          <Alert variant="danger" title="Preview error">
            {requestError}
          </Alert>
        )}

        {result && !result.valid && (
          <Alert
            variant="danger"
            title="Access denied or invalid filter"
            data-testid="role-preview-error"
          >
            {result.error ?? 'Preview validation failed.'}
          </Alert>
        )}

        {result && result.valid && (
          <Stack gap="md" data-testid="role-preview-results">
            <Group gap="xs">
              <Badge
                size="sm"
                state={result.unrestrictedRows ? 'neutral' : 'info'}
                text={
                  result.unrestrictedRows
                    ? 'Unrestricted rows'
                    : 'Row filter active'
                }
              />
              <Badge
                size="sm"
                state={result.unrestrictedFields ? 'neutral' : 'info'}
                text={
                  result.unrestrictedFields
                    ? 'Unrestricted fields'
                    : 'Field grant active'
                }
              />
            </Group>

            {result.visibleColumns && result.visibleColumns.length > 0 && (
              <Stack gap={4}>
                <Text size="sm" fw={500}>
                  Visible columns ({result.visibleColumns.length})
                </Text>
                <Group gap={6}>
                  {result.visibleColumns.map(col => (
                    <Code key={col}>{col}</Code>
                  ))}
                </Group>
              </Stack>
            )}

            {result.alwaysAllowedFields &&
              result.alwaysAllowedFields.length > 0 && (
                <Stack gap={4}>
                  <Text size="xs" c="dimmed">
                    Structural correlation columns:{' '}
                    {result.alwaysAllowedFields.join(', ')}
                  </Text>
                </Stack>
              )}

            {result.renderedSql && (
              <CopySnippet
                label="Rendered SQL++ statement"
                snippet={result.renderedSql}
              />
            )}

            <Stack gap="xs">
              <Text size="sm" fw={500}>
                Sample rows (last 24 hours, max 5)
              </Text>
              {sampleRows.length === 0 ? (
                <EmptyState
                  variant="card"
                  fullWidth
                  icon={<IconDatabaseSearch size={28} />}
                  title="No matching rows in sample window"
                  description="The query succeeded, and zero documents matched the filter in the last 24 hours."
                />
              ) : (
                <ScrollArea>
                  <Table striped highlightOnHover withTableBorder>
                    <Table.Thead>
                      <Table.Tr>
                        {sampleColumns.map(col => (
                          <Table.Th key={col}>{col}</Table.Th>
                        ))}
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {keyedSampleRows.map(({ key, row }) => (
                        <Table.Tr key={key}>
                          {sampleColumns.map(col => (
                            <Table.Td key={col}>
                              <Code>{formatCellValue(row[col])}</Code>
                            </Table.Td>
                          ))}
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                </ScrollArea>
              )}
            </Stack>
          </Stack>
        )}
      </Stack>
    </Drawer>
  );
}
