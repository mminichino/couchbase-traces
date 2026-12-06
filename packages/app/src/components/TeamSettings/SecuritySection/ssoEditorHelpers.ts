import {
  type AuthProviderApi,
  type OidcSigningAlg,
  OidcSigningAlgSchema,
  type SamlProviderInput,
} from '@couchbase-traces/common-utils/dist/sso';

import {
  type SamlFormState,
  splitCertificatePems,
} from './SamlConnectionTabPanel';

export function parseSigningAlgs(values: string[]): OidcSigningAlg[] {
  const valid: OidcSigningAlg[] = [];
  for (const v of values) {
    const parsed = OidcSigningAlgSchema.safeParse(v);
    if (parsed.success) {
      valid.push(parsed.data);
    }
  }
  return valid.length > 0 ? valid : ['RS256'];
}

export function buildInitialSamlState(
  provider: AuthProviderApi | null,
): SamlFormState {
  const defaultOrigin =
    typeof window !== 'undefined'
      ? window.location.origin
      : 'https://traces.example.com';
  const s = provider?.saml;
  return {
    idpEntityId: s?.idpEntityId ?? '',
    idpSsoUrl: s?.idpSsoUrl ?? '',
    idpSloUrl: s?.idpSloUrl ?? '',
    idpMetadataUrl: s?.idpMetadataUrl ?? '',
    idpCertificatesText: s ? s.idpCertificatesPem.join('\n\n') : '',
    spEntityId: s?.spEntityId ?? `${defaultOrigin}/saml/sp`,
    spSigningKeyPem: '',
    spSigningCertPem: s?.spSigningCertPem ?? '',
    spSecondarySigningKeyPem: null,
    spSecondarySigningCertPem: s?.spSecondarySigningCertPem ?? null,
    hasStoredPrimaryKey: Boolean(s?.hasSpSigningKey),
    hasStoredSecondaryKey: Boolean(s?.hasSpSecondarySigningKey),
    nameIdFormat:
      s?.nameIdFormat ??
      'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
    wantAssertionsSigned: s?.wantAssertionsSigned ?? true,
    wantAuthnResponseSigned: s?.wantAuthnResponseSigned ?? false,
    signAuthnRequests: s?.signAuthnRequests ?? false,
    spEncryptionEnabled: s?.spEncryptionEnabled ?? false,
    sloEnabled: s?.sloEnabled ?? false,
    allowIdpInitiated: s?.allowIdpInitiated ?? false,
    defaultRelayState: s?.defaultRelayState ?? '/search',
    acceptedClockSkewSec: Math.round((s?.acceptedClockSkewMs ?? 60_000) / 1000),
  };
}

export function buildSamlPayloadFromForm(
  saml: SamlFormState,
  existing: AuthProviderApi | null,
): SamlProviderInput {
  const certs = splitCertificatePems(saml.idpCertificatesText);
  const secondaryCleared =
    Boolean(existing?.saml?.spSecondarySigningCertPem) &&
    saml.spSecondarySigningCertPem === null;
  return {
    idpEntityId: saml.idpEntityId.trim(),
    idpSsoUrl: saml.idpSsoUrl.trim(),
    ...(saml.idpSloUrl.trim() ? { idpSloUrl: saml.idpSloUrl.trim() } : {}),
    ...(saml.idpMetadataUrl.trim()
      ? { idpMetadataUrl: saml.idpMetadataUrl.trim() }
      : {}),
    idpCertificatesPem: certs,
    spEntityId: saml.spEntityId.trim(),
    ...(saml.spSigningKeyPem ? { spSigningKeyPem: saml.spSigningKeyPem } : {}),
    ...(saml.spSigningCertPem.trim()
      ? { spSigningCertPem: saml.spSigningCertPem.trim() }
      : {}),
    ...(saml.spSecondarySigningKeyPem
      ? { spSecondarySigningKeyPem: saml.spSecondarySigningKeyPem }
      : secondaryCleared
        ? { spSecondarySigningKeyPem: null }
        : {}),
    ...(saml.spSecondarySigningCertPem
      ? { spSecondarySigningCertPem: saml.spSecondarySigningCertPem }
      : secondaryCleared
        ? { spSecondarySigningCertPem: null }
        : {}),
    nameIdFormat:
      saml.nameIdFormat.trim() ||
      'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
    wantAssertionsSigned: saml.wantAssertionsSigned,
    wantAuthnResponseSigned: saml.wantAuthnResponseSigned,
    signAuthnRequests: saml.signAuthnRequests,
    spEncryptionEnabled: saml.spEncryptionEnabled,
    allowSha1Signatures: existing?.saml?.allowSha1Signatures ?? false,
    sloEnabled: saml.sloEnabled,
    allowIdpInitiated: saml.allowIdpInitiated,
    ...(saml.allowIdpInitiated
      ? { defaultRelayState: saml.defaultRelayState.trim() || '/search' }
      : {}),
    acceptedClockSkewMs: Math.max(0, saml.acceptedClockSkewSec) * 1000,
  };
}
