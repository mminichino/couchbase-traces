import { useState } from 'react';
import {
  type AuthProviderApi,
  type CreateAuthProviderBody,
  type GroupMappingRule,
  type OidcClientAuthMethod,
  type OidcSigningAlg,
  OidcSigningAlgSchema,
  type UpdateAuthProviderBody,
} from '@couchbase-traces/common-utils/dist/sso';
import { Button, Group, Modal, Stack, Tabs } from '@mantine/core';
import { notifications } from '@mantine/notifications';

import { readTeamErrorMessage } from '@/components/TeamSettings/TeamsManagementSection';
import {
  useCreateSsoProvider,
  useTestUnsavedSsoProvider,
  useUpdateSsoProvider,
} from '@/sso';

import { SsoGroupMappingsEditor } from './SsoGroupMappingsEditor';
import {
  type OptionItem,
  SsoClaimsTabPanel,
  SsoConnectionTabPanel,
} from './SsoProviderEditorTabs';

type SsoProviderEditorModalProps = {
  opened: boolean;
  provider: AuthProviderApi | null;
  onClose: () => void;
  teamOptions: OptionItem[];
  roleOptions: OptionItem[];
};

function parseSigningAlgs(values: string[]): OidcSigningAlg[] {
  const valid: OidcSigningAlg[] = [];
  for (const v of values) {
    const parsed = OidcSigningAlgSchema.safeParse(v);
    if (parsed.success) {
      valid.push(parsed.data);
    }
  }
  return valid.length > 0 ? valid : ['RS256'];
}

