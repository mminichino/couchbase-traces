import { inflateRawSync } from 'node:zlib';

import {
  generateServiceProviderMetadata,
  type Profile,
  SAML,
  type SamlConfig,
  ValidateInResponseTo,
} from '@node-saml/node-saml';
import type { Request } from 'express';

import {
  decryptSamlSecrets,
  type IAuthProvider,
} from '@/metadata/repos/authProviders';
import type { MetaKv } from '@/metadata/types';

import { SsoProtocolError } from './oidcProvider';
import { resolvePublicAuthCallbackUrl, sanitizeReturnTo } from './policy';
import {
  assertVerifiedDestinationAndRecipient,
  samlProfileToClaims,
  selectWorkingDecryptionKey,
} from './samlAssertions';
import {
  consumeSamlRelayState,
  CouchbaseSamlCacheProvider,
  createSamlRelayState,
  SAML_REQUEST_TTL_MS,
} from './samlCache';
import { normalizeCertificatePem } from './samlCrypto';
import {
  assertNoDisallowedSamlAlgorithms,
  assertRedirectSigAlgAllowed,
  assertSafeSamlXml,
} from './samlMetadata';

export interface PublicSamlUrls {
  acsUrl: string;
  sloUrl: string;
  metadataUrl: string;
}

export function resolvePublicSamlUrls(
  req: Request,
  provider: Pick<IAuthProvider, '_id' | 'type'>,
): PublicSamlUrls {
  const acsUrl = resolvePublicAuthCallbackUrl(req, {
    _id: provider._id,
    type: 'saml',
  });
  const basePrefix = acsUrl.replace(/\/acs$/, '');
  return {
    acsUrl,
    sloUrl: `${basePrefix}/slo`,
    metadataUrl: `${basePrefix}/metadata`,
  };
}

