import { createHash, createSign, generateKeyPairSync } from 'node:crypto';
import http from 'node:http';
import { URL } from 'node:url';

export interface MockOidcUserBehavior {
  sub: string;
  email?: string;
  emailVerified?: boolean;
  name?: string;
  idTokenGroups?: string[] | string;
  userInfoGroups?: string[];
  extraClaims?: Record<string, unknown>;
  overrideAud?: string;
  overrideNonce?: string;
  overrideIssuer?: string;
  expOffsetSeconds?: number;
  algNoneAttack?: boolean;
}

export interface StartedMockOidcIdp {
  issuerUrl: string;
  publicKeyPem: string;
  clientPrivateKeyPem: string;
  setBehavior: (b: MockOidcUserBehavior) => void;
  rotateSigningKey: () => void;
  lastTokenAuthHeader: () => string | undefined;
  lastTokenBody: () => URLSearchParams | undefined;
  close: () => Promise<void>;
}

function base64urlJson(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

export async function startMockOidcIdp(): Promise<StartedMockOidcIdp> {
  let activeKid = 'kid-initial';
  let keyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const clientKeyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });

  let currentBehavior: MockOidcUserBehavior = {
    sub: 'oidc-sub-alice',
    email: 'alice@example.com',
    emailVerified: true,
    name: 'Alice OIDC',
    idTokenGroups: ['sre-team'],
  };

  const issuedCodes = new Map<
    string,
    {
      nonce: string;
      codeChallenge: string;
      redirectUri: string;
      clientId: string;
      behavior: MockOidcUserBehavior;
    }
  >();
  const issuedAccessTokens = new Map<string, MockOidcUserBehavior>();

  let capturedAuthHeader: string | undefined;
  let capturedTokenBody: URLSearchParams | undefined;
  let baseUrl = '';

  const signJwtRs256 = (payload: Record<string, unknown>): string => {
    if (payload.__algNoneAttack) {
      const { __algNoneAttack: _, ...rest } = payload;
      const header = base64urlJson({ alg: 'none', typ: 'JWT' });
      const body = base64urlJson(rest);
      return `${header}.${body}.`;
    }
    const header = base64urlJson({
      alg: 'RS256',
      typ: 'JWT',
      kid: activeKid,
    });
    const body = base64urlJson(payload);
    const signingInput = `${header}.${body}`;
    const signer = createSign('RSA-SHA256');
    signer.update(signingInput);
    signer.end();
    const signature = signer.sign(keyPair.privateKey).toString('base64url');
    return `${signingInput}.${signature}`;
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', baseUrl);

    if (
      req.method === 'GET' &&
      url.pathname === '/.well-known/openid-configuration'
    ) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          issuer: baseUrl,
          authorization_endpoint: `${baseUrl}/authorize`,
          token_endpoint: `${baseUrl}/token`,
          userinfo_endpoint: `${baseUrl}/userinfo`,
          jwks_uri: `${baseUrl}/jwks`,
          end_session_endpoint: `${baseUrl}/logout`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          token_endpoint_auth_methods_supported: [
            'client_secret_basic',
            'client_secret_post',
            'private_key_jwt',
          ],
          code_challenge_methods_supported: ['S256'],
        }),
      );
      return;
    }

    if (req.method === 'GET' && url.pathname === '/jwks') {
      const pubJwk = keyPair.publicKey.export({ format: 'jwk' });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          keys: [
            {
              ...pubJwk,
              use: 'sig',
              alg: 'RS256',
              kid: activeKid,
            },
          ],
        }),
      );
      return;
    }

    if (req.method === 'GET' && url.pathname === '/authorize') {
      const redirectUri = url.searchParams.get('redirect_uri')!;
      const state = url.searchParams.get('state')!;
      const nonce = url.searchParams.get('nonce') || '';
      const codeChallenge = url.searchParams.get('code_challenge') || '';
      const clientId = url.searchParams.get('client_id') || '';
      const code = `code_${Math.random().toString(36).slice(2)}`;

      issuedCodes.set(code, {
        nonce,
        codeChallenge,
        redirectUri,
        clientId,
        behavior: { ...currentBehavior },
      });

      const cb = new URL(redirectUri);
      cb.searchParams.set('code', code);
      cb.searchParams.set('state', state);
      res.writeHead(302, { Location: cb.toString() });
      res.end();
      return;
    }

    if (req.method === 'POST' && url.pathname === '/token') {
      const chunks: Buffer[] = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        capturedAuthHeader = req.headers.authorization;
        const bodyStr = Buffer.concat(chunks).toString('utf8');
        const params = new URLSearchParams(bodyStr);
        capturedTokenBody = params;

        const code = params.get('code') || '';
        const verifier = params.get('code_verifier') || '';
        const record = issuedCodes.get(code);
        issuedCodes.delete(code);

        if (!record) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid_grant' }));
          return;
        }

        const expectedChallenge = createHash('sha256')
          .update(verifier)
          .digest('base64url');
        if (expectedChallenge !== record.codeChallenge) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              error: 'invalid_grant',
              error_description: 'PKCE mismatch',
            }),
          );
          return;
        }

        const b = record.behavior;
        const nowSec = Math.floor(Date.now() / 1000);
        const expSec = nowSec + (b.expOffsetSeconds ?? 300);

        const idTokenPayload: Record<string, unknown> = {
          iss: b.overrideIssuer ?? baseUrl,
          sub: b.sub,
          aud: b.overrideAud ?? record.clientId,
          iat: nowSec - 5,
          exp: expSec,
          nonce: b.overrideNonce ?? record.nonce,
          ...(b.email !== undefined ? { email: b.email } : {}),
          ...(b.emailVerified !== undefined
            ? { email_verified: b.emailVerified }
            : {}),
          ...(b.name !== undefined ? { name: b.name } : {}),
          ...(b.idTokenGroups !== undefined ? { groups: b.idTokenGroups } : {}),
          ...(b.extraClaims ?? {}),
          ...(b.algNoneAttack ? { __algNoneAttack: true } : {}),
        };

        const idToken = signJwtRs256(idTokenPayload);
        const accessToken = `at_${Math.random().toString(36).slice(2)}`;
        issuedAccessTokens.set(accessToken, b);

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            access_token: accessToken,
            token_type: 'Bearer',
            expires_in: 300,
            id_token: idToken,
          }),
        );
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/userinfo') {
      const auth = req.headers.authorization || '';
      const token = auth.replace(/^Bearer\s+/i, '');
      const b = issuedAccessTokens.get(token);
      if (!b) {
        res.writeHead(401);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          sub: b.sub,
          ...(b.email !== undefined ? { email: b.email } : {}),
          ...(b.emailVerified !== undefined
            ? { email_verified: b.emailVerified }
            : {}),
          ...(b.name !== undefined ? { name: b.name } : {}),
          ...(b.userInfoGroups !== undefined
            ? { groups: b.userInfoGroups }
            : {}),
          ...(b.extraClaims ?? {}),
        }),
      );
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Expected TCP AddressInfo for mockOidcIdp');
  }
  baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    issuerUrl: baseUrl,
    publicKeyPem: keyPair.publicKey
      .export({ type: 'spki', format: 'pem' })
      .toString(),
    clientPrivateKeyPem: clientKeyPair.privateKey
      .export({ type: 'pkcs8', format: 'pem' })
      .toString(),
    setBehavior: b => {
      currentBehavior = b;
    },
    rotateSigningKey: () => {
      activeKid = `kid-${Date.now()}`;
      keyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    },
    lastTokenAuthHeader: () => capturedAuthHeader,
    lastTokenBody: () => capturedTokenBody,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close(err => (err ? reject(err) : resolve())),
      ),
  };
}
