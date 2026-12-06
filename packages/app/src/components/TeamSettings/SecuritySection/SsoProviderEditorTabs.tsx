import type { OidcClientAuthMethod } from '@couchbase-traces/common-utils/dist/sso';
import {
  Alert,
  Checkbox,
  Group,
  MultiSelect,
  NumberInput,
  PasswordInput,
  Select,
  Stack,
  Textarea,
  TextInput,
} from '@mantine/core';

export type OptionItem = { value: string; label: string };

export const AUTH_METHOD_OPTIONS: OptionItem[] = [
  { value: 'client_secret_basic', label: 'Client secret basic (HTTP Basic)' },
  { value: 'client_secret_post', label: 'Client secret post (form body)' },
  { value: 'private_key_jwt', label: 'Private key JWT (RFC 7523)' },
];

export const SIGNING_ALG_OPTIONS: OptionItem[] = [
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'ES256',
  'ES384',
  'ES512',
].map(v => ({ value: v, label: v }));

export type SsoConnectionTabProps = {
  name: string;
  setName: (v: string) => void;
  buttonLabel: string;
  setButtonLabel: (v: string) => void;
  issuerUrl: string;
  setIssuerUrl: (v: string) => void;
  clientId: string;
  setClientId: (v: string) => void;
  clientAuthMethod: OidcClientAuthMethod;
  setClientAuthMethod: (v: OidcClientAuthMethod) => void;
  clientSecret: string;
  setClientSecret: (v: string) => void;
  hasStoredClientSecret: boolean;
  privateKeyJwt: string;
  setPrivateKeyJwt: (v: string) => void;
  hasStoredPrivateKeyJwt: boolean;
  privateKeyJwtKid: string;
  setPrivateKeyJwtKid: (v: string) => void;
  scopesText: string;
  setScopesText: (v: string) => void;
  signingAlgs: string[];
  setSigningAlgs: (v: string[]) => void;
  discoveryUrl: string;
  setDiscoveryUrl: (v: string) => void;
  enabled: boolean;
  setEnabled: (v: boolean) => void;
  fetchUserInfo: boolean;
  setFetchUserInfo: (v: boolean) => void;
  rpInitiatedLogout: boolean;
  setRpInitiatedLogout: (v: boolean) => void;
  order: number;
  setOrder: (v: number) => void;
  testBanner: { ok: boolean; message: string } | null;
};

export function SsoConnectionTabPanel(props: SsoConnectionTabProps) {
  return (
    <Stack gap="sm">
      <Group grow>
        <TextInput
          data-testid="sso-provider-name-input"
          label="Provider name"
          placeholder="Okta"
          value={props.name}
          onChange={e => props.setName(e.currentTarget.value)}
        />
        <TextInput
          label="Login button label"
          placeholder={
            props.name ? `Continue with ${props.name}` : 'Continue with SSO'
          }
          value={props.buttonLabel}
          onChange={e => props.setButtonLabel(e.currentTarget.value)}
        />
      </Group>
      <Group grow>
        <TextInput
          data-testid="sso-issuer-url-input"
          label="Issuer URL"
          placeholder="https://acme.okta.com/oauth2/default"
          value={props.issuerUrl}
          onChange={e => props.setIssuerUrl(e.currentTarget.value)}
        />
        <TextInput
          data-testid="sso-client-id-input"
          label="Client ID"
          value={props.clientId}
          onChange={e => props.setClientId(e.currentTarget.value)}
        />
      </Group>
      <Select
        label="Token endpoint authentication"
        data={AUTH_METHOD_OPTIONS}
        value={props.clientAuthMethod}
        onChange={v => {
          if (
            v === 'client_secret_basic' ||
            v === 'client_secret_post' ||
            v === 'private_key_jwt'
          ) {
            props.setClientAuthMethod(v);
          }
        }}
      />
      {props.clientAuthMethod === 'private_key_jwt' ? (
        <Group grow align="flex-start">
          <Textarea
            label="Client private key (PKCS#8 PEM)"
            placeholder={
              props.hasStoredPrivateKeyJwt
                ? 'Private key stored — leave blank to keep existing'
                : '-----BEGIN PRIVATE KEY-----'
            }
            minRows={3}
            value={props.privateKeyJwt}
            onChange={e => props.setPrivateKeyJwt(e.currentTarget.value)}
          />
          <TextInput
            label="Private key ID (kid)"
            placeholder="Optional JWKS key ID"
            value={props.privateKeyJwtKid}
            onChange={e => props.setPrivateKeyJwtKid(e.currentTarget.value)}
          />
        </Group>
      ) : (
        <PasswordInput
          data-testid="sso-client-secret-input"
          label="Client secret"
          placeholder={
            props.hasStoredClientSecret
              ? 'Secret stored — leave blank to keep existing'
              : 'Enter OIDC client secret'
          }
          value={props.clientSecret}
          onChange={e => props.setClientSecret(e.currentTarget.value)}
        />
      )}
      <Group grow>
        <TextInput
          label="Scopes (comma-separated)"
          value={props.scopesText}
          onChange={e => props.setScopesText(e.currentTarget.value)}
        />
        <MultiSelect
          label="Allowed ID token signing algorithms"
          data={SIGNING_ALG_OPTIONS}
          value={props.signingAlgs}
          onChange={props.setSigningAlgs}
        />
      </Group>
      <TextInput
        label="Discovery URL override (optional)"
        placeholder="Defaults to <issuer>/.well-known/openid-configuration"
        value={props.discoveryUrl}
        onChange={e => props.setDiscoveryUrl(e.currentTarget.value)}
      />
      <Group gap="lg">
        <Checkbox
          label="Enabled"
          checked={props.enabled}
          onChange={e => props.setEnabled(e.currentTarget.checked)}
        />
        <Checkbox
          label="Fetch UserInfo endpoint claims"
          checked={props.fetchUserInfo}
          onChange={e => props.setFetchUserInfo(e.currentTarget.checked)}
        />
        <Checkbox
          label="RP-initiated logout at IdP"
          checked={props.rpInitiatedLogout}
          onChange={e => props.setRpInitiatedLogout(e.currentTarget.checked)}
        />
        <NumberInput
          label="Display order"
          w={120}
          min={0}
          max={1000}
          value={props.order}
          onChange={v => props.setOrder(typeof v === 'number' ? v : 0)}
        />
      </Group>
      {props.testBanner && (
        <Alert color={props.testBanner.ok ? 'green' : 'red'} py="xs">
          {props.testBanner.message}
        </Alert>
      )}
    </Stack>
  );
}

