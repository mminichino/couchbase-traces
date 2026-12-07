import { SourceKind } from '@couchbase-traces/common-utils/dist/types';

import { AlertSource, AlertThresholdType } from '@/metadata/schemas/alert';
import { WebhookService } from '@/metadata/schemas/webhook';
import type { MetadataStore } from '@/metadata/types';

/** Past the 1,000-row find cap, so an unpaged migration visibly drops rows. */
export const SCALE_COUNT = 1100;

const AT = '2026-06-01T00:10:00.000Z';

/** A valid 24-hex id: `kind` picks the collection, `n` the document. */
export const scaleId = (kind: number, n: number) =>
  `665b${kind.toString(16).padStart(4, '0')}${n.toString(16).padStart(16, '0')}`;

export const SCALE_PLAINTEXT = (n: number) => `plain-secret-${n}`;

export type ScaleSeed = {
  teamId: string;
  analystsTeamId: string;
  analystId: string;
  creatorId: string;
};

/**
 * Adds SCALE_COUNT documents to each paged collection (users, sources,
 * connections, webhooks, alerts) on top of a v1.1.x snapshot. Connections and
 * webhooks alternate between plain text and `v1:none:`, alerts have no
 * `runAs`, and every other user belongs to the Analysts team.
 */
export async function seedScaleSnapshot(
  store: MetadataStore,
  seed: ScaleSeed,
): Promise<void> {
  for (let n = 0; n < SCALE_COUNT; n++) {
    const team = n % 2 === 0 ? seed.teamId : seed.analystsTeamId;
    await store.kv.insert('users', scaleId(1, n), {
      email: `bulk-${n}@acme.io`,
      team,
      accessKey: `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`,
      isVirtual: false,
      createdAt: AT,
      updatedAt: AT,
    });
    await store.kv.insert('sources', scaleId(2, n), {
      kind: SourceKind.Log,
      team: seed.teamId,
      connection: scaleId(3, 0),
      name: `Bulk Source ${n}`,
      from: { databaseName: 'otel', scopeName: 'default', tableName: 't' },
      timestampValueExpression: 'Timestamp',
      defaultTableSelectExpression: 'Timestamp, Body',
      createdAt: AT,
      updatedAt: AT,
    });
    const secret =
      n % 2 === 0 ? SCALE_PLAINTEXT(n) : `v1:none:${SCALE_PLAINTEXT(n)}`;
    await store.kv.insert('connections', scaleId(3, n), {
      team: seed.teamId,
      name: `Bulk connection ${n}`,
      host: 'couchbase://127.0.0.1',
      username: 'cbt_query',
      password: secret,
      tlsCaCertificate: n % 5 === 0 ? secret : undefined,
      kind: 'couchbase',
      createdAt: AT,
      updatedAt: AT,
    });
    await store.kv.insert('webhooks', scaleId(4, n), {
      team: seed.teamId,
      service: WebhookService.Generic,
      name: `Bulk hook ${n}`,
      url: 'https://hooks.acme.example/bulk',
      secret,
      previousSecret: n % 3 === 0 ? secret : undefined,
      createdAt: AT,
      updatedAt: AT,
    });
    await store.kv.insert('alerts', scaleId(5, n), {
      team,
      threshold: 5,
      interval: '5m',
      thresholdType: AlertThresholdType.ABOVE,
      source: AlertSource.SAVED_SEARCH,
      savedSearch: scaleId(6, 0),
      state: 'OK',
      createdBy: n % 2 === 0 ? seed.creatorId : seed.analystId,
      createdAt: AT,
      updatedAt: AT,
    });
  }
}
