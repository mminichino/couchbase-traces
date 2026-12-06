import { useState } from 'react';
import CopyToClipboard from 'react-copy-to-clipboard';
import type {
  AuthProviderApi,
  SsoProviderType,
} from '@couchbase-traces/common-utils/dist/sso';
import {
  Alert,
  Anchor,
  Button,
  Card,
  Code,
  Group,
  Stack,
  Table,
  Text,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconKey, IconPlus } from '@tabler/icons-react';

import { Badge } from '@/components/Badge/Badge';
import EmptyState from '@/components/EmptyState';
import { readTeamErrorMessage } from '@/components/TeamSettings/TeamsManagementSection';
import {
  useDeleteSsoProvider,
  useRefreshSamlMetadata,
  useSsoProviders,
  useTestSavedSsoProvider,
  useUpdateSsoProvider,
} from '@/sso';
import { useSecurityTeams } from '@/teamSwitcher';
import { useConfirm } from '@/useConfirm';
import { useSecurityRoles } from '@/usePrivileges';

import { toIdNameOptions } from './SecurityUsersSubtab';
import { SsoProviderEditorModal } from './SsoProviderEditorModal';

function getOrigin(): string {
  return typeof window !== 'undefined'
    ? window.location.origin
    : 'https://traces.example.com';
}

function buildCallbackUrl(provider: AuthProviderApi): string {
  const origin = getOrigin();
  return provider.type === 'oidc'
    ? `${origin}/api/auth/oidc/${provider.id}/callback`
    : `${origin}/api/auth/saml/${provider.id}/acs`;
}

