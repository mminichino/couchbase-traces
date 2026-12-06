import { useState } from 'react';
import type { GroupMappingRule } from '@couchbase-traces/common-utils/dist/sso';
import {
  ActionIcon,
  Button,
  Group,
  MultiSelect,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
} from '@mantine/core';
import { IconPlus, IconTrash } from '@tabler/icons-react';

type OptionItem = { value: string; label: string };

type SsoGroupMappingsEditorProps = {
  rules: GroupMappingRule[];
  onChange: (next: GroupMappingRule[]) => void;
  teamOptions: OptionItem[];
  roleOptions: OptionItem[];
};

const MATCH_TYPE_OPTIONS: OptionItem[] = [
  { value: 'exact', label: 'Exact match' },
  { value: 'glob', label: 'Glob (*)' },
  { value: 'regex', label: 'Regex' },
];

let rowCounter = 0;
function nextRowKey(): string {
  rowCounter += 1;
  return `sso-rule-${rowCounter}`;
}

export function SsoGroupMappingsEditor({
  rules,
  onChange,
  teamOptions,
  roleOptions,
}: SsoGroupMappingsEditorProps) {
  const [rowKeys, setRowKeys] = useState<string[]>(() =>
    rules.map(() => nextRowKey()),
  );

  const handleAddRule = () => {
    const defaultTeamId = teamOptions[0]?.value ?? '';
    setRowKeys(prev => [...prev, nextRowKey()]);
    onChange([
      ...rules,
      {
        matchType: 'exact',
        groupPattern: '',
        teamId: defaultTeamId,
        roleIds: ['viewer'],
      },
    ]);
  };

  const updateRule = (idx: number, patch: Partial<GroupMappingRule>) => {
    onChange(rules.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };

  const removeRule = (idx: number) => {
    setRowKeys(prev => prev.filter((_, i) => i !== idx));
    onChange(rules.filter((_, i) => i !== idx));
  };

  return (
    <Stack gap="sm">
      <Group justify="space-between" align="center">
        <div>
          <Text size="sm" fw={600}>
            IdP group to team mappings
          </Text>
          <Text size="xs" c="dimmed">
            Reconciled on every single sign-on login. Only memberships created
            by this provider are added, updated, or removed.
          </Text>
        </div>
        <Button
          data-testid="sso-add-group-mapping-button"
          size="compact-sm"
          variant="secondary"
          leftSection={<IconPlus size={14} />}
          disabled={teamOptions.length === 0}
          onClick={handleAddRule}
        >
          Add mapping rule
        </Button>
      </Group>

      {rules.length === 0 ? (
        <Text size="xs" c="dimmed">
          No group mapping rules configured yet. Add a rule above or configure a
          fallback default team on the Claims tab.
        </Text>
      ) : (
        <Table horizontalSpacing="xs" verticalSpacing="xs">
          <Table.Thead>
            <Table.Tr>
              <Table.Th style={{ width: 130 }}>Match type</Table.Th>
              <Table.Th>IdP group pattern</Table.Th>
              <Table.Th style={{ width: 170 }}>Target team</Table.Th>
              <Table.Th style={{ width: 190 }}>Roles</Table.Th>
              <Table.Th style={{ width: 42 }} />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rules.map((rule, idx) => (
              <Table.Tr
                key={
                  rowKeys[idx] ?? `fallback-${rule.teamId}-${rule.groupPattern}`
                }
              >
                <Table.Td>
                  <Select
                    size="xs"
                    data={MATCH_TYPE_OPTIONS}
                    value={rule.matchType}
                    onChange={val => {
                      if (
                        val === 'exact' ||
                        val === 'glob' ||
                        val === 'regex'
                      ) {
                        updateRule(idx, { matchType: val });
                      }
                    }}
                  />
                </Table.Td>
                <Table.Td>
                  <TextInput
                    data-testid={`sso-group-pattern-${idx}`}
                    size="xs"
                    placeholder={
                      rule.matchType === 'glob'
                        ? 'eng-*'
                        : rule.matchType === 'regex'
                          ? '^sre-(prod|stage)$'
                          : 'sre-admins'
                    }
                    value={rule.groupPattern}
                    onChange={e =>
                      updateRule(idx, { groupPattern: e.currentTarget.value })
                    }
                  />
                </Table.Td>
                <Table.Td>
                  <Select
                    size="xs"
                    data={teamOptions}
                    value={rule.teamId}
                    onChange={val => val && updateRule(idx, { teamId: val })}
                  />
                </Table.Td>
                <Table.Td>
                  <MultiSelect
                    size="xs"
                    data={roleOptions}
                    value={rule.roleIds}
                    onChange={vals => updateRule(idx, { roleIds: vals })}
                  />
                </Table.Td>
                <Table.Td>
                  <ActionIcon
                    variant="danger"
                    size="sm"
                    aria-label="Remove mapping rule"
                    onClick={() => removeRule(idx)}
                  >
                    <IconTrash size={14} />
                  </ActionIcon>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
    </Stack>
  );
}
