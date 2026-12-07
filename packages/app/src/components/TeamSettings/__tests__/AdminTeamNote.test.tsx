import { screen } from '@testing-library/react';

import {
  ADMIN_TEAM_SUPERUSER_NOTE,
  AdminTeamNote,
} from '@/components/TeamSettings/AdminTeamNote';

describe('AdminTeamNote', () => {
  it('tells admins that Admin team members are superusers', () => {
    renderWithMantine(<AdminTeamNote />);
    const note = screen.getByTestId('admin-team-note');
    expect(note).toHaveTextContent(ADMIN_TEAM_SUPERUSER_NOTE);
    expect(note).toHaveTextContent(/superusers/);
    expect(note).toHaveTextContent(/every team/);
  });

  it('accepts a custom test id', () => {
    renderWithMantine(<AdminTeamNote testId="invite-admin-team-note" />);
    expect(screen.getByTestId('invite-admin-team-note')).toBeInTheDocument();
  });
});
