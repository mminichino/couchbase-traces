import type { ParsedSamlIdpMetadata } from '@couchbase-traces/common-utils/dist/sso';
import { DOMParser } from '@xmldom/xmldom';

import { SsoProtocolError } from './oidcProvider';
import { normalizeCertificatePem } from './samlCrypto';
import { ssrfSafeFetch } from './ssrfFetch';

export const MAX_SAML_XML_BYTES = 2 * 1024 * 1024; // 2 MiB

const REDIRECT_BINDING = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';
const POST_BINDING = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST';

const SHA1_ALGORITHM_PATTERNS = [
  /rsa-sha1/i,
  /dsa-sha1/i,
  /ecdsa-sha1/i,
  /xmldsig#sha1$/i,
  /xmlenc#sha1$/i,
];

/**
 * Defense-in-depth XML guard before any DOM or xml-crypto parsing:
 * - Rejects empty or oversized payloads (> 2 MiB)
 * - Rejects DTDs (`<!DOCTYPE`) and XML entity declarations (`<!ENTITY`) to prevent XXE / billion-laughs
 */
export function assertSafeSamlXml(
  xml: string,
  maxBytes = MAX_SAML_XML_BYTES,
): void {
  if (!xml || typeof xml !== 'string') {
    throw new SsoProtocolError('invalid_xml', 'SAML XML payload is empty');
  }
  if (Buffer.byteLength(xml, 'utf8') > maxBytes) {
    throw new SsoProtocolError(
      'xml_too_large',
      `SAML XML exceeds maximum size of ${maxBytes} bytes`,
    );
  }
  if (/<!DOCTYPE/i.test(xml) || /<!ENTITY/i.test(xml)) {
    throw new SsoProtocolError(
      'xxe_prohibited',
      'SAML XML contains prohibited DOCTYPE or ENTITY declaration',
    );
  }
}

function parseXmlDom(xml: string): Document {
  assertSafeSamlXml(xml);
  let fatalErr: string | null = null;
  const parser = new DOMParser({
    errorHandler: {
      warning: () => {},
      error: () => {},
      fatalError: (msg: unknown) => {
        if (!fatalErr) {
          fatalErr = String(msg);
        }
      },
    },
  });
  const doc = parser.parseFromString(xml, 'text/xml');
  if (fatalErr || !doc?.documentElement) {
    throw new SsoProtocolError(
      'invalid_xml',
      `Malformed SAML XML: ${fatalErr ?? 'missing documentElement'}`,
    );
  }
  return doc;
}

function localNameOf(node: { localName?: string | null; nodeName: string }) {
  if (node.localName) return node.localName;
  const idx = node.nodeName.indexOf(':');
  return idx >= 0 ? node.nodeName.slice(idx + 1) : node.nodeName;
}

function collectElementsByLocalName(
  root: Element,
  localName: string,
): Element[] {
  const out: Element[] = [];
  if (localNameOf(root) === localName) {
    out.push(root);
  }
  const descendants = root.getElementsByTagName('*');
  for (let i = 0; i < descendants.length; i++) {
    const el = descendants.item(i);
    if (el && localNameOf(el) === localName) {
      out.push(el);
    }
  }
  return out;
}

/**
 * Enforces the SAML signature/digest algorithm policy (SHA-1 forbidden by default).
 */
export function assertNoDisallowedSamlAlgorithms(
  xml: string,
  allowSha1Signatures: boolean,
): void {
  if (allowSha1Signatures) return;
  const doc = parseXmlDom(xml);
  const signatureNodes = collectElementsByLocalName(
    doc.documentElement,
    'Signature',
  );
  const methodNodes: Element[] = [];
  for (const sigEl of signatureNodes) {
    methodNodes.push(
      ...collectElementsByLocalName(sigEl, 'SignatureMethod'),
      ...collectElementsByLocalName(sigEl, 'DigestMethod'),
    );
  }
  for (const el of methodNodes) {
    const alg = el.getAttribute('Algorithm') ?? '';
    if (SHA1_ALGORITHM_PATTERNS.some(re => re.test(alg))) {
      throw new SsoProtocolError(
        'weak_signature_algorithm',
        `Disallowed SHA-1 SAML algorithm "${alg}" (SHA-256 or stronger required)`,
      );
    }
  }
}

