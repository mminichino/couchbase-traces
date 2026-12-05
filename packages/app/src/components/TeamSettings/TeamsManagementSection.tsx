import { useState } from 'react';
import { HTTPError } from 'ky';
import type { TeamSummary } from '@couchbase-traces/common-utils/dist/types';
import {
  Box,
  Button,
  Card,
  Group,
  MultiSelect,
  Table,
  Text,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconPlus, IconUsersGroup } from '@tabler/icons-react';

import api from '@/api';
import { Badge } from '@/components/Badge/Badge';
import EmptyState from '@/components/EmptyState';
import { InlineNameInput } from '@/components/InlineNameInput/InlineNameInput';
import { Separator } from '@/components/Separator/Separator';
import {
  useCreateSecurityTeam,
  useDeleteSecurityTeam,
  useRenameSecurityTeam,
  useSecurityTeams,
  useSwitchTeam,
} from '@/teamSwitcher';
import { useSecurityRoles, useUpdateSecurityTeamRoles } from '@/usePrivileges';

import { TeamMembersModal } from './TeamMembersModal';
import { AddTeamModal, DeleteTeamModal } from './TeamModals';

export async function readTeamErrorMessage(
  err: unknown,
  fallback: string,
): Promise<string> {
  if (err instanceof HTTPError) {
    try {
      const body: unknown = await err.response.json();
      if (
        body != null &&
        typeof body === 'object' &&
        'message' in body &&
        typeof body.message === 'string' &&
        body.message
      ) {
        return body.message;
      }
    } catch {
      // fall through
    }
  }
  return fallback;
}

