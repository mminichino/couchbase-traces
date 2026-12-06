import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
  sign as cryptoSign,
  X509Certificate,
} from 'node:crypto';

import type { GeneratedSamlSpKeypair } from '@couchbase-traces/common-utils/dist/sso';

function encodeDerLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTlv(tag: number, content: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from([tag]),
    encodeDerLength(content.length),
    content,
  ]);
}

function derSequence(items: Buffer[]): Buffer {
  return derTlv(0x30, Buffer.concat(items));
}

function derSet(items: Buffer[]): Buffer {
  return derTlv(0x31, Buffer.concat(items));
}

function derOid(oid: string): Buffer {
  const parts = oid.split('.').map(Number);
  const first = parts.at(0) ?? 0;
  const second = parts.at(1) ?? 0;
  const bytes: number[] = [40 * first + second];
  for (const rawPart of parts.slice(2)) {
    let val = rawPart;
    if (val === 0) {
      bytes.push(0);
      continue;
    }
    const low7: number[] = [];
    while (val > 0) {
      low7.unshift(val & 0x7f);
      val >>>= 7;
    }
    bytes.push(...low7.map((b, idx) => (idx < low7.length - 1 ? b | 0x80 : b)));
  }
  return derTlv(0x06, Buffer.from(bytes));
}

