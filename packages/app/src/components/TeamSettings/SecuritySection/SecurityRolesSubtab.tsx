import { useState } from 'react';
import type {
  CreateRoleBody,
  RoleApiResponse,
} from '@couchbase-traces/common-utils/dist/rbac';
import { Button, Card, Group, Table, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconCopy, IconPlus, IconShield } from '@tabler/icons-react';

import { Badge } from '@/components/Badge/Badge';
import EmptyState from '@/components/EmptyState';
import { readTeamErrorMessage } from '@/components/TeamSettings/TeamsManagementSection';
import { useConfirm } from '@/useConfirm';
import {
  useCreateRole,
  useDeleteRole,
  useSecurityRoles,
  useUpdateRole,
} from '@/usePrivileges';

import { RoleEditorModal, type RoleModalState } from './RoleEditorModal';

export function SecurityRolesSubtab({ active }: { active: boolean }) {
  const confirm = useConfirm();
  const { data, isLoading } = useSecurityRoles(active);
  const createRole = useCreateRole();
  const updateRole = useUpdateRole();
  const deleteRole = useDeleteRole();

  const [modalState, setModalState] = useState<RoleModalState>({
    mode: 'closed',
  });

  const roles = data?.data ?? [];

  const handleSave = (body: CreateRoleBody, existingId?: string) => {
    if (existingId) {
      updateRole.mutate(
        { id: existingId, body },
        {
          onSuccess: () => {
            setModalState({ mode: 'closed' });
            notifications.show({
              color: 'green',
              message: `Updated role "${body.name}"`,
            });
          },
          onError: async err => {
            notifications.show({
              color: 'red',
              message: await readTeamErrorMessage(err, 'Failed to update role'),
            });
          },
        },
      );
      return;
    }

    createRole.mutate(body, {
      onSuccess: () => {
        setModalState({ mode: 'closed' });
        notifications.show({
          color: 'green',
          message: `Created role "${body.name}"`,
        });
      },
      onError: async err => {
        notifications.show({
          color: 'red',
          message: await readTeamErrorMessage(err, 'Failed to create role'),
        });
      },
    });
  };

  const handleDelete = async (role: RoleApiResponse) => {
    const ok = await confirm(
      <>
        Delete custom role <b>{role.name}</b>? Teams and members assigned this
        role will have it removed automatically.
      </>,
      'Delete',
      { variant: 'danger' },
    );
    if (!ok) return;

    deleteRole.mutate(
      { id: role.id },
      {
        onSuccess: () => {
          notifications.show({
            color: 'green',
            message: `Deleted role "${role.name}"`,
          });
        },
        onError: async err => {
          notifications.show({
            color: 'red',
            message: await readTeamErrorMessage(err, 'Failed to delete role'),
          });
        },
      },
    );
  };

  return (
    <Card data-testid="security-roles-section">
      <Card.Section withBorder py="sm" px="lg">
        <Group align="center" justify="space-between">
          <Text size="sm">
            Built-in roles are read-only; clone any role to customize feature
            and data source privileges
          </Text>
          <Button
            data-testid="create-role-button"
            variant="primary"
            leftSection={<IconPlus size={16} />}
            onClick={() => setModalState({ mode: 'create' })}
          >
            Create role
          </Button>
        </Group>
      </Card.Section>
      <Card.Section>
        {!isLoading && roles.length === 0 ? (
          <EmptyState
            icon={<IconShield size={32} />}
            title="No roles found"
            description="Create a custom role to tailor feature and data source access."
          />
        ) : (
          <Table horizontalSpacing="lg" verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Role</Table.Th>
                <Table.Th>Description</Table.Th>
                <Table.Th>Type</Table.Th>
                <Table.Th style={{ textAlign: 'right' }}>Actions</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {roles.map(role => (
                <Table.Tr key={role.id} data-testid={`role-row-${role.id}`}>
                  <Table.Td>
                    <Text size="sm" fw={600}>
                      {role.name}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm" c="dimmed">
                      {role.description || '—'}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Group gap={6} wrap="nowrap">
                      <Badge
                        size="sm"
                        text={role.builtIn ? 'Built-in' : 'Custom'}
                        state={role.builtIn ? 'info' : 'neutral'}
                      />
                      {role.sourceGrants.some(
                        g => g.rowFilter != null || g.fieldGrant != null,
                      ) && <Badge size="sm" text="RLS / FLS" state="warning" />}
                    </Group>
                  </Table.Td>
                  <Table.Td style={{ textAlign: 'right' }}>
                    <Group justify="flex-end" gap="xs">
                      {role.builtIn ? (
                        <Button
                          size="compact-sm"
                          variant="secondary"
                          onClick={() => setModalState({ mode: 'view', role })}
                        >
                          View
                        </Button>
                      ) : (
                        <Button
                          data-testid={`edit-role-${role.id}`}
                          size="compact-sm"
                          variant="secondary"
                          onClick={() => setModalState({ mode: 'edit', role })}
                        >
                          Edit
                        </Button>
                      )}
                      <Button
                        data-testid={`clone-role-${role.id}`}
                        size="compact-sm"
                        variant="secondary"
                        leftSection={<IconCopy size={13} />}
                        onClick={() =>
                          setModalState({ mode: 'create', seed: role })
                        }
                      >
                        Clone
                      </Button>
                      {!role.builtIn && (
                        <Button
                          data-testid={`delete-role-${role.id}`}
                          size="compact-sm"
                          variant="danger"
                          onClick={() => handleDelete(role)}
                        >
                          Delete
                        </Button>
                      )}
                    </Group>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
      </Card.Section>

      <RoleEditorModal
        state={modalState}
        isSaving={createRole.isPending || updateRole.isPending}
        onClose={() => setModalState({ mode: 'closed' })}
        onSave={handleSave}
      />
    </Card>
  );
}
