import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { NextSeo } from 'next-seo';
import { HTTPError } from 'ky';
import { SubmitHandler, useForm, useWatch } from 'react-hook-form';
import {
  Button,
  Divider,
  Notification,
  Paper,
  PasswordInput,
  Stack,
  Text,
  TextInput,
  UnstyledButton,
} from '@mantine/core';
import { IconAt, IconKey, IconLock } from '@tabler/icons-react';

import api from './api';
import { useBrandDisplayName, usePageTitle } from './brand';
import * as config from './config';
import LandingHeader from './LandingHeader';
import { CheckOrX, PasswordCheck } from './PasswordCheck';
import { getSsoAuthErrorMessage, usePublicAuthProviders } from './sso';

type FormData = {
  email: string;
  password: string;
  confirmPassword: string;
};

function resolveAuthErrorMessage(err: string | string[] | undefined): string {
  const ssoMessage = getSsoAuthErrorMessage(err);
  if (ssoMessage) return ssoMessage;
  const code = Array.isArray(err) ? err[0] : err;
  switch (code) {
    case 'missing':
      return 'Please provide a valid email and password';
    case 'invalid':
      return 'Email or password is invalid';
    case 'authFail':
      return 'Failed to login with email and password, please try again.';
    case 'passwordAuthNotAllowed':
      return 'Password authentication is restricted to superuser accounts.';
    case 'teamAlreadyExists':
      return 'Team already exists, please login instead.';
    default:
      return 'Unknown error occurred, please try again later.';
  }
}