export default function TeamsManagementSection({
  active = true,
}: {
  active?: boolean;
}) {
  const { data: meData } = api.useMe();
  const { data: teamsResp, isLoading } = useSecurityTeams(active);
  const { data: rolesResp } = useSecurityRoles(active);
  const createTeam = useCreateSecurityTeam();
  const renameTeam = useRenameSecurityTeam();
  const updateTeamRoles = useUpdateSecurityTeamRoles();
  const deleteTeam = useDeleteSecurityTeam();
  const switchTeam = useSwitchTeam();

  const roleOptions = (rolesResp?.data ?? []).map(r => ({
    value: r.id,
    label: r.name,
  }));

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [membersModalTeam, setMembersModalTeam] = useState<TeamSummary | null>(
    null,
  );
  const [deleteTarget, setDeleteTarget] = useState<TeamSummary | null>(null);

  const myTeamIds = new Set((meData?.teams ?? []).map(t => t.id));
  const activeTeamId = meData?.team?.id;
  const teams = teamsResp?.data ?? [];

  const handleCreateTeam = (name: string, seedDefaults: boolean) => {
    createTeam.mutate(
      {
        name,
        seedDefaults,
        memberUserIds: meData?.id ? [meData.id] : undefined,
      },
      {
        onSuccess: created => {
          setCreateModalOpen(false);
          notifications.show({
            color: 'green',
            message: `Created team "${created.name}"`,
          });
        },
        onError: async err => {
          notifications.show({
            color: 'red',
            message: await readTeamErrorMessage(err, 'Failed to create team'),
          });
        },
      },
    );
  };

  const handleRenameCommit = async (teamId: string, nextName: string) => {
    try {
      await renameTeam.mutateAsync({ id: teamId, name: nextName });
    } catch (err) {
      notifications.show({
        color: 'red',
        message: await readTeamErrorMessage(err, 'Failed to rename team'),
      });
      throw err;
    }
  };

  const handleConfirmDelete = (target: TeamSummary) => {
    deleteTeam.mutate(
      { id: target.id },
      {
        onSuccess: () => {
          setDeleteTarget(null);
          notifications.show({
            color: 'green',
            message: `Deleting team "${target.name}" and its resources`,
          });
        },
        onError: async err => {
          notifications.show({
            color: 'red',
            message: await readTeamErrorMessage(err, 'Failed to delete team'),
          });
        },
      },
    );
  };

  return (
    <Box id="security_teams" data-testid="teams-management-section">
      <Text size="md">Teams</Text>
      <Separator size="lg" />
      <Card>
        <Card.Section withBorder py="sm" px="lg">
          <Group align="center" justify="space-between">
            <Text size="sm">Manage isolated team workspaces</Text>
            <Button
              data-testid="add-team-button"
              variant="primary"
              leftSection={<IconPlus size={16} />}
              onClick={() => setCreateModalOpen(true)}
            >
              Add team
            </Button>
          </Group>
        </Card.Section>
        <Card.Section>
          {!isLoading && teams.length === 0 ? (
            <EmptyState
              icon={<IconUsersGroup size={32} />}
              title="No teams created yet"
              description="Add a team to isolate data sources, dashboards, and alerts."
            />
          ) : (
            <Table horizontalSpacing="lg" verticalSpacing="xs">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Team</Table.Th>
                  <Table.Th>Default roles</Table.Th>
                  <Table.Th>Members</Table.Th>
                  <Table.Th style={{ textAlign: 'right' }}>Actions</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {teams.map(team => {
                  const isActive = team.id === activeTeamId;
                  const canSwitch = myTeamIds.has(team.id) && !isActive;
                  return (
                    <Table.Tr key={team.id} data-testid={`team-row-${team.id}`}>
                      <Table.Td>
                        <Group gap="xs">
                          <InlineNameInput
                            value={team.name}
                            onCommit={name => handleRenameCommit(team.id, name)}
                            placeholder="Untitled team"
                            aria-label="Team name"
                            size="xs"
                            data-testid={`team-inline-name-${team.id}`}
                          />
                          {team.isAdminTeam && (
                            <Badge size="sm" text="Admin" state="info" />
                          )}
                          {isActive && (
                            <Badge size="sm" text="Active" state="success" />
                          )}
                        </Group>
                      </Table.Td>
                      <Table.Td>
                        {team.isAdminTeam ? (
                          <Badge size="sm" text="superuser" state="info" />
                        ) : (
                          <MultiSelect
                            size="xs"
                            maw={240}
                            placeholder="Member-only roles"
                            data={roleOptions}
                            value={team.roleIds ?? []}
                            onChange={roleIds =>
                              updateTeamRoles.mutate({ id: team.id, roleIds })
                            }
                          />
                        )}
                      </Table.Td>
                      <Table.Td>
                        <Text size="sm">
                          {team.memberCount ?? 0}{' '}
                          {team.memberCount === 1 ? 'member' : 'members'}
                        </Text>
                      </Table.Td>
                      <Table.Td style={{ textAlign: 'right' }}>
                        <Group justify="flex-end" gap="xs">
                          {canSwitch && (
                            <Button
                              data-testid={`switch-to-team-${team.id}`}
                              size="compact-sm"
                              variant="secondary"
                              disabled={switchTeam.isPending}
                              onClick={() =>
                                switchTeam.mutate({ teamId: team.id })
                              }
                            >
                              Switch
                            </Button>
                          )}
                          <Button
                            data-testid={`manage-team-members-${team.id}`}
                            size="compact-sm"
                            variant="secondary"
                            onClick={() => setMembersModalTeam(team)}
                          >
                            Members
                          </Button>
                          {!team.isAdminTeam && (
                            <Button
                              data-testid={`delete-team-${team.id}`}
                              size="compact-sm"
                              variant="danger"
                              onClick={() => setDeleteTarget(team)}
                            >
                              Delete
                            </Button>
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
      </Card>

      <AddTeamModal
        opened={createModalOpen}
        isPending={createTeam.isPending}
        onClose={() => setCreateModalOpen(false)}
        onCreate={handleCreateTeam}
      />

      <DeleteTeamModal
        target={deleteTarget}
        isPending={deleteTeam.isPending}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
      />

      <TeamMembersModal
        team={membersModalTeam}
        onClose={() => setMembersModalTeam(null)}
      />
    </Box>
  );
}
