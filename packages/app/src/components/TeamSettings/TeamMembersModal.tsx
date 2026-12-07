import { useMemo, useState } from 'react';
import CopyToClipboard from 'react-copy-to-clipboard';
import type { TeamSummary } from '@couchbase-traces/common-utils/dist/types';
import {
  Button,
  Divider,
  Group,
  Modal,
  MultiSelect,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconUserPlus } from '@tabler/icons-react';

import { Badge } from '@/components/Badge/Badge';
import EmptyState from '@/components/EmptyState';
import {
  useAddSecurityTeamMember,
  useDeleteSecurityTeamInvite,
  useRemoveSecurityTeamMember,
  useSecurityTeamMembers,
  useSecurityUsers,
} from '@/teamSwitcher';
import { useConfirm } from '@/useConfirm';
import {
  useSecurityRoles,
  useUpdateSecurityMemberRoles,
} from '@/usePrivileges';

import { AdminTeamNote } from './AdminTeamNote';
import { readTeamErrorMessage } from './TeamsManagementSection';

type TeamMembersModalProps = {
  team: TeamSummary | null;
  onClose: () => void;
};

export function TeamMembersModal({ team, onClose }: TeamMembersModalProps) {
  const confirm = useConfirm();
  const teamId = team?.id ?? null;

  const { data: teamData, isLoading } = useSecurityTeamMembers(teamId);
  const { data: allUsers } = useSecurityUsers(Boolean(teamId));
  const { data: rolesResp } = useSecurityRoles(Boolean(teamId));
  const addMember = useAddSecurityTeamMember();
  const removeMember = useRemoveSecurityTeamMember();
  const updateMemberRoles = useUpdateSecurityMemberRoles();
  const deleteInvite = useDeleteSecurityTeamInvite();

  const roleOptions = (rolesResp?.data ?? []).map(r => ({
    value: r.id,
    label: r.name,
  }));

  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');

  const availableUsers = useMemo(() => {
    const memberIds = new Set((teamData?.members ?? []).map(m => m._id));
    return (allUsers?.data ?? [])
      .filter(u => !memberIds.has(u._id))
      .map(u => ({
        value: u._id,
        label: u.name ? `${u.name} (${u.email})` : u.email,
      }));
  }, [allUsers?.data, teamData?.members]);

  const handleAddExisting = () => {
    if (!teamId || !selectedUserId) return;
    addMember.mutate(
      { teamId, userId: selectedUserId },
      {
        onSuccess: () => {
          setSelectedUserId(null);
          notifications.show({
            color: 'green',
            message: 'Added member to team',
          });
        },
        onError: async err => {
          notifications.show({
            color: 'red',
            message: await readTeamErrorMessage(err, 'Failed to add member'),
          });
        },
      },
    );
  };

  const handleInviteEmail = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = inviteEmail.trim();
    if (!teamId || !trimmed) return;
    addMember.mutate(
      { teamId, email: trimmed },
      {
        onSuccess: res => {
          setInviteEmail('');
          notifications.show({
            color: 'green',
            message: res.added
              ? 'Added member to team'
              : 'Created invitation link — copy the URL below to share it',
          });
        },
        onError: async err => {
          notifications.show({
            color: 'red',
            message: await readTeamErrorMessage(err, 'Failed to invite member'),
          });
        },
      },
    );
  };

  const handleRemoveMember = async (userId: string, email: string) => {
    if (!teamId) return;
    const ok = await confirm(
      <>
        Remove <b>{email}</b> from <b>{team?.name}</b>?
      </>,
      'Remove',
      { variant: 'danger' },
    );
    if (!ok) return;
    removeMember.mutate(
      { teamId, userId },
      {
        onError: async err => {
          notifications.show({
            color: 'red',
            message: await readTeamErrorMessage(err, 'Failed to remove member'),
          });
        },
      },
    );
  };

  const handleDeleteInvite = async (inviteId: string, email: string) => {
    if (!teamId) return;
    const ok = await confirm(
      <>
        Revoke pending invitation for <b>{email}</b>?
      </>,
      'Revoke',
      { variant: 'danger' },
    );
    if (ok) {
      deleteInvite.mutate({ teamId, inviteId });
    }
  };

  const members = teamData?.members ?? [];
  const invitations = teamData?.invitations ?? [];

  return (
    <Modal
      centered
      size="lg"
      opened={team != null}
      onClose={onClose}
      title={team ? `Members — ${team.name}` : 'Members'}
    >
      <Stack gap="md">
        {availableUsers.length > 0 && (
          <Group align="flex-end" gap="xs">
            <Select
              data-testid="add-existing-user-select"
              style={{ flex: 1 }}
              label="Add existing user"
              placeholder="Select a user"
              searchable
              data={availableUsers}
              value={selectedUserId}
              onChange={setSelectedUserId}
            />
            <Button
              data-testid="add-existing-user-button"
              variant="primary"
              disabled={!selectedUserId || addMember.isPending}
              onClick={handleAddExisting}
            >
              Add user
            </Button>
          </Group>
        )}

        <AdminTeamNote testId="team-modal-admin-team-note" />

        <form onSubmit={handleInviteEmail}>
          <Group align="flex-end" gap="xs">
            <TextInput
              data-testid="team-modal-invite-email-input"
              style={{ flex: 1 }}
              type="email"
              label="Invite by email"
              placeholder="colleague@company.com"
              value={inviteEmail}
              onChange={e => setInviteEmail(e.currentTarget.value)}
            />
            <Button
              data-testid="team-modal-send-invite-button"
              type="submit"
              variant="secondary"
              leftSection={<IconUserPlus size={15} />}
              disabled={!inviteEmail.trim() || addMember.isPending}
            >
              Send invite
            </Button>
          </Group>
        </form>

        <Divider />

        {!isLoading && members.length === 0 && invitations.length === 0 ? (
          <EmptyState
            title="No members yet"
            description="Add an existing user or send an email invitation above."
          />
        ) : (
          <Table horizontalSpacing="sm" verticalSpacing="xs">
            <Table.Tbody>
              {members.map(member => {
                const isSsoManaged = Boolean(member.origin?.startsWith('sso:'));
                return (
                  <Table.Tr key={member._id}>
                    <Table.Td>
                      <Group gap="xs">
                        <Text size="sm" fw={600}>
                          {member.name || member.email}
                        </Text>
                        {member.isCurrentUser && (
                          <Badge size="sm" text="You" state="info" />
                        )}
                        {isSsoManaged && (
                          <Badge
                            size="sm"
                            text={`Managed by ${member.providerName ?? 'SSO'}`}
                            state="info"
                          />
                        )}
                      </Group>
                      <Text size="xs" c="dimmed">
                        {member.email}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      {teamId && (
                        <MultiSelect
                          size="xs"
                          maw={220}
                          placeholder="Team default"
                          data={roleOptions}
                          disabled={isSsoManaged}
                          value={member.roleIds ?? []}
                          onChange={roleIds =>
                            updateMemberRoles.mutate(
                              { teamId, userId: member._id, roleIds },
                              {
                                onError: async err => {
                                  notifications.show({
                                    color: 'red',
                                    message: await readTeamErrorMessage(
                                      err,
                                      'Failed to update member roles',
                                    ),
                                  });
                                },
                              },
                            )
                          }
                        />
                      )}
                    </Table.Td>
                    <Table.Td style={{ textAlign: 'right' }}>
                      {!isSsoManaged &&
                        !(team?.isAdminTeam && members.length <= 1) && (
                          <Button
                            data-testid={`remove-team-member-${member._id}`}
                            size="compact-sm"
                            variant="danger"
                            onClick={() =>
                              handleRemoveMember(member._id, member.email)
                            }
                          >
                            Remove
                          </Button>
                        )}
                    </Table.Td>
                  </Table.Tr>
                );
              })}
              {invitations.map(inv => (
                <Table.Tr key={inv._id}>
                  <Table.Td>
                    <Group gap="xs">
                      <Text size="sm">{inv.email}</Text>
                      <Badge
                        size="sm"
                        text="Pending invite"
                        state="neutral"
                        icon="dot"
                        iconDir="start"
                      />
                      <CopyToClipboard text={inv.url}>
                        <Button
                          data-testid={`copy-invite-url-${inv.email}`}
                          size="compact-xs"
                          variant="secondary"
                        >
                          Copy URL
                        </Button>
                      </CopyToClipboard>
                    </Group>
                  </Table.Td>
                  <Table.Td style={{ textAlign: 'right' }}>
                    <Button
                      size="compact-sm"
                      variant="danger"
                      onClick={() => handleDeleteInvite(inv._id, inv.email)}
                    >
                      Revoke
                    </Button>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
      </Stack>
    </Modal>
  );
}