function derTime(date: Date): Buffer {
  const iso = date.toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ
  const yyyy = iso.slice(0, 4);
  const mm = iso.slice(5, 7);
  const dd = iso.slice(8, 10);
  const hh = iso.slice(11, 13);
  const mi = iso.slice(14, 16);
  const ss = iso.slice(17, 19);
  const yearNum = Number(yyyy);
  if (yearNum >= 1950 && yearNum <= 2049) {
    return derTlv(
      0x17,
      Buffer.from(`${yyyy.slice(2)}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'),
    );
  }
  return derTlv(
    0x18,
    Buffer.from(`${yyyy}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'),
  );
}

function derCnName(commonName: string): Buffer {
  const safeCn = commonName.trim().slice(0, 64) || 'Couchbase Traces SAML SP';
  const cnAttr = derSequence([
    derOid('2.5.4.3'),
    derTlv(0x0c, Buffer.from(safeCn, 'utf8')),
  ]);
  return derSequence([derSet([cnAttr])]);
}

function formatPemBlock(label: string, der: Buffer): string {
  const b64 = der.toString('base64');
  const lines = b64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

/**
 * Generates an RSA-2048 private key and RFC 5280 self-signed X.509 v3 certificate
 * using Node's built-in `node:crypto` module (no external OpenSSL binary needed).
 */
export function buildSelfSignedX509CertificatePem(params: {
  privateKey: KeyObject;
  publicKey: KeyObject;
  commonName?: string;
  notBefore?: Date;
  notAfter?: Date;
}): string {
  const now = new Date();
  const notBefore = params.notBefore ?? new Date(now.getTime() - 60_000);
  const notAfter =
    params.notAfter ?? new Date(now.getTime() + 1095 * 24 * 60 * 60 * 1000);

  const serialBytes = randomBytes(16);
  serialBytes[0] = (serialBytes[0] & 0x7f) | 0x01; // strictly positive

  // sha256WithRSAEncryption (1.2.840.113549.1.1.11) + NULL
  const sigAlg = derSequence([
    derOid('1.2.840.113549.1.1.11'),
    Buffer.from([0x05, 0x00]),
  ]);

  const subjectName = derCnName(params.commonName ?? 'Couchbase Traces SAML');
  const spkiDer = params.publicKey.export({
    type: 'spki',
    format: 'der',
  }) as Buffer;

  // Extensions: basicConstraints (CA=FALSE, critical) + keyUsage (digitalSignature | keyEncipherment | dataEncipherment, critical)
  const basicConstraintsExt = derSequence([
    derOid('2.5.29.19'),
    derTlv(0x01, Buffer.from([0xff])),
    derTlv(0x04, derSequence([])),
  ]);
  // Bit string for digitalSignature(0), keyEncipherment(2), dataEncipherment(3) => 0b10110000 = 0xb0, 4 unused bits
  const keyUsageExt = derSequence([
    derOid('2.5.29.15'),
    derTlv(0x01, Buffer.from([0xff])),
    derTlv(0x04, derTlv(0x03, Buffer.from([0x04, 0xb0]))),
  ]);
  const extensions = derTlv(
    0xa3,
    derSequence([basicConstraintsExt, keyUsageExt]),
  );

  const tbsCertificate = derSequence([
    derTlv(0xa0, derTlv(0x02, Buffer.from([0x02]))), // version v3 (2)
    derTlv(0x02, serialBytes),
    sigAlg,
    subjectName,
    derSequence([derTime(notBefore), derTime(notAfter)]),
    subjectName,
    spkiDer,
    extensions,
  ]);

  const signature = cryptoSign('sha256', tbsCertificate, params.privateKey);
  const sigBitString = derTlv(
    0x03,
    Buffer.concat([Buffer.from([0x00]), signature]),
  );
  const certDer = derSequence([tbsCertificate, sigAlg, sigBitString]);
  const certPem = formatPemBlock('CERTIFICATE', certDer);

  const x509 = new X509Certificate(certPem);
  if (!x509.verify(params.publicKey)) {
    throw new Error('Generated X.509 certificate failed self-signature check');
  }
  return certPem;
}

export function generateSamlSpKeyPair(options?: {
  commonName?: string;
  validityDays?: number;
}): GeneratedSamlSpKeypair {
  const validityDays = options?.validityDays ?? 1095;
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const now = new Date();
  const notBefore = new Date(now.getTime() - 60_000);
  const notAfter = new Date(now.getTime() + validityDays * 24 * 60 * 60 * 1000);
  const certificatePem = buildSelfSignedX509CertificatePem({
    privateKey,
    publicKey,
    commonName: options?.commonName,
    notBefore,
    notAfter,
  });
  const rawPem = privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  });
  const privateKeyPem =
    typeof rawPem === 'string' ? rawPem : rawPem.toString('utf8');
  const x509 = new X509Certificate(certificatePem);
  return {
    privateKeyPem,
    certificatePem,
    subject: x509.subject,
    notBefore: new Date(x509.validFrom).toISOString(),
    notAfter: new Date(x509.validTo).toISOString(),
    fingerprintSha256: x509.fingerprint256,
  };
}

export function normalizeCertificatePem(raw: string): string {
  const stripped = raw
    .replace(/-----BEGIN CERTIFICATE-----/gi, '')
    .replace(/-----END CERTIFICATE-----/gi, '')
    .replace(/\s+/g, '');
  if (!stripped) {
    throw new Error('Empty X.509 certificate');
  }
  const lines = stripped.match(/.{1,64}/g) ?? [];
  const pem = `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`;
  // Validate parseability via Node crypto

  new X509Certificate(pem);
  return pem;
}

export function stripPemHeaders(pem: string): string {
  return pem
    .replace(/-----BEGIN [A-Z0-9 ]+-----/gi, '')
    .replace(/-----END [A-Z0-9 ]+-----/gi, '')
    .replace(/\s+/g, '');
}

export function assertPrivateKeyMatchesCert(
  privateKeyPem: string,
  certPem: string,
): void {
  const privKey = createPrivateKey(privateKeyPem);
  const derivedPubSpki = createPublicKey(privKey).export({
    type: 'spki',
    format: 'der',
  }) as Buffer;
  const x509 = new X509Certificate(normalizeCertificatePem(certPem));
  const certPubSpki = x509.publicKey.export({
    type: 'spki',
    format: 'der',
  }) as Buffer;
  if (!derivedPubSpki.equals(certPubSpki)) {
    throw new Error(
      'SP signing private key does not match SP X.509 certificate public key',
    );
  }
}
