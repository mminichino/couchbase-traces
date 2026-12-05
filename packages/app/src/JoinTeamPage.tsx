import { useState } from 'react';
import { useRouter } from 'next/router';
import { NextSeo } from 'next-seo';
import {
  Button,
  List,
  Notification,
  Paper,
  Text,
  TextInput,
} from '@mantine/core';

import { usePageTitle } from './brand';
import { PasswordCheck } from './PasswordCheck';
import { useTeamInvitePreview } from './teamSwitcher';

export default function JoinTeam() {
  const router = useRouter();
  const tokenParam =
    typeof router.query.token === 'string' ? router.query.token : undefined;
  const { data: preview } = useTeamInvitePreview(tokenParam);
  const heading = preview?.teamName ? `Join ${preview.teamName}` : 'Join team';
  const title = usePageTitle(heading);
  const { err, reason } = router.query;
  const [password, setPassword] = useState('');

  const invalidReasons =
    err === 'invalid'
      ? (Array.isArray(reason)
          ? reason
          : reason != null
            ? [reason]
            : []
        ).filter(r => r.length > 0)
      : [];

  const existingSignedIn = Boolean(
    preview?.existingUser && preview?.isLoggedInAsInvitee,
  );
  const existingSignedOut = Boolean(
    preview?.existingUser && !preview?.isLoggedInAsInvitee,
  );

  return (
    <div className="AuthPage">
      <NextSeo title={title} />
      <div className="d-flex align-items-center justify-content-center vh-100 p-2">
        <div style={{ width: '26rem', maxWidth: '100%' }}>
          <div className="text-center mb-4">
            <h2 className="me-2 text-center" data-testid="join-team-heading">
              {heading}
            </h2>
          </div>
          <Paper p="xl" withBorder>
            <div className="text-center">
              <form
                className="text-start"
                action={`/api/team/setup/${tokenParam ?? ''}`}
                method="POST"
              >
                {existingSignedIn ? (
                  <Text size="sm" mb="md">
                    Signed in as <b>{preview?.email}</b>. Accept below to join{' '}
                    <b>{preview?.teamName}</b> and switch to it.
                  </Text>
                ) : (
                  <>
                    {existingSignedOut && (
                      <Text size="sm" mb="sm">
                        Enter your account password for <b>{preview?.email}</b>{' '}
                        to join <b>{preview?.teamName}</b>.
                      </Text>
                    )}
                    <TextInput
                      id="password"
                      name="password"
                      type="password"
                      label="Password"
                      value={password}
                      onChange={event => setPassword(event.currentTarget.value)}
                      styles={{
                        label: {
                          fontSize: '0.875rem',
                          color: 'var(--color-text-muted)',
                          marginBottom: 4,
                        },
                      }}
                    />
                    {!existingSignedOut && (
                      <Notification withCloseButton={false} mt="sm">
                        <PasswordCheck password={password} />
                      </Notification>
                    )}
                  </>
                )}
                {err != null && (
                  <div
                    data-test-id="auth-error-msg"
                    style={{ overflowWrap: 'anywhere' }}
                  >
                    {err === 'authFail' ? (
                      <Text variant="danger" mt="sm">
                        Incorrect password. Please try again.
                      </Text>
                    ) : err !== 'invalid' ? (
                      <Text variant="danger" mt="sm">
                        Unknown error occurred, please try again later.
                      </Text>
                    ) : invalidReasons.length > 1 ? (
                      <List c="red" size="sm" mt="sm" spacing={4}>
                        {invalidReasons.map(r => (
                          <List.Item key={r}>{r}</List.Item>
                        ))}
                      </List>
                    ) : (
                      <Text variant="danger" mt="sm">
                        {invalidReasons[0] ??
                          'Password does not meet the requirements.'}
                      </Text>
                    )}
                  </div>
                )}
                <div className="text-center mt-4">
                  <Button
                    variant="primary"
                    className="px-6"
                    type="submit"
                    data-test-id="submit"
                  >
                    {preview?.existingUser
                      ? `Join ${preview.teamName}`
                      : 'Setup a password'}
                  </Button>
                </div>
              </form>
            </div>
          </Paper>
        </div>
      </div>
    </div>
  );
}
