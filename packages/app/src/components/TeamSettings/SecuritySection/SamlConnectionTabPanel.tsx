import { useRef } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Divider,
  Group,
  NumberInput,
  Stack,
  Text,
  Textarea,
  TextInput,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';

import { readTeamErrorMessage } from '@/components/TeamSettings/TeamsManagementSection';
import { useParseSamlMetadata } from '@/sso';

import { SamlSpKeySection } from './SamlSpKeySection';

export type SamlFormState = {
  idpEntityId: string;
  idpSsoUrl: string;
  idpSloUrl: string;
  idpMetadataUrl: string;
  idpCertificatesText: string;
  spEntityId: string;
  spSigningKeyPem: string;
  spSigningCertPem: string;
  spSecondarySigningKeyPem: string | null;
  spSecondarySigningCertPem: string | null;
  hasStoredPrimaryKey: boolean;
  hasStoredSecondaryKey: boolean;
  nameIdFormat: string;
  wantAssertionsSigned: boolean;
  wantAuthnResponseSigned: boolean;
  signAuthnRequests: boolean;
  spEncryptionEnabled: boolean;
  sloEnabled: boolean;
  allowIdpInitiated: boolean;
  defaultRelayState: string;
  acceptedClockSkewSec: number;
};

type SamlConnectionTabProps = {
  name: string;
  setName: (v: string) => void;
  buttonLabel: string;
  setButtonLabel: (v: string) => void;
  enabled: boolean;
  setEnabled: (v: boolean) => void;
  order: number;
  setOrder: (v: number) => void;
  saml: SamlFormState;
  setSaml: (patch: Partial<SamlFormState>) => void;
  testBanner: { ok: boolean; message: string } | null;
};

export function splitCertificatePems(raw: string): string[] {
  const matches = raw.match(
    /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/gi,
  );
  if (matches && matches.length > 0) {
    return matches.map(m => m.trim());
  }
  const trimmed = raw.trim();
  return trimmed ? [trimmed] : [];
}