function mapSamlError(err: unknown): SsoProtocolError {
  if (err instanceof SsoProtocolError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  if (/already been received/i.test(msg)) {
    return new SsoProtocolError('replayed_assertion', msg);
  }
  if (/not yet valid/i.test(msg)) {
    return new SsoProtocolError('assertion_not_yet_valid', msg);
  }
  if (/expired|No valid subject confirmation/i.test(msg)) {
    return new SsoProtocolError('assertion_expired', msg);
  }
  if (/audience/i.test(msg)) {
    return new SsoProtocolError('invalid_audience', msg);
  }
  if (/issuer/i.test(msg)) {
    return new SsoProtocolError('invalid_issuer', msg);
  }
  if (/InResponseTo/i.test(msg)) {
    return new SsoProtocolError('invalid_in_response_to', msg);
  }
  if (/signature/i.test(msg)) {
    return new SsoProtocolError('invalid_signature', msg);
  }
  return new SsoProtocolError('saml_validation_failed', msg);
}

function buildSamlConfig(params: {
  provider: IAuthProvider;
  urls: PublicSamlUrls;
  kv: MetaKv;
  spSigningKeyPem?: string;
  decryptionKeyPem?: string;
}): SamlConfig {
  const saml = params.provider.saml;
  if (!saml) {
    throw new SsoProtocolError(
      'missing_saml_config',
      'Provider has no SAML configuration',
    );
  }
  if (!saml.wantAssertionsSigned && !saml.wantAuthnResponseSigned) {
    throw new SsoProtocolError(
      'unsigned_policy_forbidden',
      'At least one of assertion signing or response signing must be required',
    );
  }
  if (saml.allowIdpInitiated && !saml.defaultRelayState?.trim()) {
    throw new SsoProtocolError(
      'missing_default_relay_state',
      'IdP-initiated login requires a configured defaultRelayState',
    );
  }

  return {
    callbackUrl: params.urls.acsUrl,
    entryPoint: saml.idpSsoUrl,
    logoutUrl: saml.idpSloUrl || saml.idpSsoUrl,
    logoutCallbackUrl: params.urls.sloUrl,
    issuer: saml.spEntityId,
    idpIssuer: saml.idpEntityId,
    audience: saml.spEntityId,
    idpCert: saml.idpCertificatesPem.map(normalizeCertificatePem),
    identifierFormat: saml.nameIdFormat || null,
    wantAssertionsSigned: saml.wantAssertionsSigned,
    wantAuthnResponseSigned: saml.wantAuthnResponseSigned,
    acceptedClockSkewMs: saml.acceptedClockSkewMs,
    rejectReplayedAssertions: true,
    validateInResponseTo: saml.allowIdpInitiated
      ? ValidateInResponseTo.ifPresent
      : ValidateInResponseTo.always,
    requestIdExpirationPeriodMs: SAML_REQUEST_TTL_MS,
    cacheProvider: new CouchbaseSamlCacheProvider(
      params.kv,
      params.provider._id,
    ),
    signatureAlgorithm: 'sha256',
    digestAlgorithm: 'sha256',
    ...(saml.signAuthnRequests && params.spSigningKeyPem
      ? { privateKey: params.spSigningKeyPem }
      : {}),
    ...(saml.spEncryptionEnabled && params.decryptionKeyPem
      ? { decryptionPvk: params.decryptionKeyPem }
      : {}),
  };
}

export async function generateSamlSpMetadataXml(
  provider: IAuthProvider,
  urls: PublicSamlUrls,
): Promise<string> {
  const saml = provider.saml;
  if (!saml) {
    throw new SsoProtocolError(
      'missing_saml_config',
      'Provider has no SAML configuration',
    );
  }
  const secrets = await decryptSamlSecrets(provider);
  const publicCerts = [
    saml.spSigningCertPem ? normalizeCertificatePem(saml.spSigningCertPem) : '',
    saml.spSecondarySigningCertPem
      ? normalizeCertificatePem(saml.spSecondarySigningCertPem)
      : '',
  ].filter(Boolean);

  const canSign = Boolean(secrets.spSigningKeyPem && publicCerts.length > 0);
  const canDecrypt = Boolean(
    saml.spEncryptionEnabled &&
      secrets.spSigningKeyPem &&
      saml.spSigningCertPem,
  );

  let xml = generateServiceProviderMetadata({
    issuer: saml.spEntityId,
    callbackUrl: urls.acsUrl,
    ...(saml.sloEnabled ? { logoutCallbackUrl: urls.sloUrl } : {}),
    identifierFormat: saml.nameIdFormat || null,
    wantAssertionsSigned: saml.wantAssertionsSigned,
    ...(canSign
      ? {
          privateKey: secrets.spSigningKeyPem,
          publicCerts,
          signatureAlgorithm: 'sha256',
          digestAlgorithm: 'sha256',
        }
      : {}),
    ...(canDecrypt
      ? {
          decryptionPvk: secrets.spSigningKeyPem,
          decryptionCert: normalizeCertificatePem(saml.spSigningCertPem!),
        }
      : {}),
  });

  if (!saml.signAuthnRequests) {
    xml = xml.replace(' AuthnRequestsSigned="true"', '');
  }
  if (saml.sloEnabled && xml.includes('<SingleLogoutService ')) {
    const escapedSlo = urls.sloUrl
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;');
    const redirectSlo = `<SingleLogoutService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${escapedSlo}"/>`;
    xml = xml.replace(
      '<SingleLogoutService ',
      `${redirectSlo}<SingleLogoutService `,
    );
  }

  return xml;
}

export async function buildSamlLoginRedirect(params: {
  provider: IAuthProvider;
  urls: PublicSamlUrls;
  kv: MetaKv;
  returnTo: string;
}): Promise<string> {
  const secrets = await decryptSamlSecrets(params.provider);
  const relayToken = await createSamlRelayState(params.kv, {
    providerId: params.provider._id,
    returnTo: params.returnTo,
  });
  const samlClient = new SAML(
    buildSamlConfig({
      provider: params.provider,
      urls: params.urls,
      kv: params.kv,
      spSigningKeyPem: secrets.spSigningKeyPem,
    }),
  );
  return samlClient.getAuthorizeUrlAsync(relayToken, undefined, {});
}

export interface ValidatedSamlAcsResult {
  claims: Record<string, unknown>;
  nameId?: string;
  sessionIndex?: string;
  returnTo: string;
}

export async function validateSamlPostAcs(params: {
  provider: IAuthProvider;
  urls: PublicSamlUrls;
  kv: MetaKv;
  rawSamlResponse: string;
  rawRelayState?: string;
}): Promise<ValidatedSamlAcsResult> {
  const saml = params.provider.saml;
  if (!saml) {
    throw new SsoProtocolError(
      'missing_saml_config',
      'Provider has no SAML configuration',
    );
  }
  if (!params.rawSamlResponse || typeof params.rawSamlResponse !== 'string') {
    throw new SsoProtocolError(
      'missing_saml_response',
      'Missing SAMLResponse parameter in POST body',
    );
  }

  const outerXml = Buffer.from(params.rawSamlResponse, 'base64').toString(
    'utf8',
  );
  assertSafeSamlXml(outerXml);
  assertNoDisallowedSamlAlgorithms(outerXml, saml.allowSha1Signatures);

  const secrets = await decryptSamlSecrets(params.provider);
  const decryptionKeyPem = saml.spEncryptionEnabled
    ? await selectWorkingDecryptionKey(
        outerXml,
        saml.allowSha1Signatures,
        secrets.spSigningKeyPem,
        secrets.spSecondarySigningKeyPem,
      )
    : undefined;

  const samlClient = new SAML(
    buildSamlConfig({
      provider: params.provider,
      urls: params.urls,
      kv: params.kv,
      spSigningKeyPem: secrets.spSigningKeyPem,
      decryptionKeyPem,
    }),
  );

  let profile: Profile | null;
  try {
    const validated = await samlClient.validatePostResponseAsync({
      SAMLResponse: params.rawSamlResponse,
    });
    profile = validated.profile;
  } catch (err) {
    throw mapSamlError(err);
  }

  if (!profile) {
    throw new SsoProtocolError(
      'missing_assertion',
      'SAML response did not yield a verified user assertion',
    );
  }

  const verifiedAssertionXml = profile.getAssertionXml?.() ?? '';
  if (verifiedAssertionXml) {
    assertSafeSamlXml(verifiedAssertionXml);
    assertNoDisallowedSamlAlgorithms(
      verifiedAssertionXml,
      saml.allowSha1Signatures,
    );
  }

  assertVerifiedDestinationAndRecipient({
    outerXml,
    verifiedAssertionObj: profile.getAssertion?.(),
    expectedAcsUrl: params.urls.acsUrl,
    acceptedClockSkewMs: saml.acceptedClockSkewMs,
  });

  const verifiedInResponseTo = (profile as Profile & { inResponseTo?: string })
    .inResponseTo;

  let returnTo = '/search';
  if (verifiedInResponseTo) {
    const relayDoc = await consumeSamlRelayState(
      params.kv,
      params.rawRelayState,
      params.provider._id,
    );
    returnTo = sanitizeReturnTo(relayDoc?.returnTo ?? '/search');
  } else {
    if (!saml.allowIdpInitiated) {
      throw new SsoProtocolError(
        'unsolicited_response_denied',
        'IdP-initiated SAML login is disabled for this provider',
      );
    }
    returnTo = sanitizeReturnTo(
      params.rawRelayState || saml.defaultRelayState || '/search',
    );
  }

  return {
    claims: samlProfileToClaims(profile),
    nameId: profile.nameID,
    sessionIndex: profile.sessionIndex,
    returnTo,
  };
}

export async function buildSamlSpLogoutRedirect(params: {
  provider: IAuthProvider;
  urls: PublicSamlUrls;
  kv: MetaKv;
  nameId?: string;
  sessionIndex?: string;
}): Promise<string | null> {
  const saml = params.provider.saml;
  if (!saml || !saml.sloEnabled || !saml.idpSloUrl || !params.nameId) {
    return null;
  }
  const secrets = await decryptSamlSecrets(params.provider);
  const samlClient = new SAML(
    buildSamlConfig({
      provider: params.provider,
      urls: params.urls,
      kv: params.kv,
      spSigningKeyPem: secrets.spSigningKeyPem,
    }),
  );
  const logoutProfile: Profile = {
    issuer: saml.spEntityId,
    nameID: params.nameId,
    nameIDFormat:
      saml.nameIdFormat ||
      'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
    ...(params.sessionIndex ? { sessionIndex: params.sessionIndex } : {}),
  };
  return samlClient.getLogoutUrlAsync(logoutProfile, '', {});
}

export async function handleSamlSloMessage(params: {
  provider: IAuthProvider;
  urls: PublicSamlUrls;
  kv: MetaKv;
  method: 'GET' | 'POST';
  rawQuery: string;
  body: Record<string, unknown>;
}): Promise<
  | { kind: 'idp_logout_request'; redirectUrl: string }
  | { kind: 'logout_response' }
> {
  const saml = params.provider.saml;
  if (!saml || !saml.sloEnabled) {
    throw new SsoProtocolError(
      'slo_disabled',
      'Single Logout is disabled for this SAML provider',
    );
  }
  const secrets = await decryptSamlSecrets(params.provider);
  const samlClient = new SAML(
    buildSamlConfig({
      provider: params.provider,
      urls: params.urls,
      kv: params.kv,
      spSigningKeyPem: secrets.spSigningKeyPem,
    }),
  );

  try {
    if (params.method === 'GET') {
      assertRedirectSigAlgAllowed(params.rawQuery, saml.allowSha1Signatures);
      const queryParams = new URLSearchParams(params.rawQuery);
      const rawMsg =
        queryParams.get('SAMLRequest') ?? queryParams.get('SAMLResponse');
      if (rawMsg) {
        const inflated = inflateRawSync(Buffer.from(rawMsg, 'base64')).toString(
          'utf8',
        );
        assertSafeSamlXml(inflated);
      }
      const res = await samlClient.validateRedirectAsync(params.rawQuery);
      if (res.profile) {
        const respUrl = await samlClient.getLogoutResponseUrlAsync(
          res.profile,
          res.relayState ?? '',
          {},
          true,
        );
        return { kind: 'idp_logout_request', redirectUrl: respUrl };
      }
      return { kind: 'logout_response' };
    }

    const postReq =
      typeof params.body.SAMLRequest === 'string'
        ? params.body.SAMLRequest
        : '';
    const postResp =
      typeof params.body.SAMLResponse === 'string'
        ? params.body.SAMLResponse
        : '';
    const relayState =
      typeof params.body.RelayState === 'string' ? params.body.RelayState : '';

    if (postReq) {
      const xml = Buffer.from(postReq, 'base64').toString('utf8');
      assertSafeSamlXml(xml);
      assertNoDisallowedSamlAlgorithms(xml, saml.allowSha1Signatures);
      const res = await samlClient.validatePostRequestAsync({
        SAMLRequest: postReq,
      });
      const respUrl = await samlClient.getLogoutResponseUrlAsync(
        res.profile,
        relayState,
        {},
        true,
      );
      return { kind: 'idp_logout_request', redirectUrl: respUrl };
    }

    if (postResp) {
      const xml = Buffer.from(postResp, 'base64').toString('utf8');
      assertSafeSamlXml(xml);
      assertNoDisallowedSamlAlgorithms(xml, saml.allowSha1Signatures);
      await samlClient.validatePostResponseAsync({ SAMLResponse: postResp });
      return { kind: 'logout_response' };
    }

    throw new SsoProtocolError(
      'missing_slo_payload',
      'Missing SAMLRequest or SAMLResponse in SLO request',
    );
  } catch (err) {
    throw mapSamlError(err);
  }
}
