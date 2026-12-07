import { Text } from '@mantine/core';

export const ADMIN_TEAM_SUPERUSER_NOTE =
  'Members of the Admin team are superusers. They can see and administer every team, and team privilege checks do not apply to them.';

/** Shown wherever a user can be added to the Admin team. */
export function AdminTeamNote({ testId }: { testId?: string }) {
  return (
    <Text size="xs" c="dimmed" data-testid={testId ?? 'admin-team-note'}>
      {ADMIN_TEAM_SUPERUSER_NOTE}
    </Text>
  );
}
