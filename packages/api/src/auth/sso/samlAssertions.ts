import { promisify } from 'node:util';

import type { Profile } from '@node-saml/node-saml';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import * as xmlenc from 'xml-encryption';

import { SsoProtocolError } from './oidcProvider';
import {
  assertNoDisallowedSamlAlgorithms,
  assertSafeSamlXml,
} from './samlMetadata';

const decryptXmlAsync = promisify(xmlenc.decrypt).bind(xmlenc) as (
  xml: string,
  options: xmlenc.DecryptOptions,
) => Promise<string>;

const BEARER_METHOD = 'urn:oasis:names:tc:SAML:2.0:cm:bearer';

function effectivePort(url: URL): string {
  if (url.port) return url.port;
  if (url.protocol === 'https:') return '443';
  if (url.protocol === 'http:') return '80';
  return '';
}

/**
 * Compares two SAML endpoint URLs per SAML 2.0 Profiles §4.1.4.2 / RFC 3986
 * (scheme + host case-insensitive, default port normalized, path + query exact).
 */
export function urlsMatchForSamlEndpoint(
  expected: string,
  actual: string,
): boolean {
  try {
    const a = new URL(expected);
    const b = new URL(actual);
    return (
      a.protocol.toLowerCase() === b.protocol.toLowerCase() &&
      a.hostname.toLowerCase() === b.hostname.toLowerCase() &&
      effectivePort(a) === effectivePort(b) &&
      a.pathname === b.pathname &&
      a.search === b.search
    );
  } catch {
    return false;
  }
}

function readRootDestination(outerXml: string): string | null {
  const doc = new DOMParser().parseFromString(outerXml, 'text/xml');
  const root = doc?.documentElement;
  if (!root) return null;
  const dest = root.getAttribute('Destination');
  return dest && dest.trim().length > 0 ? dest.trim() : null;
}

type SubjectConfirmationDataXmlJs = {
  $?: {
    Recipient?: string;
    NotBefore?: string;
    NotOnOrAfter?: string;
  };
};

type SubjectConfirmationXmlJs = {
  $?: {
    Method?: string;
  };
  SubjectConfirmationData?: SubjectConfirmationDataXmlJs[];
};

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function extractSubjectConfirmations(
  verifiedAssertionObj: unknown,
): SubjectConfirmationXmlJs[] {
  if (!isPlainRecord(verifiedAssertionObj)) return [];
  const assertion = verifiedAssertionObj.Assertion;
  if (!isPlainRecord(assertion)) return [];
  const subjects = assertion.Subject;
  if (!Array.isArray(subjects) || subjects.length === 0) return [];
  const firstSubject: unknown = subjects[0];
  if (!isPlainRecord(firstSubject)) return [];
  const confirmations = firstSubject.SubjectConfirmation;
  if (!Array.isArray(confirmations)) return [];
  return confirmations.filter((item): item is SubjectConfirmationXmlJs =>
    isPlainRecord(item),
  );
}

/**
 * Enforces strict Destination (on `<Response>`) and Bearer Recipient
 * (on verified `<Assertion><Subject><SubjectConfirmation>`) checks.
 * Note: `@node-saml/node-saml` v5.x only logs deprecation warnings for these;
 * we enforce them as hard security rejections per Phase A10 spec.
 */