export type SsoClaimsTabProps = {
  subjectClaim: string;
  setSubjectClaim: (v: string) => void;
  emailClaim: string;
  setEmailClaim: (v: string) => void;
  nameClaim: string;
  setNameClaim: (v: string) => void;
  groupsClaim: string;
  setGroupsClaim: (v: string) => void;
  allowedDomainsText: string;
  setAllowedDomainsText: (v: string) => void;
  defaultTeamId: string | null;
  setDefaultTeamId: (v: string | null) => void;
  defaultRoleIds: string[];
  setDefaultRoleIds: (v: string[]) => void;
  jitProvisioning: boolean;
  setJitProvisioning: (v: boolean) => void;
  linkByVerifiedEmail: boolean;
  setLinkByVerifiedEmail: (v: boolean) => void;
  trustUnverifiedEmail: boolean;
  setTrustUnverifiedEmail: (v: boolean) => void;
  teamOptions: OptionItem[];
  roleOptions: OptionItem[];
};

export function SsoClaimsTabPanel(props: SsoClaimsTabProps) {
  return (
    <Stack gap="sm">
      <Group grow>
        <TextInput
          label="Subject claim path"
          value={props.subjectClaim}
          onChange={e => props.setSubjectClaim(e.currentTarget.value)}
        />
        <TextInput
          label="Email claim path"
          value={props.emailClaim}
          onChange={e => props.setEmailClaim(e.currentTarget.value)}
        />
        <TextInput
          label="Display name claim path"
          value={props.nameClaim}
          onChange={e => props.setNameClaim(e.currentTarget.value)}
        />
        <TextInput
          label="Groups claim path"
          value={props.groupsClaim}
          onChange={e => props.setGroupsClaim(e.currentTarget.value)}
        />
      </Group>
      <TextInput
        label="Allowed email domains (comma-separated, optional)"
        placeholder="example.com, corp.example.com"
        value={props.allowedDomainsText}
        onChange={e => props.setAllowedDomainsText(e.currentTarget.value)}
      />
      <Group grow>
        <Select
          label="Fallback default team (when no group rule matches)"
          clearable
          placeholder="None — deny login if no group matches"
          data={props.teamOptions}
          value={props.defaultTeamId}
          onChange={props.setDefaultTeamId}
        />
        <MultiSelect
          label="Fallback default roles"
          data={props.roleOptions}
          value={props.defaultRoleIds}
          onChange={props.setDefaultRoleIds}
        />
      </Group>
      <Stack gap="xs">
        <Checkbox
          label="Just-in-time (JIT) account provisioning on first SSO login"
          checked={props.jitProvisioning}
          onChange={e => props.setJitProvisioning(e.currentTarget.checked)}
        />
        <Checkbox
          label="Link existing local account when IdP reports a verified matching email"
          checked={props.linkByVerifiedEmail}
          onChange={e => props.setLinkByVerifiedEmail(e.currentTarget.checked)}
        />
        <Checkbox
          label="Trust unverified email claims (only for enterprise IdPs that omit email_verified)"
          checked={props.trustUnverifiedEmail}
          onChange={e => props.setTrustUnverifiedEmail(e.currentTarget.checked)}
        />
      </Stack>
    </Stack>
  );
}