export default function AuthPage({ action }: { action: 'register' | 'login' }) {
  const brandName = useBrandDisplayName();
  const { data: team, isLoading: teamIsLoading } = api.useTeam();
  const router = useRouter();

  const isLoggedIn = Boolean(!teamIsLoading && team);
  const isRegister = action === 'register';

  useEffect(() => {
    if (isLoggedIn) {
      router.push('/search');
    }
  }, [isLoggedIn, router]);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
    setError,
    control,
  } = useForm<FormData>({
    reValidateMode: 'onSubmit',
  });

  const { err, msg, returnTo } = router.query;

  const { data: installation } = api.useInstallation();
  const { data: publicAuth } = usePublicAuthProviders(!isRegister);
  const registerPassword = api.useRegisterPassword();

  const ssoProviders = !isRegister ? (publicAuth?.providers ?? []) : [];
  const localLoginPolicy = publicAuth?.localLoginPolicy ?? 'all';
  const collapsePasswordByDefault =
    !isRegister && ssoProviders.length > 0 && localLoginPolicy === 'superusers';
  const [showEmergencyPassword, setShowEmergencyPassword] = useState(false);
  const showPasswordFields =
    isRegister ||
    !collapsePasswordByDefault ||
    showEmergencyPassword ||
    err === 'invalid' ||
    err === 'missing' ||
    err === 'passwordAuthNotAllowed';

  const returnToQuery =
    typeof returnTo === 'string' && returnTo.startsWith('/')
      ? `?returnTo=${encodeURIComponent(returnTo)}`
      : '';

  const verificationSent = msg === 'verify';
  const title = usePageTitle(isRegister ? 'Sign up' : 'Login');

  useEffect(() => {
    if (config.IS_OSS && installation?.isTeamExisting === true && isRegister) {
      router.push('/login');
    }
  }, [installation, isRegister, router]);

  const currentPassword = useWatch({
    control,
    name: 'password',
    defaultValue: '',
  });
  const confirmPassword = useWatch({
    control,
    name: 'confirmPassword',
    defaultValue: '',
  });

  const confirmPass = () => currentPassword === confirmPassword;

  const onSubmit: SubmitHandler<FormData> = data =>
    registerPassword.mutate(
      {
        email: data.email,
        password: data.password,
        confirmPassword: data.confirmPassword,
      },
      {
        onSuccess: () => router.push('/search'),
        onError: async error => {
          if (error instanceof HTTPError) {
            const jsonData = await error.response.json();
            if (Array.isArray(jsonData) && jsonData[0]?.errors?.issues) {
              return jsonData[0].errors.issues.forEach((issue: any) => {
                setError(issue.path[0], {
                  type: issue.code,
                  message: issue.message,
                });
              });
            }
          }
          setError('root', {
            type: 'manual',
            message: 'An unexpected error occurred, please try again later.',
          });
        },
      },
    );

  const form = isRegister
    ? {
        controller: { onSubmit: handleSubmit(onSubmit) },
        email: register('email', { required: true }),
        password: register('password', { required: true }),
        confirmPassword: register('confirmPassword', { required: true }),
      }
    : {
        controller: {
          action: `/api/login/password`,
          method: 'POST',
        },
        email: { name: 'email' },
        password: { name: 'password' },
      };

  return (
    <div className="AuthPage">
      <NextSeo title={title} />
      <LandingHeader activeKey={`/${action}`} fixed />
      <div className="d-flex justify-content-center align-items-center vh-100">
        <div style={{ width: '26rem' }}>
          <div className="text-center mb-2 fs-5 " style={{ marginTop: -30 }}>
            {config.IS_OSS && isRegister
              ? 'Setup '
              : isRegister
                ? 'Register for '
                : 'Login to '}
            <span className="text-brand fw-bold">{brandName}</span>
          </div>
          {action === 'login' && (
            <div className="text-center mb-2 ">Welcome back!</div>
          )}
          {isRegister && config.IS_OSS === true && (
            <div className="text-center mb-2 text-muted">
              Let{"'"}s create your user account.
            </div>
          )}
          <form className="text-start mt-4" {...form.controller}>
            <Stack gap="xl">
              <Paper p={34} shadow="md" radius="md">
                <Stack gap="lg">
                  {ssoProviders.length > 0 && (
                    <Stack gap="sm" data-testid="sso-login-providers">
                      {ssoProviders.map(p => (
                        <Button
                          key={p.id}
                          component="a"
                          href={`/api${p.loginPath}${returnToQuery}`}
                          data-testid={`sso-login-button-${p.id}`}
                          variant="secondary"
                          size="md"
                          fullWidth
                          leftSection={<IconKey size={16} />}
                        >
                          {p.buttonLabel}
                        </Button>
                      ))}
                      {showPasswordFields && (
                        <Divider
                          label="or continue with password"
                          labelPosition="center"
                        />
                      )}
                    </Stack>
                  )}

                  {showPasswordFields ? (
                    <>
                      <TextInput
                        label="Email"
                        size="md"
                        withAsterisk={false}
                        placeholder="you@company.com"
                        type="email"
                        leftSection={<IconAt size={18} />}
                        error={errors.email?.message}
                        required
                        {...form.email}
                      />
                      <PasswordInput
                        size="md"
                        label="Password"
                        withAsterisk={false}
                        leftSection={<IconLock size={16} />}
                        error={errors.password?.message}
                        required
                        placeholder="Password"
                        {...form.password}
                      />
                      {isRegister && (
                        <>
                          <PasswordInput
                            label={
                              <CheckOrX
                                handler={confirmPass}
                                password={currentPassword}
                              >
                                Confirm Password
                              </CheckOrX>
                            }
                            size="md"
                            required
                            withAsterisk={false}
                            leftSection={<IconLock size={16} />}
                            error={errors.confirmPassword?.message}
                            placeholder="Confirm Password"
                            {...form.confirmPassword}
                          />
                          <Notification withCloseButton={false}>
                            <PasswordCheck password={currentPassword} />
                          </Notification>
                        </>
                      )}
                      <Button
                        mt={4}
                        type="submit"
                        variant="primary"
                        size="md"
                        disabled={isSubmitting || verificationSent}
                        loading={isSubmitting}
                        data-test-id="submit"
                      >
                        {config.IS_OSS && isRegister
                          ? 'Create'
                          : isRegister
                            ? 'Register'
                            : 'Login'}
                      </Button>
                    </>
                  ) : (
                    <UnstyledButton
                      data-testid="emergency-superuser-login-toggle"
                      onClick={() => setShowEmergencyPassword(true)}
                    >
                      <Text size="xs" c="dimmed" ta="center">
                        Emergency superuser password login
                      </Text>
                    </UnstyledButton>
                  )}
                </Stack>
              </Paper>

              {err != null && (
                <Notification
                  withCloseButton={false}
                  withBorder
                  color="red"
                  data-test-id="auth-error-msg"
                >
                  {resolveAuthErrorMessage(err)}
                </Notification>
              )}

              {verificationSent && (
                <Notification
                  withCloseButton={false}
                  withBorder
                  color="green"
                  data-test-id="auth-msg"
                >
                  Sent verification email! Please check your email inbox
                </Notification>
              )}

              {isRegister && config.IS_OSS === false && (
                <div data-test-id="login-link" className="text-center fs-8 ">
                  Already have an account? <Link href="/login">Log in</Link>{' '}
                  instead.
                </div>
              )}
              {action === 'login' && config.IS_OSS === false && (
                <div data-test-id="register-link" className="text-center fs-8 ">
                  Don{"'"}t have an account yet?{' '}
                  <Link href="/register">Register</Link> instead.
                </div>
              )}
            </Stack>
          </form>
        </div>
      </div>
    </div>
  );
}