export function assertVerifiedDestinationAndRecipient(params: {
  outerXml: string;
  verifiedAssertionObj: Record<string, unknown> | undefined;
  expectedAcsUrl: string;
  acceptedClockSkewMs: number;
  nowMs?: number;
}): void {
  const nowMs = params.nowMs ?? Date.now();
  const outerDestination = readRootDestination(params.outerXml);
  if (
    outerDestination !== null &&
    !urlsMatchForSamlEndpoint(params.expectedAcsUrl, outerDestination)
  ) {
    throw new SsoProtocolError(
      'invalid_destination',
      `SAML Response Destination "${outerDestination}" does not match ACS URL "${params.expectedAcsUrl}"`,
    );
  }

  const subjectConfirmations = extractSubjectConfirmations(
    params.verifiedAssertionObj,
  );
  const bearerConfirmations = subjectConfirmations.filter(
    sc => sc.$?.Method === BEARER_METHOD,
  );

  if (bearerConfirmations.length === 0) {
    throw new SsoProtocolError(
      'invalid_recipient',
      'SAML Assertion does not contain a bearer SubjectConfirmation',
    );
  }

  let hasMatchingTimelyRecipient = false;
  for (const sc of bearerConfirmations) {
    for (const data of sc.SubjectConfirmationData ?? []) {
      const attrs = data.$ ?? {};
      const recipient = attrs.Recipient?.trim() ?? '';
      if (!recipient) continue;
      if (!urlsMatchForSamlEndpoint(params.expectedAcsUrl, recipient)) {
        continue;
      }
      if (attrs.NotBefore) {
        const nb = Date.parse(attrs.NotBefore);
        if (!Number.isNaN(nb) && nowMs + params.acceptedClockSkewMs < nb) {
          continue;
        }
      }
      if (attrs.NotOnOrAfter) {
        const noa = Date.parse(attrs.NotOnOrAfter);
        if (!Number.isNaN(noa) && nowMs - params.acceptedClockSkewMs >= noa) {
          continue;
        }
      }
      hasMatchingTimelyRecipient = true;
    }
  }

  if (!hasMatchingTimelyRecipient) {
    throw new SsoProtocolError(
      'invalid_recipient',
      `SAML Assertion SubjectConfirmationData Recipient does not match ACS URL "${params.expectedAcsUrl}"`,
    );
  }
}

function extractFirstEncryptedDataOrAssertionXml(
  outerXml: string,
): string | null {
  const doc = new DOMParser().parseFromString(outerXml, 'text/xml');
  if (!doc?.documentElement) return null;
  const all = doc.documentElement.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    const el = all.item(i);
    if (!el) continue;
    const local =
      el.localName ??
      (el.nodeName.includes(':') ? el.nodeName.split(':')[1] : el.nodeName);
    if (local === 'EncryptedData') {
      return new XMLSerializer().serializeToString(el);
    }
  }
  return null;
}

/**
 * During SP key rollover, two SP private keys may be active simultaneously.
 * Probes `<EncryptedData>` decryption so `SAML.validatePostResponseAsync` runs
 * once with the matching decryption key without consuming `InResponseTo` twice.
 */
export async function selectWorkingDecryptionKey(
  outerXml: string,
  allowSha1Signatures: boolean,
  primaryKeyPem?: string,
  secondaryKeyPem?: string,
): Promise<string | undefined> {
  const candidates = [primaryKeyPem, secondaryKeyPem].filter((k): k is string =>
    Boolean(k),
  );
  if (candidates.length === 0) return undefined;

  const encryptedDataXml = extractFirstEncryptedDataOrAssertionXml(outerXml);
  if (!encryptedDataXml) return candidates[0];

  for (const candidateKey of candidates) {
    try {
      const decryptedXml = await decryptXmlAsync(encryptedDataXml, {
        key: candidateKey,
      });
      assertSafeSamlXml(decryptedXml);
      assertNoDisallowedSamlAlgorithms(decryptedXml, allowSha1Signatures);
      return candidateKey;
    } catch (err) {
      if (err instanceof SsoProtocolError) {
        throw err;
      }
      // Decryption failed with this key candidate; try next rollover key.
    }
  }

  return candidates[0];
}

/**
 * Normalizes a verified `@node-saml/node-saml` `Profile` into a claims dictionary
 * compatible with `extractMappedClaims` and `reconcileAndCompleteSsoLogin`.
 */
export function samlProfileToClaims(profile: Profile): Record<string, unknown> {
  const rawAttrs = (
    profile as Profile & { attributes?: Record<string, unknown> }
  ).attributes;
  const claims: Record<string, unknown> =
    rawAttrs && typeof rawAttrs === 'object'
      ? Object.fromEntries(Object.entries(rawAttrs))
      : {};

  if (profile.nameID) {
    claims.NameID = profile.nameID;
    claims.nameID = profile.nameID;
    if (claims.sub === undefined) {
      claims.sub = profile.nameID;
    }
  }
  if (profile.nameIDFormat) {
    claims.nameIDFormat = profile.nameIDFormat;
  }
  if (profile.email && claims.email === undefined) {
    claims.email = profile.email;
  }
  if (profile.mail && claims.mail === undefined) {
    claims.mail = profile.mail;
  }
  if (profile.sessionIndex) {
    claims.sessionIndex = profile.sessionIndex;
  }
  if (profile.issuer) {
    claims.iss = profile.issuer;
  }

  return claims;
}