export function assertRedirectSigAlgAllowed(
  rawQuery: string,
  allowSha1Signatures: boolean,
): void {
  if (allowSha1Signatures) return;
  const params = new URLSearchParams(rawQuery);
  const sigAlg = params.get('SigAlg') ?? '';
  if (sigAlg && SHA1_ALGORITHM_PATTERNS.some(re => re.test(sigAlg))) {
    throw new SsoProtocolError(
      'weak_signature_algorithm',
      `Disallowed SHA-1 SAML Redirect SigAlg "${sigAlg}"`,
    );
  }
}

function pickPreferredEndpoint(elements: Element[]): string | undefined {
  let postUrl: string | undefined;
  let anyUrl: string | undefined;
  for (const el of elements) {
    const binding = el.getAttribute('Binding')?.trim() ?? '';
    const location = el.getAttribute('Location')?.trim() ?? '';
    if (!location) continue;
    if (binding === REDIRECT_BINDING) return location;
    if (binding === POST_BINDING && !postUrl) postUrl = location;
    if (!anyUrl) anyUrl = location;
  }
  return postUrl ?? anyUrl;
}

/**
 * Parses SAML 2.0 IdP `EntityDescriptor` metadata XML into normalized provider fields.
 */
export function parseSamlIdpMetadataXml(xml: string): ParsedSamlIdpMetadata {
  const doc = parseXmlDom(xml);
  const root = doc.documentElement;
  const entityDescriptors =
    localNameOf(root) === 'EntityDescriptor'
      ? [root]
      : collectElementsByLocalName(root, 'EntityDescriptor');

  for (const entityEl of entityDescriptors) {
    const idpEntityId = entityEl.getAttribute('entityID')?.trim() ?? '';
    const idpDescriptors = collectElementsByLocalName(
      entityEl,
      'IDPSSODescriptor',
    );
    if (!idpEntityId || idpDescriptors.length === 0) continue;

    const idpEl = idpDescriptors[0];
    const ssoServices = collectElementsByLocalName(
      idpEl,
      'SingleSignOnService',
    );
    const idpSsoUrl = pickPreferredEndpoint(ssoServices);
    if (!idpSsoUrl) {
      throw new SsoProtocolError(
        'invalid_metadata',
        'IdP metadata is missing SingleSignOnService Location',
      );
    }

    const sloServices = collectElementsByLocalName(
      idpEl,
      'SingleLogoutService',
    );
    const idpSloUrl = pickPreferredEndpoint(sloServices);

    const keyDescriptors = collectElementsByLocalName(idpEl, 'KeyDescriptor');
    const certPems: string[] = [];
    const seen = new Set<string>();
    for (const kd of keyDescriptors) {
      const use = kd.getAttribute('use')?.trim().toLowerCase();
      if (use && use !== 'signing') continue;
      const x509Nodes = collectElementsByLocalName(kd, 'X509Certificate');
      for (const certEl of x509Nodes) {
        const rawCert = certEl.textContent?.trim() ?? '';
        if (!rawCert) continue;
        const normalized = normalizeCertificatePem(rawCert);
        if (!seen.has(normalized)) {
          seen.add(normalized);
          certPems.push(normalized);
        }
      }
    }

    if (certPems.length === 0) {
      throw new SsoProtocolError(
        'invalid_metadata',
        'IdP metadata does not contain any signing X509Certificate',
      );
    }

    const nameIdFormats = collectElementsByLocalName(idpEl, 'NameIDFormat');
    const firstFormat = nameIdFormats[0]?.textContent?.trim() || undefined;

    return {
      idpEntityId,
      idpSsoUrl,
      ...(idpSloUrl ? { idpSloUrl } : {}),
      idpCertificatesPem: certPems,
      ...(firstFormat ? { nameIdFormat: firstFormat } : {}),
    };
  }

  throw new SsoProtocolError(
    'invalid_metadata',
    'No EntityDescriptor with an IDPSSODescriptor found in SAML metadata XML',
  );
}

export async function fetchAndParseSamlIdpMetadataUrl(
  metadataUrl: string,
): Promise<ParsedSamlIdpMetadata> {
  const resp = await ssrfSafeFetch(metadataUrl, {
    method: 'GET',
    headers: {
      Accept:
        'application/samlmetadata+xml, application/xml, text/xml;q=0.9, */*;q=0.5',
    },
  });
  if (!resp.ok) {
    throw new SsoProtocolError(
      'metadata_fetch_failed',
      `IdP metadata URL returned HTTP ${resp.status}`,
    );
  }
  const xml = await resp.text();
  return parseSamlIdpMetadataXml(xml);
}