function SsoProviderEditorForm({
  provider,
  onClose,
  teamOptions,
  roleOptions,
}: Omit<SsoProviderEditorModalProps, 'opened'>) {
  const createProvider = useCreateSsoProvider();
  const updateProvider = useUpdateSsoProvider();
  const testUnsaved = useTestUnsavedSsoProvider();

  const [tab, setTab] = useState<string>('connection');
  const [name, setName] = useState(provider?.name ?? '');
  const [buttonLabel, setButtonLabel] = useState(provider?.buttonLabel ?? '');
  const [enabled, setEnabled] = useState(provider?.enabled ?? true);
  const [order, setOrder] = useState<number>(provider?.order ?? 0);

  const [issuerUrl, setIssuerUrl] = useState(provider?.oidc?.issuerUrl ?? '');
  const [discoveryUrl, setDiscoveryUrl] = useState(
    provider?.oidc?.discoveryUrl ?? '',
  );
  const [clientId, setClientId] = useState(provider?.oidc?.clientId ?? '');
  const [clientAuthMethod, setClientAuthMethod] =
    useState<OidcClientAuthMethod>(
      provider?.oidc?.clientAuthMethod ?? 'client_secret_basic',
    );
  const [clientSecret, setClientSecret] = useState('');
  const [privateKeyJwt, setPrivateKeyJwt] = useState('');
  const [privateKeyJwtKid, setPrivateKeyJwtKid] = useState(
    provider?.oidc?.privateKeyJwtKid ?? '',
  );
  const [scopesText, setScopesText] = useState(
    provider
      ? (provider.oidc?.scopes ?? ['openid', 'email', 'profile']).join(', ')
      : 'openid, email, profile, groups',
  );
  const [signingAlgs, setSigningAlgs] = useState<string[]>(
    provider?.oidc?.idTokenSigningAlgs ?? ['RS256', 'ES256'],
  );
  const [fetchUserInfo, setFetchUserInfo] = useState(
    provider?.oidc?.fetchUserInfo ?? true,
  );
  const [rpInitiatedLogout, setRpInitiatedLogout] = useState(
    provider?.oidc?.rpInitiatedLogout ?? false,
  );

  const [jitProvisioning, setJitProvisioning] = useState(
    provider?.jitProvisioning ?? true,
  );
  const [linkByVerifiedEmail, setLinkByVerifiedEmail] = useState(
    provider?.linkByVerifiedEmail ?? false,
  );
  const [trustUnverifiedEmail, setTrustUnverifiedEmail] = useState(
    provider?.trustUnverifiedEmail ?? false,
  );
  const [allowedDomainsText, setAllowedDomainsText] = useState(
    provider ? provider.allowedEmailDomains.join(', ') : '',
  );
  const [emailClaim, setEmailClaim] = useState(
    provider?.claimMapping.email ?? 'email',
  );
  const [nameClaim, setNameClaim] = useState(
    provider?.claimMapping.name ?? 'name',
  );
  const [groupsClaim, setGroupsClaim] = useState(
    provider?.claimMapping.groups ?? 'groups',
  );
  const [defaultTeamId, setDefaultTeamId] = useState<string | null>(
    provider?.defaultTeamId ?? null,
  );
  const [defaultRoleIds, setDefaultRoleIds] = useState<string[]>(
    provider?.defaultRoleIds ?? ['viewer'],
  );
  const [groupMappings, setGroupMappings] = useState<GroupMappingRule[]>(
    provider?.groupMappings ?? [],
  );
  const [testBanner, setTestBanner] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  const parsedScopes = scopesText
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const parsedDomains = allowedDomainsText
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);

  const handleTestDiscovery = () => {
    setTestBanner(null);
    testUnsaved.mutate(
      {
        type: 'oidc',
        oidc: {
          issuerUrl: issuerUrl.trim(),
          ...(discoveryUrl.trim() ? { discoveryUrl: discoveryUrl.trim() } : {}),
          clientId: clientId.trim() || 'discovery-probe',
          clientAuthMethod,
          ...(clientSecret ? { clientSecret } : {}),
          ...(privateKeyJwt ? { privateKeyJwt } : {}),
          privateKeyJwtAlg: 'RS256',
          scopes: parsedScopes.length ? parsedScopes : ['openid'],
          fetchUserInfo,
          idTokenSigningAlgs: parseSigningAlgs(signingAlgs),
          rpInitiatedLogout,
        },
      },
      {
        onSuccess: res => {
          setTestBanner({
            ok: res.ok,
            message: res.ok
              ? `Connected to ${res.issuer} (${res.jwksKeyCount ?? 0} JWKS signing keys)`
              : (res.error ?? 'Discovery check failed'),
          });
        },
        onError: async err => {
          setTestBanner({
            ok: false,
            message: await readTeamErrorMessage(err, 'Discovery check failed'),
          });
        },
      },
    );
  };

  const handleSave = () => {
    const cleanRules = groupMappings.filter(
      r => r.groupPattern.trim().length > 0 && r.teamId,
    );
    const common = {
      name: name.trim(),
      buttonLabel: buttonLabel.trim() || undefined,
      enabled,
      order,
      jitProvisioning,
      linkByVerifiedEmail,
      trustUnverifiedEmail,
      allowedEmailDomains: parsedDomains,
      claimMapping: {
        subject: provider?.claimMapping.subject ?? 'sub',
        email: emailClaim.trim() || 'email',
        emailVerified: provider?.claimMapping.emailVerified ?? 'email_verified',
        name: nameClaim.trim() || 'name',
        groups: groupsClaim.trim() || 'groups',
        extraAttributes: provider?.claimMapping.extraAttributes ?? {},
      },
      groupMappings: cleanRules,
      defaultTeamId: defaultTeamId ?? null,
      defaultRoleIds,
    };

    const oidcPayload = {
      issuerUrl: issuerUrl.trim(),
      ...(discoveryUrl.trim() ? { discoveryUrl: discoveryUrl.trim() } : {}),
      clientId: clientId.trim(),
      clientAuthMethod,
      ...(clientSecret ? { clientSecret } : {}),
      ...(privateKeyJwt ? { privateKeyJwt } : {}),
      ...(privateKeyJwtKid.trim()
        ? { privateKeyJwtKid: privateKeyJwtKid.trim() }
        : {}),
      privateKeyJwtAlg: 'RS256' as const,
      scopes: parsedScopes.includes('openid')
        ? parsedScopes
        : ['openid', ...parsedScopes],
      fetchUserInfo,
      idTokenSigningAlgs: parseSigningAlgs(signingAlgs),
      rpInitiatedLogout,
    };

    const onError = async (err: unknown, fallback: string) =>
      notifications.show({
        color: 'red',
        message: await readTeamErrorMessage(err, fallback),
      });

    if (provider) {
      const body: UpdateAuthProviderBody = { ...common, oidc: oidcPayload };
      updateProvider.mutate(
        { id: provider.id, body },
        {
          onSuccess: () => {
            notifications.show({
              color: 'green',
              message: `Updated SSO provider "${common.name}"`,
            });
            onClose();
          },
          onError: err => onError(err, 'Failed to update provider'),
        },
      );
    } else {
      const body: CreateAuthProviderBody = {
        type: 'oidc',
        ...common,
        oidc: oidcPayload,
      };
      createProvider.mutate(body, {
        onSuccess: () => {
          notifications.show({
            color: 'green',
            message: `Created SSO provider "${common.name}"`,
          });
          onClose();
        },
        onError: err => onError(err, 'Failed to create provider'),
      });
    }
  };

  const isSaving = createProvider.isPending || updateProvider.isPending;

  return (
    <Stack gap="md">
      <Tabs value={tab} onChange={v => v && setTab(v)}>
        <Tabs.List mb="sm">
          <Tabs.Tab value="connection">Connection</Tabs.Tab>
          <Tabs.Tab value="claims">Claims and provisioning</Tabs.Tab>
          <Tabs.Tab value="groups">Group mappings</Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="connection">
          <SsoConnectionTabPanel
            name={name}
            setName={setName}
            buttonLabel={buttonLabel}
            setButtonLabel={setButtonLabel}
            issuerUrl={issuerUrl}
            setIssuerUrl={setIssuerUrl}
            clientId={clientId}
            setClientId={setClientId}
            clientAuthMethod={clientAuthMethod}
            setClientAuthMethod={setClientAuthMethod}
            clientSecret={clientSecret}
            setClientSecret={setClientSecret}
            hasStoredClientSecret={Boolean(provider?.oidc?.hasClientSecret)}
            privateKeyJwt={privateKeyJwt}
            setPrivateKeyJwt={setPrivateKeyJwt}
            hasStoredPrivateKeyJwt={Boolean(provider?.oidc?.hasPrivateKeyJwt)}
            privateKeyJwtKid={privateKeyJwtKid}
            setPrivateKeyJwtKid={setPrivateKeyJwtKid}
            scopesText={scopesText}
            setScopesText={setScopesText}
            signingAlgs={signingAlgs}
            setSigningAlgs={setSigningAlgs}
            discoveryUrl={discoveryUrl}
            setDiscoveryUrl={setDiscoveryUrl}
            enabled={enabled}
            setEnabled={setEnabled}
            fetchUserInfo={fetchUserInfo}
            setFetchUserInfo={setFetchUserInfo}
            rpInitiatedLogout={rpInitiatedLogout}
            setRpInitiatedLogout={setRpInitiatedLogout}
            order={order}
            setOrder={setOrder}
            testBanner={testBanner}
          />
        </Tabs.Panel>

        <Tabs.Panel value="claims">
          <SsoClaimsTabPanel
            emailClaim={emailClaim}
            setEmailClaim={setEmailClaim}
            nameClaim={nameClaim}
            setNameClaim={setNameClaim}
            groupsClaim={groupsClaim}
            setGroupsClaim={setGroupsClaim}
            allowedDomainsText={allowedDomainsText}
            setAllowedDomainsText={setAllowedDomainsText}
            defaultTeamId={defaultTeamId}
            setDefaultTeamId={setDefaultTeamId}
            defaultRoleIds={defaultRoleIds}
            setDefaultRoleIds={setDefaultRoleIds}
            jitProvisioning={jitProvisioning}
            setJitProvisioning={setJitProvisioning}
            linkByVerifiedEmail={linkByVerifiedEmail}
            setLinkByVerifiedEmail={setLinkByVerifiedEmail}
            trustUnverifiedEmail={trustUnverifiedEmail}
            setTrustUnverifiedEmail={setTrustUnverifiedEmail}
            teamOptions={teamOptions}
            roleOptions={roleOptions}
          />
        </Tabs.Panel>

        <Tabs.Panel value="groups">
          <SsoGroupMappingsEditor
            rules={groupMappings}
            onChange={setGroupMappings}
            teamOptions={teamOptions}
            roleOptions={roleOptions}
          />
        </Tabs.Panel>
      </Tabs>

      <Group justify="space-between" pt="xs">
        <Button
          data-testid="sso-test-discovery-button"
          variant="secondary"
          loading={testUnsaved.isPending}
          disabled={!issuerUrl.trim()}
          onClick={handleTestDiscovery}
        >
          Test discovery
        </Button>
        <Group gap="xs">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            data-testid="sso-save-provider-button"
            variant="primary"
            loading={isSaving}
            disabled={!name.trim() || !issuerUrl.trim() || !clientId.trim()}
            onClick={handleSave}
          >
            {provider ? 'Save changes' : 'Create provider'}
          </Button>
        </Group>
      </Group>
    </Stack>
  );
}

export function SsoProviderEditorModal({
  opened,
  provider,
  onClose,
  teamOptions,
  roleOptions,
}: SsoProviderEditorModalProps) {
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      size="xl"
      centered
      title={
        provider ? `Edit OIDC provider — ${provider.name}` : 'Add OIDC provider'
      }
    >
      {opened && (
        <SsoProviderEditorForm
          key={provider?.id ?? 'new'}
          provider={provider}
          onClose={onClose}
          teamOptions={teamOptions}
          roleOptions={roleOptions}
        />
      )}
    </Modal>
  );
}
