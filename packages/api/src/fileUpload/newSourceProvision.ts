import { clusterCache } from '@couchbase-traces/common-utils/dist/couchbase/node';
import { quoteIdent } from '@couchbase-traces/common-utils/dist/couchbase/sqlpp';
import type { EffectivePrivileges } from '@couchbase-traces/common-utils/dist/rbac';
import {
  SOURCE_ALIAS_REGEX,
  SourceKind,
} from '@couchbase-traces/common-utils/dist/types';

import * as appConfig from '@/config';
import { getCouchbaseConnectionLoader } from '@/dataClient';
import { getMetadataStore } from '@/metadata';
import type { SourceDocument } from '@/metadata/schemas/source';
import { recordAudit } from '@/rbac/audit';

import {
  CollectionProvisionError,
  provisionUploadCollection,
} from './collectionProvisioner';
import { getUploadConfig } from './config';
import {
  getProvisioningCredential,
  withProvisioningCredential,
} from './provisioningCredential';
import { canCreateSourceForUpload } from './targetProvision';
import { UploadTargetError } from './uploadTargetError';

export type NewUploadSourceSpec = {
  name: string;
  alias: string;
  connectionId?: string;
  collectionName?: string;
  timestampField?: string;
  ttlSeconds?: number;
  otelLogShape?: boolean;
};

export async function validateNewUploadSourceSpec(opts: {
  teamId: string;
  eff: EffectivePrivileges;
  spec: NewUploadSourceSpec;
}): Promise<{
  name: string;
  alias: string;
  connectionId: string;
  bucketName: string;
  scopeName: string;
  collectionName: string;
  timestampField: string;
  ttlSeconds?: number;
  otelLogShape: boolean;
}> {
  const alias = opts.spec.alias.trim().toLowerCase();
  const name = opts.spec.name.trim() || alias;
  if (!SOURCE_ALIAS_REGEX.test(alias)) {
    throw new UploadTargetError(
      400,
      'INVALID_ALIAS',
      `Invalid source alias "${alias}"; must match ${SOURCE_ALIAS_REGEX.source}`,
    );
  }
  if (!canCreateSourceForUpload(opts.eff, alias, name)) {
    throw new UploadTargetError(
      403,
      'FORBIDDEN',
      `Creating source "${alias}" requires manage privilege on the target pattern`,
    );
  }
  if (!getProvisioningCredential()) {
    throw provisioningNotConfigured();
  }
  const store = getMetadataStore();
  const existing = await store.sources.getByAlias(opts.teamId, alias);
  if (existing) {
    throw new UploadTargetError(
      409,
      'ALIAS_EXISTS',
      `A source with alias "${alias}" already exists`,
    );
  }
  const conns = await store.connections.list(opts.teamId);
  const chosenConn = opts.spec.connectionId
    ? conns.find(c => String(c._id) === opts.spec.connectionId)
    : conns.at(0);
  if (!chosenConn) {
    throw new UploadTargetError(
      400,
      'CONNECTION_NOT_FOUND',
      'No Couchbase connection available for team',
    );
  }

  const cleanTeam = opts.teamId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8);
  const defaultColl =
    `u_${cleanTeam}_${alias.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 18)}`.slice(
      0,
      30,
    );
  const collectionName = (
    opts.spec.collectionName?.trim() || defaultColl
  ).slice(0, 30);
  if (!/^[A-Za-z0-9_%-]{1,30}$/.test(collectionName)) {
    throw new UploadTargetError(
      400,
      'INVALID_COLLECTION',
      `Invalid collection name "${collectionName}"`,
    );
  }
  const otelLogShape = Boolean(opts.spec.otelLogShape);
  const timestampField = otelLogShape
    ? 'Timestamp'
    : opts.spec.timestampField?.trim() || 'Timestamp';

  return {
    name,
    alias,
    connectionId: String(chosenConn._id),
    bucketName: appConfig.COUCHBASE_BUCKET,
    scopeName: appConfig.COUCHBASE_SCOPE || 'default',
    collectionName,
    timestampField,
    ttlSeconds: opts.spec.ttlSeconds,
    otelLogShape,
  };
}