export function SecuritySsoSubtab({ active }: { active: boolean }) {
  const confirm = useConfirm();
  const { data, isLoading } = useSsoProviders(active);
  const { data: teamsResp } = useSecurityTeams(active);
  const { data: rolesResp } = useSecurityRoles(active);

  const updateProvider = useUpdateSsoProvider();
  const deleteProvider = useDeleteSsoProvider();
  const testSaved = useTestSavedSsoProvider();
  const refreshMetadata = useRefreshSamlMetadata();

  const [editorOpen, setEditorOpen] = useState(false);
  const [initialType, setInitialType] = useState<SsoProviderType>('oidc');
  const [editingProvider, setEditingProvider] =
    useState<AuthProviderApi | null>(null);

  const providers = data?.providers ?? [];
  const localLoginPolicy = data?.localLoginPolicy ?? 'all';
  const teamOptions = toIdNameOptions(teamsResp?.data);
  const roleOptions = toIdNameOptions(rolesResp?.data);

  const handleToggleEnabled = (p: AuthProviderApi) => {
    updateProvider.mutate(
      { id: p.id, body: { enabled: !p.enabled } },
      {
        onSuccess: () =>
          notifications.show({
            color: 'green',
            message: p.enabled ? `Disabled "${p.name}"` : `Enabled "${p.name}"`,
          }),
        onError: async err =>
          notifications.show({
            color: 'red',
            message: await readTeamErrorMessage(
              err,
              'Failed to update provider',
            ),
          }),
      },
    );
  };

  const handleTest = (p: AuthProviderApi) => {
    testSaved.mutate(
      { id: p.id },
      {
        onSuccess: res =>
          notifications.show({
            color: res.ok ? 'green' : 'red',
            message: res.ok
              ? p.type === 'saml'
                ? `SAML configuration verified for "${p.name}" (${res.idpCertCount ?? 1} IdP signing certificate)`
                : `OIDC discovery verified for "${p.name}" (${res.jwksKeyCount ?? 0} signing keys)`
              : `Connection test failed for "${p.name}": ${res.error ?? 'Unknown error'}`,
          }),
        onError: async err =>
          notifications.show({
            color: 'red',
            message: await readTeamErrorMessage(err, 'Connection test failed'),
          }),
      },
    );
  };

  const handleRefreshMetadata = (p: AuthProviderApi) => {
    refreshMetadata.mutate(
      { id: p.id },
      {
        onSuccess: () =>
          notifications.show({
            color: 'green',
            message: `Refreshed SAML IdP metadata for "${p.name}"`,
          }),
        onError: async err =>
          notifications.show({
            color: 'red',
            message: await readTeamErrorMessage(
              err,
              'Failed to refresh IdP metadata',
            ),
          }),
      },
    );
  };

  const handleDelete = async (p: AuthProviderApi) => {
    const ok = await confirm(
      <>
        Delete single sign-on provider <b>{p.name}</b>? Identity bindings and
        team memberships managed by this provider will be removed; local user
        accounts and local memberships are preserved.
      </>,
      'Delete provider',
      { variant: 'danger' },
    );
    if (!ok) return;
    deleteProvider.mutate(
      { id: p.id },
      {
        onSuccess: res =>
          notifications.show({
            color: 'green',
            message: `Deleted "${p.name}" (removed ${res.removedMemberships} SSO memberships)`,
          }),
        onError: async err =>
          notifications.show({
            color: 'red',
            message: await readTeamErrorMessage(
              err,
              'Failed to delete provider',
            ),
          }),
      },
    );
  };

  return (
    <Stack gap="md" data-testid="security-sso-section">
      <Alert color="blue" py="xs">
        <Text size="xs">
          Local password login policy (<Code>CBT_LOCAL_LOGIN</Code>):{' '}
          <b>
            {localLoginPolicy === 'superusers'
              ? 'Superusers only (non-superuser accounts must sign in with SSO)'
              : 'All accounts with a password'}
          </b>
          . Global superuser accounts can always sign in with their password to
          prevent IdP lockout.
        </Text>
      </Alert>

      <Card>
        <Card.Section withBorder py="sm" px="lg">
          <Group justify="space-between" align="center">
            <Text size="sm">
              Configure OpenID Connect (OIDC) and SAML 2.0 identity providers
            </Text>
            <Group gap="xs">
              <Button
                data-testid="add-saml-provider-button"
                variant="secondary"
                leftSection={<IconPlus size={16} />}
                onClick={() => {
                  setEditingProvider(null);
                  setInitialType('saml');
                  setEditorOpen(true);
                }}
              >
                Add SAML provider
              </Button>
              <Button
                data-testid="add-sso-provider-button"
                variant="primary"
                leftSection={<IconPlus size={16} />}
                onClick={() => {
                  setEditingProvider(null);
                  setInitialType('oidc');
                  setEditorOpen(true);
                }}
              >
                Add OIDC provider
              </Button>
            </Group>
          </Group>
        </Card.Section>

        <Card.Section>
          {!isLoading && providers.length === 0 ? (
            <EmptyState
              icon={<IconKey size={32} />}
              title="No single sign-on providers configured"
              description="Add an OpenID Connect or SAML 2.0 identity provider such as Okta, Microsoft Entra ID, Google Workspace, ADFS, or Keycloak."
            />
          ) : (
            <Table horizontalSpacing="lg" verticalSpacing="xs">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Provider</Table.Th>
                  <Table.Th>Callback / SP metadata</Table.Th>
                  <Table.Th>Status</Table.Th>
                  <Table.Th style={{ textAlign: 'right' }}>Actions</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {providers.map(p => {
                  const callbackUri = buildCallbackUrl(p);
                  const spMetaHref = `/api/auth/saml/${encodeURIComponent(p.id)}/metadata`;
                  return (
                    <Table.Tr
                      key={p.id}
                      data-testid={`sso-provider-row-${p.id}`}
                    >
                      <Table.Td>
                        <Group gap="xs">
                          <Text size="sm" fw={600}>
                            {p.name}
                          </Text>
                          <Badge
                            size="sm"
                            text={p.type.toUpperCase()}
                            state="info"
                          />
                          <Badge
                            size="sm"
                            text={`${p.groupMappings.length} ${p.groupMappings.length === 1 ? 'rule' : 'rules'}`}
                            state="neutral"
                          />
                        </Group>
                        <Text size="xs" c="dimmed">
                          {p.oidc?.issuerUrl ?? p.saml?.idpEntityId ?? ''}
                        </Text>
                      </Table.Td>
                      <Table.Td>
                        <Stack gap={4}>
                          <Group gap="xs">
                            <Code fz="xs">{callbackUri}</Code>
                            <CopyToClipboard
                              text={callbackUri}
                              onCopy={() =>
                                notifications.show({
                                  color: 'green',
                                  message: 'Copied callback URI to clipboard',
                                })
                              }
                            >
                              <Button size="compact-xs" variant="secondary">
                                Copy
                              </Button>
                            </CopyToClipboard>
                          </Group>
                          {p.type === 'saml' && (
                            <Anchor
                              size="xs"
                              href={spMetaHref}
                              target="_blank"
                              rel="noreferrer"
                            >
                              Download SP metadata XML
                            </Anchor>
                          )}
                        </Stack>
                      </Table.Td>
                      <Table.Td>
                        <Stack gap={2}>
                          <Group gap={4}>
                            <Badge
                              size="sm"
                              text={p.enabled ? 'Enabled' : 'Disabled'}
                              state={p.enabled ? 'success' : 'neutral'}
                            />
                            {p.lastError && (
                              <Badge
                                size="sm"
                                text={`Error: ${p.lastError.code}`}
                                state="danger"
                              />
                            )}
                          </Group>
                          {p.lastError && (
                            <Text size="xs" c="red" lineClamp={1}>
                              {p.lastError.message}
                            </Text>
                          )}
                        </Stack>
                      </Table.Td>
                      <Table.Td style={{ textAlign: 'right' }}>
                        <Group justify="flex-end" gap="xs">
                          {p.type === 'saml' &&
                            Boolean(p.saml?.idpMetadataUrl) && (
                              <Button
                                size="compact-sm"
                                variant="secondary"
                                loading={
                                  refreshMetadata.isPending &&
                                  refreshMetadata.variables?.id === p.id
                                }
                                onClick={() => handleRefreshMetadata(p)}
                              >
                                Refresh XML
                              </Button>
                            )}
                          <Button
                            size="compact-sm"
                            variant="secondary"
                            loading={
                              testSaved.isPending &&
                              testSaved.variables?.id === p.id
                            }
                            onClick={() => handleTest(p)}
                          >
                            Test
                          </Button>
                          <Button
                            size="compact-sm"
                            variant="secondary"
                            onClick={() => {
                              setEditingProvider(p);
                              setEditorOpen(true);
                            }}
                          >
                            Edit
                          </Button>
                          <Button
                            size="compact-sm"
                            variant="secondary"
                            onClick={() => handleToggleEnabled(p)}
                          >
                            {p.enabled ? 'Disable' : 'Enable'}
                          </Button>
                          <Button
                            size="compact-sm"
                            variant="danger"
                            onClick={() => handleDelete(p)}
                          >
                            Delete
                          </Button>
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

      <SsoProviderEditorModal
        opened={editorOpen}
        provider={editingProvider}
        initialType={initialType}
        onClose={() => setEditorOpen(false)}
        teamOptions={teamOptions}
        roleOptions={roleOptions}
      />
    </Stack>
  );
}