export function SamlConnectionTabPanel(props: SamlConnectionTabProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const parseMetadata = useParseSamlMetadata();
  const { saml, setSaml } = props;

  const applyParsedMetadata = (parsed: {
    idpEntityId: string;
    idpSsoUrl: string;
    idpSloUrl?: string;
    idpCertificatesPem: string[];
    nameIdFormat?: string;
  }) => {
    setSaml({
      idpEntityId: parsed.idpEntityId,
      idpSsoUrl: parsed.idpSsoUrl,
      idpSloUrl: parsed.idpSloUrl ?? saml.idpSloUrl,
      idpCertificatesText: parsed.idpCertificatesPem.join('\n\n'),
      ...(parsed.nameIdFormat ? { nameIdFormat: parsed.nameIdFormat } : {}),
    });
    notifications.show({
      color: 'green',
      message: `Imported IdP metadata for "${parsed.idpEntityId}" (${parsed.idpCertificatesPem.length} certificate${parsed.idpCertificatesPem.length === 1 ? '' : 's'})`,
    });
  };

  const handleFetchMetadataUrl = () => {
    if (!saml.idpMetadataUrl.trim()) return;
    parseMetadata.mutate(
      { metadataUrl: saml.idpMetadataUrl.trim() },
      {
        onSuccess: res => applyParsedMetadata(res.data),
        onError: async err =>
          notifications.show({
            color: 'red',
            message: await readTeamErrorMessage(
              err,
              'Failed to import IdP metadata URL',
            ),
          }),
      },
    );
  };

  const handleUploadMetadataFile = async (file: File | null) => {
    if (!file) return;
    const xml = await file.text();
    parseMetadata.mutate(
      { metadataXml: xml },
      {
        onSuccess: res => applyParsedMetadata(res.data),
        onError: async err =>
          notifications.show({
            color: 'red',
            message: await readTeamErrorMessage(
              err,
              'Failed to parse IdP metadata XML',
            ),
          }),
      },
    );
  };

  return (
    <Stack gap="sm">
      <Group grow>
        <TextInput
          data-testid="sso-provider-name-input"
          label="Provider name"
          placeholder="Okta SAML"
          value={props.name}
          onChange={e => props.setName(e.currentTarget.value)}
        />
        <TextInput
          label="Login button label"
          placeholder={
            props.name ? `Continue with ${props.name}` : 'Continue with SAML'
          }
          value={props.buttonLabel}
          onChange={e => props.setButtonLabel(e.currentTarget.value)}
        />
      </Group>

      <Divider label="Identity provider (IdP) metadata" labelPosition="left" />
      <Group align="flex-end">
        <TextInput
          style={{ flex: 1 }}
          data-testid="saml-metadata-url-input"
          label="IdP metadata URL (optional, for import and refresh)"
          placeholder="https://idp.example.com/saml/metadata"
          value={saml.idpMetadataUrl}
          onChange={e => setSaml({ idpMetadataUrl: e.currentTarget.value })}
        />
        <Button
          variant="secondary"
          loading={parseMetadata.isPending}
          disabled={!saml.idpMetadataUrl.trim()}
          onClick={handleFetchMetadataUrl}
        >
          Import URL
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".xml,text/xml,application/xml"
          style={{ display: 'none' }}
          onChange={e => {
            const f = e.currentTarget.files?.[0] ?? null;
            void handleUploadMetadataFile(f);
            e.currentTarget.value = '';
          }}
        />
        <Button
          variant="secondary"
          onClick={() => fileInputRef.current?.click()}
        >
          Upload XML
        </Button>
      </Group>

      <Group grow>
        <TextInput
          data-testid="saml-idp-entity-id-input"
          label="IdP entity ID (Issuer)"
          placeholder="http://www.okta.com/exk..."
          value={saml.idpEntityId}
          onChange={e => setSaml({ idpEntityId: e.currentTarget.value })}
        />
        <TextInput
          data-testid="saml-idp-sso-url-input"
          label="IdP single sign-on URL"
          placeholder="https://idp.example.com/sso/saml"
          value={saml.idpSsoUrl}
          onChange={e => setSaml({ idpSsoUrl: e.currentTarget.value })}
        />
      </Group>

      <Group grow>
        <TextInput
          label="IdP single logout URL (optional)"
          placeholder="https://idp.example.com/slo/saml"
          value={saml.idpSloUrl}
          onChange={e => setSaml({ idpSloUrl: e.currentTarget.value })}
        />
        <TextInput
          label="NameID format"
          value={saml.nameIdFormat}
          onChange={e => setSaml({ nameIdFormat: e.currentTarget.value })}
        />
      </Group>

      <Textarea
        data-testid="saml-idp-cert-input"
        label="IdP signing X.509 certificate(s) (PEM)"
        placeholder="-----BEGIN CERTIFICATE-----"
        minRows={3}
        value={saml.idpCertificatesText}
        onChange={e => setSaml({ idpCertificatesText: e.currentTarget.value })}
      />

      <SamlSpKeySection
        providerName={props.name}
        saml={saml}
        setSaml={setSaml}
      />

      <Group gap="lg">
        <Checkbox
          label="Enabled"
          checked={props.enabled}
          onChange={e => props.setEnabled(e.currentTarget.checked)}
        />
        <Checkbox
          label="Require signed assertions"
          checked={saml.wantAssertionsSigned}
          onChange={e =>
            setSaml({ wantAssertionsSigned: e.currentTarget.checked })
          }
        />
        <Checkbox
          label="Require signed response"
          checked={saml.wantAuthnResponseSigned}
          onChange={e =>
            setSaml({ wantAuthnResponseSigned: e.currentTarget.checked })
          }
        />
        <Checkbox
          label="Sign AuthnRequests"
          checked={saml.signAuthnRequests}
          onChange={e =>
            setSaml({ signAuthnRequests: e.currentTarget.checked })
          }
        />
        <Checkbox
          label="Decrypt encrypted assertions"
          checked={saml.spEncryptionEnabled}
          onChange={e =>
            setSaml({ spEncryptionEnabled: e.currentTarget.checked })
          }
        />
        <Checkbox
          label="Enable single logout"
          checked={saml.sloEnabled}
          onChange={e => setSaml({ sloEnabled: e.currentTarget.checked })}
        />
      </Group>

      <Group align="flex-end" gap="md">
        <Checkbox
          mb={8}
          label="Allow IdP-initiated login"
          checked={saml.allowIdpInitiated}
          onChange={e =>
            setSaml({ allowIdpInitiated: e.currentTarget.checked })
          }
        />
        {saml.allowIdpInitiated && (
          <TextInput
            style={{ flex: 1 }}
            label="Default relay state path"
            placeholder="/search"
            value={saml.defaultRelayState}
            onChange={e =>
              setSaml({ defaultRelayState: e.currentTarget.value })
            }
          />
        )}
        <NumberInput
          label="Clock skew (s)"
          w={130}
          min={0}
          max={300}
          value={saml.acceptedClockSkewSec}
          onChange={v =>
            setSaml({ acceptedClockSkewSec: typeof v === 'number' ? v : 60 })
          }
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

      {saml.hasStoredPrimaryKey && !saml.spSigningKeyPem && (
        <Text size="xs" c="dimmed">
          Encrypted SP signing private key is stored on the server.
        </Text>
      )}
      {props.testBanner && (
        <Alert color={props.testBanner.ok ? 'green' : 'red'} py="xs">
          {props.testBanner.message}
        </Alert>
      )}
    </Stack>
  );
}
