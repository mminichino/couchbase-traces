import { X509Certificate } from 'node:crypto';

import type {
  SamlProviderInput,
  SsoProviderTestResult,
} from '@couchbase-traces/common-utils/dist/sso';

import { getMetadataStore } from '@/metadata';
import type { IAuthProvider } from '@/metadata/repos/authProviders';
import type { MetadataStore } from '@/metadata/types';
import logger from '@/utils/logger';

import { SsoProtocolError } from './oidcProvider';
import {
  assertPrivateKeyMatchesCert,
  normalizeCertificatePem,
} from './samlCrypto';
import { fetchAndParseSamlIdpMetadataUrl } from './samlMetadata';

export async function testSamlProviderConfig(
  saml: SamlProviderInput | NonNullable<IAuthProvider['saml']>,
  secrets?: { spSigningKeyPem?: string },
): Promise<SsoProviderTestResult> {
  try {
    if (!saml.wantAssertionsSigned && !saml.wantAuthnResponseSigned) {
      return {
        ok: false,
        error:
          'At least one of assertion signing or response signing must be enabled',
      };
    }
    const now = Date.now();
    let earliestNotAfterMs = Number.POSITIVE_INFINITY;
    for (const rawPem of saml.idpCertificatesPem) {
      const pem = normalizeCertificatePem(rawPem);
      const cert = new X509Certificate(pem);
      const validToMs = Date.parse(cert.validTo);
      if (validToMs <= now) {
        return {
          ok: false,
          error: `IdP X.509 certificate (${cert.subject || cert.fingerprint256}) expired at ${cert.validTo}`,
        };
      }
      if (validToMs < earliestNotAfterMs) {
        earliestNotAfterMs = validToMs;
      }
    }

    const spKey =
      secrets?.spSigningKeyPem ??
      ('spSigningKeyPem' in saml ? saml.spSigningKeyPem : undefined);
    if (spKey && saml.spSigningCertPem) {
      assertPrivateKeyMatchesCert(spKey, saml.spSigningCertPem);
    }

    if (saml.idpMetadataUrl) {
      await fetchAndParseSamlIdpMetadataUrl(saml.idpMetadataUrl);
    }

    return {
      ok: true,
      idpEntityId: saml.idpEntityId,
      idpSsoUrl: saml.idpSsoUrl,
      idpCertCount: saml.idpCertificatesPem.length,
      ...(Number.isFinite(earliestNotAfterMs)
        ? {
            idpCertEarliestNotAfter: new Date(earliestNotAfterMs).toISOString(),
          }
        : {}),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function refreshSamlProviderMetadata(
  store: MetadataStore,
  provider: IAuthProvider,
): Promise<IAuthProvider> {
  if (provider.type !== 'saml' || !provider.saml?.idpMetadataUrl) {
    throw new SsoProtocolError(
      'missing_metadata_url',
      'Provider does not have an idpMetadataUrl configured',
    );
  }
  const parsed = await fetchAndParseSamlIdpMetadataUrl(
    provider.saml.idpMetadataUrl,
  );
  return store.authProviders.update(provider._id, {
    saml: {
      idpEntityId: parsed.idpEntityId,
      idpSsoUrl: parsed.idpSsoUrl,
      ...(parsed.idpSloUrl ? { idpSloUrl: parsed.idpSloUrl } : {}),
      idpCertificatesPem: parsed.idpCertificatesPem,
      idpMetadataLastRefreshedAt: new Date().toISOString(),
    },
  });
}

export async function refreshAllSamlProvidersMetadata(
  store: MetadataStore,
): Promise<{
  refreshed: string[];
  errors: Array<{ id: string; error: string }>;
}> {
  const all = await store.authProviders.listAll();
  const refreshed: string[] = [];
  const errors: Array<{ id: string; error: string }> = [];
  for (const p of all) {
    if (p.type !== 'saml' || !p.enabled || !p.saml?.idpMetadataUrl) continue;
    try {
      await refreshSamlProviderMetadata(store, p);
      refreshed.push(p._id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await store.authProviders.recordError(
        p._id,
        'metadata_refresh_failed',
        msg,
      );
      errors.push({ id: p._id, error: msg });
    }
  }
  return { refreshed, errors };
}

const DEFAULT_SAML_METADATA_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
let samlRefreshTimer: NodeJS.Timeout | null = null;

export function startSamlMetadataMaintenance(): void {
  if (samlRefreshTimer) return;
  const rawInterval = Number(process.env.CBT_SAML_METADATA_REFRESH_INTERVAL_MS);
  const intervalMs =
    Number.isFinite(rawInterval) && rawInterval >= 60_000
      ? rawInterval
      : DEFAULT_SAML_METADATA_REFRESH_INTERVAL_MS;

  samlRefreshTimer = setInterval(() => {
    refreshAllSamlProvidersMetadata(getMetadataStore()).catch(err => {
      logger.warn({ err }, 'Periodic SAML IdP metadata refresh failed');
    });
  }, intervalMs);
  samlRefreshTimer.unref();
}

export function stopSamlMetadataMaintenance(): void {
  if (samlRefreshTimer) {
    clearInterval(samlRefreshTimer);
    samlRefreshTimer = null;
  }
}