type ValidatedNewSource = Awaited<
  ReturnType<typeof validateNewUploadSourceSpec>
>;

/**
 * Creates the collection with the provisioning credential and waits until it is
 * queryable. The connection's own query user has no DDL rights, so this never
 * falls back to it.
 */
async function provisionCollectionOnCluster(
  validated: ValidatedNewSource,
): Promise<void> {
  const cred = getProvisioningCredential();
  if (!cred) throw provisioningNotConfigured();
  const baseConn = await getCouchbaseConnectionLoader()(validated.connectionId);
  const cfg = getUploadConfig();
  const lease = await clusterCache.lease(
    withProvisioningCredential(baseConn, cred),
  );
  try {
    await provisionUploadCollection({
      // The SDK Cluster satisfies this structural subset; see ProvisionCluster.
      cluster: lease.cluster,
      keyspace: {
        bucket: validated.bucketName,
        scope: validated.scopeName,
        collection: validated.collectionName,
      },
      timestampField: validated.timestampField,
      ttlSeconds: validated.ttlSeconds,
      timeoutMs: cfg.provisionTimeoutMs,
      pollIntervalMs: cfg.provisionPollIntervalMs,
    });
  } catch (err) {
    if (err instanceof CollectionProvisionError) {
      throw new UploadTargetError(
        err.code === 'PROVISION_FAILED' ? 502 : 504,
        err.code,
        err.message,
      );
    }
    throw err;
  } finally {
    lease.release();
  }
}

function provisioningNotConfigured(): UploadTargetError {
  return new UploadTargetError(
    400,
    'PROVISIONING_NOT_CONFIGURED',
    'Creating a new source needs a provisioning credential. Set CBT_COUCHBASE_PROVISION_USER and CBT_COUCHBASE_PROVISION_PASSWORD, or upload into an existing source.',
  );
}

export async function provisionNewUploadSource(opts: {
  teamId: string;
  eff: EffectivePrivileges;
  spec: NewUploadSourceSpec;
}): Promise<SourceDocument> {
  const validated = await validateNewUploadSourceSpec(opts);

  await provisionCollectionOnCluster(validated);

  const quotedTs = /^[A-Za-z_][A-Za-z0-9_]*$/.test(validated.timestampField)
    ? validated.timestampField
    : quoteIdent(validated.timestampField);

  const store = getMetadataStore();
  const created = await store.sources.create(opts.teamId, {
    kind: SourceKind.Log,
    name: validated.name,
    alias: validated.alias,
    allowMissingTimestamp: true,
    connection: validated.connectionId,
    from: {
      databaseName: validated.bucketName,
      scopeName: validated.scopeName,
      tableName: validated.collectionName,
    },
    timestampValueExpression: quotedTs,
    defaultTableSelectExpression: validated.otelLogShape
      ? 'Timestamp, ServiceName, SeverityText, Body'
      : '*',
    ...(validated.otelLogShape
      ? {
          bodyValueExpression: 'Body',
          severityTextExpression: 'SeverityText',
          serviceNameExpression: 'ServiceName',
          logAttributesExpression: 'LogAttributes',
          resourceAttributesExpression: 'ResourceAttributes',
          traceIdExpression: 'TraceId',
          spanIdExpression: 'SpanId',
        }
      : {}),
  });

  await recordAudit({
    action: 'file_upload.source.create',
    outcome: 'allow',
    actorType: 'user',
    actorEmail: opts.eff.principal?.email ?? null,
    teamId: opts.teamId,
    targetType: 'source',
    targetId: created._id,
    details: {
      alias: validated.alias,
      collection: validated.collectionName,
      ttlSeconds: validated.ttlSeconds ?? null,
    },
  });

  return created;
}
