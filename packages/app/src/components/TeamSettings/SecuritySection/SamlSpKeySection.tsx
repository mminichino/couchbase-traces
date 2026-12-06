import {
  Button,
  Divider,
  Group,
  Stack,
  Textarea,
  TextInput,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';

import { readTeamErrorMessage } from '@/components/TeamSettings/TeamsManagementSection';
import { useGenerateSamlSpKeypair } from '@/sso';

import type { SamlFormState } from './SamlConnectionTabPanel';

type SamlSpKeySectionProps = {
  providerName: string;
  saml: SamlFormState;
  setSaml: (patch: Partial<SamlFormState>) => void;
};

export function SamlSpKeySection({
  providerName,
  saml,
  setSaml,
}: SamlSpKeySectionProps) {
  const generateKeypair = useGenerateSamlSpKeypair();

  const handleGenerateKeypair = (rollover: boolean) => {
    generateKeypair.mutate(
      {
        commonName: providerName.trim() || 'Couchbase Traces SAML SP',
        validityDays: 1095,
      },
      {
        onSuccess: res => {
          if (rollover && saml.spSigningCertPem.trim()) {
            setSaml({
              spSecondarySigningCertPem: saml.spSigningCertPem,
              ...(saml.spSigningKeyPem
                ? { spSecondarySigningKeyPem: saml.spSigningKeyPem }
                : {}),
              spSigningKeyPem: res.data.privateKeyPem,
              spSigningCertPem: res.data.certificatePem,
              signAuthnRequests: true,
            });
            notifications.show({
              color: 'green',
              message:
                'Generated new primary SP certificate and moved previous certificate to secondary slot for rollover',
            });
          } else {
            setSaml({
              spSigningKeyPem: res.data.privateKeyPem,
              spSigningCertPem: res.data.certificatePem,
              signAuthnRequests: true,
            });
            notifications.show({
              color: 'green',
              message: `Generated SP signing key pair (${res.data.fingerprintSha256.slice(0, 23)}...)`,
            });
          }
        },
        onError: async err =>
          notifications.show({
            color: 'red',
            message: await readTeamErrorMessage(
              err,
              'Failed to generate SP key pair',
            ),
          }),
      },
    );
  };

  return (
    <>
      <Divider
        label="Service provider (SP) and security"
        labelPosition="left"
      />
      <Group align="flex-end">
        <TextInput
          style={{ flex: 1 }}
          data-testid="saml-sp-entity-id-input"
          label="SP entity ID (Audience)"
          value={saml.spEntityId}
          onChange={e => setSaml({ spEntityId: e.currentTarget.value })}
        />
        <Button
          variant="secondary"
          loading={generateKeypair.isPending}
          onClick={() => handleGenerateKeypair(false)}
        >
          Generate SP key pair
        </Button>
        {Boolean(saml.spSigningCertPem.trim()) && (
          <Button
            variant="secondary"
            loading={generateKeypair.isPending}
            onClick={() => handleGenerateKeypair(true)}
          >
            Roll over certificate
          </Button>
        )}
      </Group>

      {(Boolean(saml.spSigningCertPem) || saml.hasStoredPrimaryKey) && (
        <Group grow align="flex-start">
          <Textarea
            label="SP primary certificate (PEM)"
            minRows={2}
            value={saml.spSigningCertPem}
            onChange={e => setSaml({ spSigningCertPem: e.currentTarget.value })}
          />
          {saml.spSecondarySigningCertPem && (
            <Stack gap={4}>
              <Textarea
                label="SP secondary rollover certificate (active)"
                minRows={2}
                readOnly
                value={saml.spSecondarySigningCertPem}
              />
              <Button
                size="compact-xs"
                variant="secondary"
                onClick={() =>
                  setSaml({
                    spSecondarySigningCertPem: null,
                    spSecondarySigningKeyPem: null,
                  })
                }
              >
                Retire secondary certificate
              </Button>
            </Stack>
          )}
        </Group>
      )}
    </>
  );
}
