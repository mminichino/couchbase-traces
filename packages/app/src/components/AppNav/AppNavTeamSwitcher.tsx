import React from 'react';
import Link from 'next/link';
import cx from 'classnames';
import type { TeamSummary } from '@couchbase-traces/common-utils/dist/types';
import { Group, Menu, Tooltip, UnstyledButton } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
  IconCheck,
  IconSelector,
  IconSettings,
  IconUsersGroup,
} from '@tabler/icons-react';

import { Badge } from '@/components/Badge/Badge';
import { IS_LOCAL_MODE } from '@/config';
import { useSwitchTeam } from '@/teamSwitcher';

import { AppNavContext } from './AppNav.components';

import styles from './AppNav.module.scss';

type AppNavTeamSwitcherProps = {
  activeTeamId?: string;
  activeTeamName?: string;
  teams?: TeamSummary[];
  isAdminUser?: boolean;
};

const EMPTY_TEAMS: TeamSummary[] = [];

export function AppNavTeamSwitcher({
  activeTeamId,
  activeTeamName,
  teams = EMPTY_TEAMS,
  isAdminUser = false,
}: AppNavTeamSwitcherProps) {
  const { isCollapsed } = React.use(AppNavContext);
  const switchTeam = useSwitchTeam();

  if (IS_LOCAL_MODE || !activeTeamName) {
    return null;
  }

  const handleSelectTeam = (teamId: string) => {
    if (teamId === activeTeamId || switchTeam.isPending) {
      return;
    }
    switchTeam.mutate(
      { teamId },
      {
        onError: () => {
          notifications.show({
            color: 'red',
            message: 'Failed to switch team',
          });
        },
      },
    );
  };

  const trigger = (
    <UnstyledButton
      data-testid="team-switcher-trigger"
      aria-label={`Active team: ${activeTeamName}`}
      className={cx(styles.teamSwitcher, {
        [styles.teamSwitcherCollapsed]: isCollapsed,
      })}
    >
      {isCollapsed ? (
        <IconUsersGroup size={16} />
      ) : (
        <>
          <Group gap={6} wrap="nowrap" miw={0} style={{ flex: 1 }}>
            <IconUsersGroup size={15} style={{ flexShrink: 0 }} />
            <span
              data-testid="active-team-name"
              className={styles.teamSwitcherLabel}
            >
              {activeTeamName}
            </span>
          </Group>
          <IconSelector
            size={14}
            style={{ flexShrink: 0, color: 'var(--color-text-muted)' }}
          />
        </>
      )}
    </UnstyledButton>
  );

  return (
    <div className={styles.teamSwitcherWrapper}>
      <Menu
        position={isCollapsed ? 'right-start' : 'bottom-start'}
        width={230}
        withinPortal
      >
        <Menu.Target>
          {isCollapsed ? (
            <Tooltip label={`Team: ${activeTeamName}`} position="right">
              {trigger}
            </Tooltip>
          ) : (
            trigger
          )}
        </Menu.Target>
        <Menu.Dropdown data-testid="team-switcher-menu">
          <Menu.Label>Switch team</Menu.Label>
          {teams.map(team => {
            const isActive = team.id === activeTeamId;
            return (
              <Menu.Item
                key={team.id}
                data-testid={`team-switcher-option-${team.id}`}
                leftSection={
                  isActive ? (
                    <IconCheck size={15} />
                  ) : (
                    <span style={{ width: 15, display: 'inline-block' }} />
                  )
                }
                rightSection={
                  team.isAdminTeam ? (
                    <Badge size="sm" text="Admin" state="info" />
                  ) : undefined
                }
                disabled={switchTeam.isPending}
                onClick={() => handleSelectTeam(team.id)}
              >
                {team.name}
              </Menu.Item>
            );
          })}
          {isAdminUser && (
            <>
              <Menu.Divider />
              <Menu.Item
                data-testid="team-switcher-manage-teams"
                component={Link}
                href="/team?tab=teams"
                leftSection={<IconSettings size={15} />}
              >
                Manage teams
              </Menu.Item>
            </>
          )}
        </Menu.Dropdown>
      </Menu>
    </div>
  );
}
