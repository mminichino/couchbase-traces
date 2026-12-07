import { createPrivateKey, webcrypto } from 'node:crypto';

import type {
  OidcProviderInput,
  OidcSigningAlg,
  SsoProviderTestResult,
} from '@couchbase-traces/common-utils/dist/sso';
import * as oidcClient from 'openid-client';
import { z } from 'zod';

import {
  decryptOidcSecrets,
  type IAuthProvider,
} from '@/metadata/repos/authProviders';
import type { OidcProviderDocConfig } from '@/metadata/schemas/authProvider';

import { oidcSafeFetch, ssrfSafeFetch } from './ssrfFetch';
import { assertSafeIdpUrl, isInternalIdpAllowed } from './ssrfGuard';

export class SsoProtocolError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'SsoProtocolError';
  }
}

type CachedOidcEntry = {
  cacheKey: string;
  configuration: oidcClient.Configuration;
  cachedAtMs: number;
};

const OIDC_CONFIG_CACHE_TTL_MS = 10 * 60 * 1000;
const oidcCache = new Map<string, CachedOidcEntry>();

export function invalidateOidcProviderCache(providerId?: string): void {
  if (providerId) {
    oidcCache.delete(providerId);
  } else {
    oidcCache.clear();
  }
}

function subtleAlgorithmForJws(
  alg: OidcSigningAlg,
): RsaHashedImportParams | EcKeyImportParams {
  switch (alg) {
    case 'RS256':
      return { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
    case 'RS384':
      return { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-384' };
    case 'RS512':
      return { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-512' };
    case 'PS256':
      return { name: 'RSA-PSS', hash: 'SHA-256' };
    case 'PS384':
      return { name: 'RSA-PSS', hash: 'SHA-384' };
    case 'PS512':
      return { name: 'RSA-PSS', hash: 'SHA-512' };
    case 'ES256':
      return { name: 'ECDSA', namedCurve: 'P-256' };
    case 'ES384':
      return { name: 'ECDSA', namedCurve: 'P-384' };
    case 'ES512':
      return { name: 'ECDSA', namedCurve: 'P-521' };
  }
}

const ParsedJwkSchema = z
  .object({
    kty: z.string(),
    kid: z.string().optional(),
  })
  .passthrough();

const DiscoveryMetadataSchema = z.object({
  issuer: z.string(),
  authorization_endpoint: z.string().optional(),
  token_endpoint: z.string().optional(),
  jwks_uri: z.string().optional(),
  userinfo_endpoint: z.string().optional(),
  end_session_endpoint: z.string().optional(),
  id_token_signing_alg_values_supported: z.array(z.string()).optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
  code_challenge_methods_supported: z.array(z.string()).optional(),
});

const JwtHeaderSchema = z
  .object({
    alg: z.string().optional(),
  })
  .passthrough();

const JwksResponseSchema = z
  .object({
    keys: z.array(z.unknown()).optional(),
  })
  .passthrough();

async function importPrivateKeyForClientJwt(
  rawKey: string,
  alg: OidcSigningAlg,
  kid?: string,
): Promise<oidcClient.PrivateKey> {
  const trimmed = rawKey.trim();
  const rawJwk: webcrypto.JsonWebKey = trimmed.startsWith('{')
    ? ParsedJwkSchema.parse(JSON.parse(trimmed))
    : createPrivateKey(trimmed).export({ format: 'jwk' });
  const cleanJwk: webcrypto.JsonWebKey = { ...rawJwk };
  delete cleanJwk.key_ops;
  delete cleanJwk.use;
  delete cleanJwk.alg;
  delete cleanJwk.ext;
  const cryptoKey = await webcrypto.subtle.importKey(
    'jwk',
    cleanJwk,
    subtleAlgorithmForJws(alg),
    false,
    ['sign'],
  );
  const resolvedKid =
    kid ??
    ('kid' in rawJwk && typeof rawJwk.kid === 'string'
      ? rawJwk.kid
      : undefined);
  return {
    key: cryptoKey,
    ...(resolvedKid ? { kid: resolvedKid } : {}),
  };
}

async function buildClientAuthentication(
  cfg: Pick<
    OidcProviderDocConfig,
    'clientAuthMethod' | 'privateKeyJwtAlg' | 'privateKeyJwtKid'
  >,
  secrets: { clientSecret?: string; privateKeyJwt?: string },
): Promise<oidcClient.ClientAuth> {
  if (cfg.clientAuthMethod === 'private_key_jwt') {
    if (!secrets.privateKeyJwt) {
      throw new SsoProtocolError(
        'missing_private_key',
        'OIDC private_key_jwt requires a configured private key',
      );
    }
    const pk = await importPrivateKeyForClientJwt(
      secrets.privateKeyJwt,
      cfg.privateKeyJwtAlg,
      cfg.privateKeyJwtKid,
    );
    return oidcClient.PrivateKeyJwt(pk);
  }
  if (!secrets.clientSecret) {
    throw new SsoProtocolError(
      'missing_client_secret',
      'OIDC client secret authentication requires a configured client secret',
    );
  }
  return cfg.clientAuthMethod === 'client_secret_post'
    ? oidcClient.ClientSecretPost(secrets.clientSecret)
    : oidcClient.ClientSecretBasic(secrets.clientSecret);
}

async function discoverOidcConfiguration(
  cfg: OidcProviderDocConfig,
  secrets: { clientSecret?: string; privateKeyJwt?: string },
): Promise<oidcClient.Configuration> {
  const issuerUrl = await assertSafeIdpUrl(cfg.issuerUrl);
  const clientAuth = await buildClientAuthentication(cfg, secrets);
  const clientMetadata: Partial<oidcClient.ClientMetadata> = {
    token_endpoint_auth_method: cfg.clientAuthMethod,
    ...(cfg.clientAuthMethod === 'private_key_jwt'
      ? { token_endpoint_auth_signing_alg: cfg.privateKeyJwtAlg }
      : {}),
  };

  if (cfg.discoveryUrl) {
    const discUrl = await assertSafeIdpUrl(cfg.discoveryUrl);
    const res = await ssrfSafeFetch(discUrl.toString(), {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new SsoProtocolError(
        'discovery_failed',
        `OIDC discovery HTTP ${res.status} from ${discUrl.toString()}`,
      );
    }
    const serverMeta = DiscoveryMetadataSchema.parse(await res.json());
    if (serverMeta.issuer !== cfg.issuerUrl) {
      throw new SsoProtocolError(
        'issuer_mismatch',
        `Discovery issuer "${serverMeta.issuer}" does not match configured issuer "${cfg.issuerUrl}"`,
      );
    }
    if (serverMeta.token_endpoint) {
      await assertSafeIdpUrl(serverMeta.token_endpoint);
    }
    if (serverMeta.jwks_uri) {
      await assertSafeIdpUrl(serverMeta.jwks_uri);
    }
    if (serverMeta.userinfo_endpoint) {
      await assertSafeIdpUrl(serverMeta.userinfo_endpoint);
    }
    const configuration = new oidcClient.Configuration(
      serverMeta,
      cfg.clientId,
      clientMetadata,
      clientAuth,
    );
    configuration[oidcClient.customFetch] = oidcSafeFetch;
    if (isInternalIdpAllowed()) {
      oidcClient.allowInsecureRequests(configuration);
    }
    return configuration;
  }

  const configuration = await oidcClient.discovery(
    issuerUrl,
    cfg.clientId,
    clientMetadata,
    clientAuth,
    {
      [oidcClient.customFetch]: oidcSafeFetch,
      ...(isInternalIdpAllowed()
        ? { execute: [oidcClient.allowInsecureRequests] }
        : {}),
    },
  );
  const meta = configuration.serverMetadata();
  if (meta.token_endpoint) await assertSafeIdpUrl(meta.token_endpoint);
  if (meta.jwks_uri) await assertSafeIdpUrl(meta.jwks_uri);
  if (meta.userinfo_endpoint) await assertSafeIdpUrl(meta.userinfo_endpoint);
  return configuration;
}

export async function getOidcConfiguration(
  provider: IAuthProvider,
): Promise<oidcClient.Configuration> {
  if (provider.type !== 'oidc' || !provider.oidc) {
    throw new SsoProtocolError('invalid_provider_type', 'Provider is not OIDC');
  }
  const cacheKey = `${provider._id}:${provider.updatedAt.getTime()}:${isInternalIdpAllowed()}`;
  const cached = oidcCache.get(provider._id);
  const now = Date.now();
  if (
    cached &&
    cached.cacheKey === cacheKey &&
    now - cached.cachedAtMs < OIDC_CONFIG_CACHE_TTL_MS
  ) {
    return cached.configuration;
  }

  const secrets = await decryptOidcSecrets(provider);
  const configuration = await discoverOidcConfiguration(provider.oidc, secrets);
  oidcCache.set(provider._id, {
    cacheKey,
    configuration,
    cachedAtMs: now,
  });
  return configuration;
}

function decodeJwtHeaderAlg(compactJwt: string): string {
  const parts = compactJwt.split('.');
  if (parts.length !== 3) {
    throw new SsoProtocolError(
      'invalid_id_token',
      'Malformed ID token JWS structure',
    );
  }
  let alg = '';
  try {
    const header = JwtHeaderSchema.parse(
      JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')),
    );
    alg = header.alg ?? '';
  } catch {
    throw new SsoProtocolError(
      'invalid_id_token',
      'Malformed ID token JWS JOSE header',
    );
  }
  if (!alg || alg.toLowerCase() === 'none') {
    throw new SsoProtocolError(
      'alg_none_rejected',
      'Unsigned ID tokens (alg=none) are forbidden',
    );
  }
  return alg;
}

export async function buildOidcAuthorizationRedirect(
  provider: IAuthProvider,
  redirectUri: string,
): Promise<{
  authorizationUrl: string;
  codeVerifier: string;
  nonce: string;
  stateParams: { codeChallenge: string };
  getUrl: (state: string) => string;
}> {
  if (!provider.oidc) {
    throw new SsoProtocolError('invalid_provider_type', 'Missing OIDC config');
  }
  const configuration = await getOidcConfiguration(provider);
  const codeVerifier = oidcClient.randomPKCECodeVerifier();
  const codeChallenge =
    await oidcClient.calculatePKCECodeChallenge(codeVerifier);
  const nonce = oidcClient.randomNonce();
  const scopes = provider.oidc.scopes.includes('openid')
    ? provider.oidc.scopes
    : ['openid', ...provider.oidc.scopes];

  return {
    authorizationUrl: '',
    codeVerifier,
    nonce,
    stateParams: {
      codeChallenge,
    },
    getUrl(state: string): string {
      const built = oidcClient.buildAuthorizationUrl(configuration, {
        redirect_uri: redirectUri,
        scope: scopes.join(' '),
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        state,
        nonce,
      });
      if (provider.oidc?.authorizationUrlOverride) {
        const override = new URL(provider.oidc.authorizationUrlOverride);
        built.searchParams.forEach((v, k) => {
          override.searchParams.set(k, v);
        });
        return override.toString();
      }
      return built.toString();
    },
  };
}

export async function exchangeOidcCallback(input: {
  provider: IAuthProvider;
  callbackUrlWithQuery: URL;
  expectedState: string;
  codeVerifier: string;
  expectedNonce: string;
}): Promise<{
  mergedClaims: Record<string, unknown>;
  rawIdToken: string;
}> {
  const {
    provider,
    callbackUrlWithQuery,
    expectedState,
    codeVerifier,
    expectedNonce,
  } = input;
  if (!provider.oidc) {
    throw new SsoProtocolError('invalid_provider_type', 'Missing OIDC config');
  }

  const idpError = callbackUrlWithQuery.searchParams.get('error');
  if (idpError) {
    const desc =
      callbackUrlWithQuery.searchParams.get('error_description') || idpError;
    throw new SsoProtocolError('idp_authorization_error', desc);
  }

  const configuration = await getOidcConfiguration(provider);
  let tokens: Awaited<ReturnType<typeof oidcClient.authorizationCodeGrant>>;
  try {
    tokens = await oidcClient.authorizationCodeGrant(
      configuration,
      callbackUrlWithQuery,
      {
        pkceCodeVerifier: codeVerifier,
        expectedState,
        expectedNonce,
        idTokenExpected: true,
      },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new SsoProtocolError('token_exchange_failed', msg);
  }

  if (!tokens.id_token) {
    throw new SsoProtocolError(
      'missing_id_token',
      'Token response did not contain an id_token',
    );
  }

  const alg = decodeJwtHeaderAlg(tokens.id_token);
  if (!provider.oidc.idTokenSigningAlgs.some(allowed => allowed === alg)) {
    throw new SsoProtocolError(
      'disallowed_signing_alg',
      `ID token signing algorithm "${alg}" is not in the provider allowlist`,
    );
  }

  const idTokenClaims = tokens.claims();
  if (!idTokenClaims || !idTokenClaims.sub) {
    throw new SsoProtocolError(
      'missing_sub_claim',
      'Verified ID token is missing required sub claim',
    );
  }

  const claimsMap = new Map<string, unknown>(Object.entries(idTokenClaims));

  if (
    provider.oidc.fetchUserInfo &&
    tokens.access_token &&
    configuration.serverMetadata().userinfo_endpoint
  ) {
    try {
      const userInfo = await oidcClient.fetchUserInfo(
        configuration,
        tokens.access_token,
        idTokenClaims.sub,
      );
      for (const [k, v] of Object.entries(userInfo)) {
        if (k === 'sub' || k === 'iss' || k === 'aud' || k === 'exp') continue;
        const existing = claimsMap.get(k);
        if (existing === undefined && v !== undefined) {
          claimsMap.set(k, v);
        } else if (
          k === provider.claimMapping.groups &&
          Array.isArray(existing) &&
          Array.isArray(v)
        ) {
          const combined: unknown[] = [...existing, ...v];
          claimsMap.set(k, [...new Set(combined)]);
        }
      }
    } catch (err) {
      // If userinfo endpoint fails or rejects subject mismatch, fail closed if
      // it was a subject mismatch; otherwise surface clearly.
      const msg = err instanceof Error ? err.message : String(err);
      throw new SsoProtocolError('userinfo_failed', msg);
    }
  }

  return {
    mergedClaims: Object.fromEntries(claimsMap),
    rawIdToken: tokens.id_token,
  };
}

export async function buildOidcEndSessionRedirect(input: {
  provider: IAuthProvider;
  idTokenHint?: string;
  defaultPostLogoutUri: string;
}): Promise<string | null> {
  const { provider, idTokenHint, defaultPostLogoutUri } = input;
  if (
    provider.type !== 'oidc' ||
    !provider.oidc ||
    !provider.oidc.rpInitiatedLogout
  ) {
    return null;
  }
  const configuration = await getOidcConfiguration(provider);
  const endSessionEndpoint =
    provider.oidc.endSessionUrlOverride ||
    configuration.serverMetadata().end_session_endpoint;
  if (!endSessionEndpoint) return null;

  const postLogout =
    provider.oidc.postLogoutRedirectUri || defaultPostLogoutUri;
  const params: Record<string, string> = {
    post_logout_redirect_uri: postLogout,
    client_id: provider.oidc.clientId,
  };
  if (idTokenHint) {
    params.id_token_hint = idTokenHint;
  }

  if (provider.oidc.endSessionUrlOverride) {
    const url = new URL(provider.oidc.endSessionUrlOverride);
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, v);
    }
    return url.toString();
  }
  return oidcClient.buildEndSessionUrl(configuration, params).toString();
}

export async function testOidcConnection(
  oidcInput: OidcProviderInput,
  fallbackSecrets?: { clientSecret?: string; privateKeyJwt?: string },
): Promise<SsoProviderTestResult> {
  try {
    const docCfg: OidcProviderDocConfig = {
      issuerUrl: oidcInput.issuerUrl,
      discoveryUrl: oidcInput.discoveryUrl,
      authorizationUrlOverride: oidcInput.authorizationUrlOverride,
      endSessionUrlOverride: oidcInput.endSessionUrlOverride,
      clientId: oidcInput.clientId,
      clientAuthMethod: oidcInput.clientAuthMethod,
      privateKeyJwtKid: oidcInput.privateKeyJwtKid,
      privateKeyJwtAlg: oidcInput.privateKeyJwtAlg,
      scopes: oidcInput.scopes,
      fetchUserInfo: oidcInput.fetchUserInfo,
      idTokenSigningAlgs: oidcInput.idTokenSigningAlgs,
      rpInitiatedLogout: oidcInput.rpInitiatedLogout,
      postLogoutRedirectUri: oidcInput.postLogoutRedirectUri,
    };
    const secrets = {
      clientSecret: oidcInput.clientSecret ?? fallbackSecrets?.clientSecret,
      privateKeyJwt: oidcInput.privateKeyJwt ?? fallbackSecrets?.privateKeyJwt,
    };
    const configuration = await discoverOidcConfiguration(docCfg, secrets);
    const meta = configuration.serverMetadata();

    let jwksKeyCount: number | undefined;
    if (meta.jwks_uri) {
      const jwksUrl = await assertSafeIdpUrl(meta.jwks_uri);
      const jwksRes = await ssrfSafeFetch(jwksUrl.toString(), {
        headers: { Accept: 'application/json' },
      });
      if (!jwksRes.ok) {
        return {
          ok: false,
          issuer: meta.issuer,
          error: `JWKS endpoint returned HTTP ${jwksRes.status}`,
        };
      }
      const jwksParsed = JwksResponseSchema.safeParse(await jwksRes.json());
      jwksKeyCount = jwksParsed.success
        ? (jwksParsed.data.keys?.length ?? 0)
        : 0;
    }

    return {
      ok: true,
      issuer: meta.issuer,
      authorizationEndpoint: meta.authorization_endpoint,
      tokenEndpoint: meta.token_endpoint,
      userinfoEndpoint: meta.userinfo_endpoint,
      endSessionEndpoint: meta.end_session_endpoint,
      jwksKeyCount,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
