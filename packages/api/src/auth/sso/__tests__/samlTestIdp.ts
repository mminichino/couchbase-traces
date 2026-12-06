import { createSign, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { deflateRawSync } from 'node:zlib';

import { SignedXml } from 'xml-crypto';
import * as xmlenc from 'xml-encryption';

import { generateSamlSpKeyPair, stripPemHeaders } from '@/auth/sso/samlCrypto';

const encryptXmlAsync = promisify(xmlenc.encrypt).bind(xmlenc) as (
  xml: string,
  options: xmlenc.EncryptOptions,
) => Promise<string>;

export interface BuildTestSamlResponseOptions {
  idpEntityId: string;
  idpPrivateKeyPem: string;
  idpCertPem: string;
  spEntityId: string;
  acsUrl: string;
  destination?: string | null;
  recipient?: string | null;
  audience?: string;
  inResponseTo?: string | null;
  assertionId?: string;
  responseId?: string;
  nameId?: string;
  nameIdFormat?: string;
  sessionIndex?: string;
  notBefore?: Date;
  notOnOrAfter?: Date;
  attributes?: Record<string, string | string[]>;
  signAssertion?: boolean;
  signResponse?: boolean;
  useSha1?: boolean;
  encryptAssertionWithCertPem?: string;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function createTestIdpCredentials(commonName = 'Test SAML IdP') {
  return generateSamlSpKeyPair({ commonName, validityDays: 365 });
}

export function buildTestIdpMetadataXml(params: {
  idpEntityId: string;
  ssoUrl: string;
  sloUrl?: string;
  certPems: string[];
}): string {
  const keysXml = params.certPems
    .map(
      pem => `
    <md:KeyDescriptor use="signing">
      <ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#">
        <ds:X509Data>
          <ds:X509Certificate>${stripPemHeaders(pem)}</ds:X509Certificate>
        </ds:X509Data>
      </ds:KeyInfo>
    </md:KeyDescriptor>`,
    )
    .join('');

  const sloXml = params.sloUrl
    ? `<md:SingleLogoutService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${escapeXml(params.sloUrl)}"/>`
    : '';

  return `<?xml version="1.0" encoding="UTF-8"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${escapeXml(params.idpEntityId)}">
  <md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    ${keysXml}
    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>
    ${sloXml}
    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${escapeXml(params.ssoUrl)}"/>
  </md:IDPSSODescriptor>
</md:EntityDescriptor>`;
}

function signXmlNode(params: {
  xml: string;
  xpath: string;
  locationRef: string;
  privateKeyPem: string;
  certPem: string;
  useSha1?: boolean;
}): string {
  const sig = new SignedXml({
    privateKey: params.privateKeyPem,
    publicCert: params.certPem,
    signatureAlgorithm: params.useSha1
      ? 'http://www.w3.org/2000/09/xmldsig#rsa-sha1'
      : 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
    canonicalizationAlgorithm: 'http://www.w3.org/2001/10/xml-exc-c14n#',
  });
  sig.addReference({
    xpath: params.xpath,
    transforms: [
      'http://www.w3.org/2000/09/xmldsig#enveloped-signature',
      'http://www.w3.org/2001/10/xml-exc-c14n#',
    ],
    digestAlgorithm: params.useSha1
      ? 'http://www.w3.org/2000/09/xmldsig#sha1'
      : 'http://www.w3.org/2001/04/xmlenc#sha256',
  });
  sig.computeSignature(params.xml, {
    location: {
      reference: params.locationRef,
      action: 'after',
    },
  });
  return sig.getSignedXml();
}

export function buildAssertionXml(opts: BuildTestSamlResponseOptions): {
  assertionId: string;
  xml: string;
} {
  const now = Date.now();
  const issueInstant = new Date(now).toISOString();
  const notBefore = (opts.notBefore ?? new Date(now - 30_000)).toISOString();
  const notOnOrAfter = (
    opts.notOnOrAfter ?? new Date(now + 5 * 60_000)
  ).toISOString();
  const assertionId = opts.assertionId ?? `_assert_${randomUUID()}`;
  const nameId = opts.nameId ?? 'alice@example.com';
  const nameIdFormat =
    opts.nameIdFormat ??
    'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress';
  const sessionIndex = opts.sessionIndex ?? `_sess_${randomUUID()}`;
  const audience = opts.audience ?? opts.spEntityId;
  const recipientAttr =
    opts.recipient === null
      ? ''
      : ` Recipient="${escapeXml(opts.recipient ?? opts.acsUrl)}"`;
  const inResponseToAttr = opts.inResponseTo
    ? ` InResponseTo="${escapeXml(opts.inResponseTo)}"`
    : '';

  const attrsEntries = Object.entries(opts.attributes ?? {});
  const attrStatementXml =
    attrsEntries.length > 0
      ? `<saml:AttributeStatement>${attrsEntries
          .map(([k, val]) => {
            const arr = Array.isArray(val) ? val : [val];
            const valuesXml = arr
              .map(
                v =>
                  `<saml:AttributeValue>${escapeXml(v)}</saml:AttributeValue>`,
              )
              .join('');
            return `<saml:Attribute Name="${escapeXml(k)}">${valuesXml}</saml:Attribute>`;
          })
          .join('')}</saml:AttributeStatement>`
      : '';

  let xml = `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" Version="2.0" ID="${escapeXml(assertionId)}" IssueInstant="${issueInstant}"><saml:Issuer>${escapeXml(opts.idpEntityId)}</saml:Issuer><saml:Subject><saml:NameID Format="${escapeXml(nameIdFormat)}">${escapeXml(nameId)}</saml:NameID><saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData NotOnOrAfter="${notOnOrAfter}"${recipientAttr}${inResponseToAttr}/></saml:SubjectConfirmation></saml:Subject><saml:Conditions NotBefore="${notBefore}" NotOnOrAfter="${notOnOrAfter}"><saml:AudienceRestriction><saml:Audience>${escapeXml(audience)}</saml:Audience></saml:AudienceRestriction></saml:Conditions><saml:AuthnStatement AuthnInstant="${issueInstant}" SessionIndex="${escapeXml(sessionIndex)}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>${attrStatementXml}</saml:Assertion>`;

  if (opts.signAssertion !== false) {
    xml = signXmlNode({
      xml,
      xpath: `//*[@ID='${assertionId}']`,
      locationRef: `/*[local-name()='Assertion']/*[local-name()='Issuer']`,
      privateKeyPem: opts.idpPrivateKeyPem,
      certPem: opts.idpCertPem,
      useSha1: opts.useSha1,
    });
  }

  return { assertionId, xml };
}

export async function buildTestSamlResponseXml(
  opts: BuildTestSamlResponseOptions,
): Promise<string> {
  const responseId = opts.responseId ?? `_resp_${randomUUID()}`;
  const issueInstant = new Date().toISOString();
  const destAttr =
    opts.destination === null
      ? ''
      : ` Destination="${escapeXml(opts.destination ?? opts.acsUrl)}"`;
  const inResponseToAttr = opts.inResponseTo
    ? ` InResponseTo="${escapeXml(opts.inResponseTo)}"`
    : '';

  const { xml: signedOrUnsignedAssertion } = buildAssertionXml(opts);
  let assertionBody = signedOrUnsignedAssertion;

  if (opts.encryptAssertionWithCertPem) {
    const encryptedData = await encryptXmlAsync(signedOrUnsignedAssertion, {
      rsa_pub: opts.encryptAssertionWithCertPem,
      pem: opts.encryptAssertionWithCertPem,
      encryptionAlgorithm: 'http://www.w3.org/2001/04/xmlenc#aes256-cbc',
      keyEncryptionAlgorithm: 'http://www.w3.org/2001/04/xmlenc#rsa-oaep-mgf1p',
    });
    assertionBody = `<saml:EncryptedAssertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">${encryptedData}</saml:EncryptedAssertion>`;
  }

  let responseXml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${escapeXml(responseId)}" Version="2.0" IssueInstant="${issueInstant}"${destAttr}${inResponseToAttr}><saml:Issuer>${escapeXml(opts.idpEntityId)}</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>${assertionBody}</samlp:Response>`;

  if (opts.signResponse) {
    responseXml = signXmlNode({
      xml: responseXml,
      xpath: `//*[@ID='${responseId}']`,
      locationRef: `/*[local-name()='Response']/*[local-name()='Issuer']`,
      privateKeyPem: opts.idpPrivateKeyPem,
      certPem: opts.idpCertPem,
      useSha1: opts.useSha1,
    });
  }

  return responseXml;
}

export function buildSignedRedirectLogoutRequestQuery(params: {
  idpEntityId: string;
  idpPrivateKeyPem: string;
  sloDestinationUrl: string;
  nameId: string;
  sessionIndex?: string;
  relayState?: string;
  useSha1?: boolean;
}): string {
  const id = `_logout_${randomUUID()}`;
  const instant = new Date().toISOString();
  const sessXml = params.sessionIndex
    ? `<samlp:SessionIndex>${escapeXml(params.sessionIndex)}</samlp:SessionIndex>`
    : '';
  const xml = `<samlp:LogoutRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${id}" Version="2.0" IssueInstant="${instant}" Destination="${escapeXml(params.sloDestinationUrl)}"><saml:Issuer>${escapeXml(params.idpEntityId)}</saml:Issuer><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${escapeXml(params.nameId)}</saml:NameID>${sessXml}</samlp:LogoutRequest>`;

  const samlRequestB64 = deflateRawSync(Buffer.from(xml, 'utf8')).toString(
    'base64',
  );
  const sigAlg = params.useSha1
    ? 'http://www.w3.org/2000/09/xmldsig#rsa-sha1'
    : 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256';

  const signedParams = new URLSearchParams();
  signedParams.set('SAMLRequest', samlRequestB64);
  if (params.relayState) {
    signedParams.set('RelayState', params.relayState);
  }
  signedParams.set('SigAlg', sigAlg);

  const signer = createSign(params.useSha1 ? 'RSA-SHA1' : 'RSA-SHA256');
  signer.update(signedParams.toString(), 'utf8');
  const signature = signer.sign(params.idpPrivateKeyPem, 'base64');
  signedParams.set('Signature', signature);
  return signedParams.toString();
}
