import { useState } from 'react';
import type { SecurityUserApi } from '@couchbase-traces/common-utils/dist/rbac';
import {
  Button,
  Card,
  Checkbox,
  Group,
  Modal,
  MultiSelect,
  PasswordInput,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconPlus, IconUsers } from '@tabler/icons-react';

import api from '@/api';
import { Badge } from '@/components/Badge/Badge';
import EmptyState from '@/components/EmptyState';
import { AdminTeamNote } from '@/components/TeamSettings/AdminTeamNote';
import { readTeamErrorMessage } from '@/components/TeamSettings/TeamsManagementSection';
import { useSecurityTeams } from '@/teamSwitcher';
import { useConfirm } from '@/useConfirm';
import {
  useCreateSecurityUser,
  useDeleteSecurityUser,
  useResetSecurityUserPassword,
  useSecurityAdminUsers,
  useSecurityRoles,
  useUpdateSecurityUser,
} from '@/usePrivileges';

export function toIdNameOptions(
  items: ReadonlyArray<{ id: string; name: string }> | undefined,
): Array<{ value: string; label: string }> {
  return (items ?? []).map(item => ({ value: item.id, label: item.name }));
}

export function SecurityUsersSubtab({ active }: { active: boolean }) {
  const confirm = useConfirm();
  const { data: meData } = api.useMe();
  const { data: usersResp, isLoading } = useSecurityAdminUsers(active);
  const { data: teamsResp } = useSecurityTeams(active);
  const { data: rolesResp } = useSecurityRoles(active);

  const createUser = useCreateSecurityUser();
  const updateUser = useUpdateSecurityUser();
  const resetPassword = useResetSecurityUserPassword();
  const deleteUser = useDeleteSecurityUser();

  const [createOpen, setCreateOpen] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [newName, setNewName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newTeamId, setNewTeamId] = useState<string | null>(null);
  const [newRoleIds, setNewRoleIds] = useState<string[]>(['editor']);
  const [newIsSuperuser, setNewIsSuperuser] = useState(false);

  const [resetTarget, setResetTarget] = useState<SecurityUserApi | null>(null);
  const [resetPwd, setResetPwd] = useState('');

  const users = usersResp?.data ?? [];
  const teamOptions = toIdNameOptions(teamsResp?.data);
  const roleOptions = toIdNameOptions(rolesResp?.data);

  const handleCreate = () => {
    const targetTeam = newTeamId ?? teamOptions[0]?.value;
    if (!targetTeam) return;
    createUser.mutate(
      {
        email: newEmail.trim(),
        name: newName.trim() || undefined,
        password: newPassword,
        isSuperuser: newIsSuperuser,
        memberships: [{ teamId: targetTeam, roleIds: newRoleIds }],
      },
      {
        onSuccess: res => {
          setCreateOpen(false);
          setNewEmail('');
          setNewName('');
          setNewPassword('');
          setNewRoleIds(['editor']);
          setNewIsSuperuser(false);
          notifications.show({
            color: 'green',
            message: `Created user "${res.data.email}"`,
          });
        },
        onError: async err => {
          notifications.show({
            color: 'red',
            message: await readTeamErrorMessage(err, 'Failed to create user'),
          });
        },
      },
    );
  };

  const handleToggleDisable = (user: SecurityUserApi) => {
    updateUser.mutate(
      { id: user.id, body: { isDisabled: !user.isDisabled } },
      {
        onSuccess: () => {
          notifications.show({
            color: 'green',
            message: user.isDisabled
              ? `Enabled "${user.email}"`
              : `Disabled "${user.email}"`,
          });
        },
        onError: async err => {
          notifications.show({
            color: 'red',
            message: await readTeamErrorMessage(err, 'Failed to update user'),
          });
        },
      },
    );
  };

  const handleDelete = async (user: SecurityUserApi) => {
    const ok = await confirm(
      <>
        Permanently delete user <b>{user.email}</b>? This cannot be undone.
      </>,
      'Delete',
      { variant: 'danger' },
    );
    if (!ok) return;
    deleteUser.mutate(
      { id: user.id },
      {
        onSuccess: () =>
          notifications.show({
            color: 'green',
            message: `Deleted user "${user.email}"`,
          }),
        onError: async err =>
          notifications.show({
            color: 'red',
            message: await readTeamErrorMessage(err, 'Failed to delete user'),
          }),
      },
    );
  };

  const handleResetPassword = () => {
    if (!resetTarget) return;
    resetPassword.mutate(
      { id: resetTarget.id, password: resetPwd },
      {
        onSuccess: () => {
          setResetTarget(null);
          setResetPwd('');
          notifications.show({
            color: 'green',
            message: `Password reset for "${resetTarget.email}"`,
          });
        },
        onError: async err =>
          notifications.show({
            color: 'red',
            message: await readTeamErrorMessage(
              err,
              'Failed to reset password',
            ),
          }),
      },
    );
  };

  return (
    <Card data-testid="security-users-section">
      <Card.Section withBorder py="sm" px="lg">
        <Group align="center" justify="space-between">
          <Stack gap={2}>
            <Text size="sm">Manage user accounts, status, and memberships</Text>
            <AdminTeamNote testId="security-users-admin-team-note" />
          </Stack>
          <Button
            data-testid="create-security-user-button"
            variant="primary"
            leftSection={<IconPlus size={16} />}
            onClick={() => setCreateOpen(true)}
          >
            Create user
          </Button>
        </Group>
      </Card.Section>
      <Card.Section>
        {!isLoading && users.length === 0 ? (
          <EmptyState
            icon={<IconUsers size={32} />}
            title="No users found"
            description="Create a user account to grant team access."
          />
        ) : (
          <Table horizontalSpacing="lg" verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>User</Table.Th>
                <Table.Th>Memberships</Table.Th>
                <Table.Th>Status</Table.Th>
                <Table.Th style={{ textAlign: 'right' }}>Actions</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {users.map(u => {
                const isSelf = u.id === meData?.id;
                return (
                  <Table.Tr
                    key={u.id}
                    data-testid={`security-user-row-${u.id}`}
                  >
                    <Table.Td>
                      <Group gap="xs">
                        <Text size="sm" fw={600}>
                          {u.name || u.email}
                        </Text>
                        {isSelf && <Badge size="sm" text="You" state="info" />}
                        {u.isSuperuser && (
                          <Badge size="sm" text="Superuser" state="info" />
                        )}
                        {(u.identities ?? []).map(ident => (
                          <Badge
                            key={`${ident.providerId}:${ident.subject}`}
                            size="sm"
                            text={`SSO: ${ident.providerName}`}
                            state="info"
                          />
                        ))}
                      </Group>
                      <Text size="xs" c="dimmed">
                        {u.email}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Group gap={4}>
                        {u.memberships.map(m => {
                          const isSso = Boolean(m.origin?.startsWith('sso:'));
                          const originSuffix = isSso
                            ? ` (${m.providerName ?? 'SSO'})`
                            : '';
                          return (
                            <Badge
                              key={m.teamId}
                              size="sm"
                              text={`${m.teamName}${m.roleIds.length ? `: ${m.roleIds.join(', ')}` : ''}${originSuffix}`}
                              state={isSso ? 'info' : 'neutral'}
                            />
                          );
                        })}
                      </Group>
                    </Table.Td>
                    <Table.Td>
                      <Badge
                        size="sm"
                        text={u.isDisabled ? 'Disabled' : 'Active'}
                        state={u.isDisabled ? 'danger' : 'success'}
                      />
                    </Table.Td>
                    <Table.Td style={{ textAlign: 'right' }}>
                      <Group justify="flex-end" gap="xs">
                        <Button
                          size="compact-sm"
                          variant="secondary"
                          onClick={() => {
                            setResetTarget(u);
                            setResetPwd('');
                          }}
                        >
                          Reset password
                        </Button>
                        {!isSelf && (
                          <>
                            <Button
                              size="compact-sm"
                              variant="secondary"
                              onClick={() => handleToggleDisable(u)}
                            >
                              {u.isDisabled ? 'Enable' : 'Disable'}
                            </Button>
                            <Button
                              size="compact-sm"
                              variant="danger"
                              onClick={() => handleDelete(u)}
                            >
                              Delete
                            </Button>
                          </>
                        )}
                      </Group>
                    </Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        )}
      </Card.Section>

      <Modal
        opened={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create local user"
        centered
      >
        <Stack gap="sm">
          <TextInput
            data-testid="new-user-email-input"
            label="Email"
            type="email"
            value={newEmail}
            onChange={e => setNewEmail(e.currentTarget.value)}
          />
          <TextInput
            label="Name"
            value={newName}
            onChange={e => setNewName(e.currentTarget.value)}
          />
          <PasswordInput
            data-testid="new-user-password-input"
            label="Initial password"
            description="Minimum 8 characters"
            value={newPassword}
            onChange={e => setNewPassword(e.currentTarget.value)}
          />
          <Select
            label="Initial team"
            data={teamOptions}
            value={newTeamId ?? teamOptions[0]?.value ?? null}
            onChange={setNewTeamId}
          />
          <MultiSelect
            label="Team roles"
            data={roleOptions}
            value={newRoleIds}
            onChange={setNewRoleIds}
          />
          <Checkbox
            label="Global superuser"
            checked={newIsSuperuser}
            onChange={e => setNewIsSuperuser(e.currentTarget.checked)}
          />
          <Group justify="flex-end">
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button
              data-testid="submit-create-user-button"
              variant="primary"
              loading={createUser.isPending}
              disabled={!newEmail.trim() || newPassword.length < 8}
              onClick={handleCreate}
            >
              Create user
            </Button>
          </Group>
        </Stack>
      </Modal>

      <Modal
        opened={resetTarget != null}
        onClose={() => setResetTarget(null)}
        title={`Reset password — ${resetTarget?.email ?? ''}`}
        centered
      >
        <Stack gap="sm">
          <PasswordInput
            label="New password"
            description="Minimum 8 characters"
            value={resetPwd}
            onChange={e => setResetPwd(e.currentTarget.value)}
          />
          <Group justify="flex-end">
            <Button variant="secondary" onClick={() => setResetTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={resetPassword.isPending}
              disabled={resetPwd.length < 8}
              onClick={handleResetPassword}
            >
              Save password
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Card>
  );
}
