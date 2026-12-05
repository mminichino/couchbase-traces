import type { CouchbaseConnectionConfig } from '@couchbase-traces/common-utils/dist/couchbase/node';
import type {
  CouchbaseFormat,
  CouchbaseResultSet,
  RemoteMetadataClient,
  RemoteMetadataOp,
} from '@couchbase-traces/common-utils/dist/couchbase/types';
import type { DataClientOptions } from '@couchbase-traces/common-utils/dist/dataLayer';
import { NodeDataClient } from '@couchbase-traces/common-utils/dist/dataLayer/node';
import { QueryError } from '@couchbase-traces/common-utils/dist/query';
import type { QueryInputs } from '@couchbase-traces/common-utils/dist/query/types';
import type { TeamQuerySettings } from '@couchbase-traces/common-utils/dist/types';

import { getSources } from '@/controllers/sources';
import {
  authorizeAndRenderChartConfig,
  authorizeRawSqlpp,
  executeAuthorizedMetadataOp,
  getQueryAuthContext,
  withInternalMetadataBypass,
} from '@/rbac';

let loadCouchbaseConnection: (
  id: string,
) => Promise<CouchbaseConnectionConfig> = async id => {
  throw new Error(`Couchbase connection loader is not registered (${id})`);
};

export function setCouchbaseConnectionLoader(
  loader: (id: string) => Promise<CouchbaseConnectionConfig>,
): void {
  loadCouchbaseConnection = loader;
}

/** The registered loader, so a test can wrap it and restore it. */
export function getCouchbaseConnectionLoader(): (
  id: string,
) => Promise<CouchbaseConnectionConfig> {
  return loadCouchbaseConnection;
}

export class DataClient extends NodeDataClient implements RemoteMetadataClient {
  constructor(
    options: DataClientOptions & { team?: TeamQuerySettings | null },
  ) {
    super({
      ...options,
      loadCouchbaseConnection: id => loadCouchbaseConnection(id),
      team: options.team,
    });

    const baseQueryChartConfig = this.queryChartConfig;
    const baseTestChartConfigValidity = this.testChartConfigValidity;

    this.queryChartConfig = async args => {
      const ctx = getQueryAuthContext();
      if (!ctx || ctx.internalMetadataBypass) {
        return baseQueryChartConfig(args);
      }
      const id = args.config.connection;
      const [conn, teamSources] = await Promise.all([
        loadCouchbaseConnection(id),
        getSources(ctx.teamId),
      ]);
      const { rendered, hints } = await authorizeAndRenderChartConfig({
        teamId: ctx.teamId,
        effectivePrivileges: ctx.effectivePrivileges,
        config: args.config,
        querySettings: args.querySettings,
        metadata: args.metadata,
        conn,
        teamSources,
        authCtx: ctx,
      });
      const resp = await withInternalMetadataBypass(() =>
        super.query<'JSON'>({
          query: rendered.sql,
          query_params: rendered.params,
          format: 'JSON',
          abort_signal: args.opts?.abort_signal,
          connectionId: id,
          scanConsistency: args.opts?.scanConsistency,
          attribution: { source: args.config.source },
          ...hints,
        }),
      );
      return resp.json<Record<string, string | number>>();
    };

    this.testChartConfigValidity = async args => {
      const ctx = getQueryAuthContext();
      if (!ctx || ctx.internalMetadataBypass) {
        return baseTestChartConfigValidity(args);
      }
      try {
        const id = args.config.connection;
        const [conn, teamSources] = await Promise.all([
          loadCouchbaseConnection(id),
          getSources(ctx.teamId),
        ]);
        const { rendered } = await authorizeAndRenderChartConfig({
          teamId: ctx.teamId,
          effectivePrivileges: ctx.effectivePrivileges,
          config: args.config,
          querySettings: args.querySettings,
          metadata: args.metadata,
          conn,
          teamSources,
          authCtx: ctx,
        });
        await withInternalMetadataBypass(() =>
          super.query({
            query: `EXPLAIN ${rendered.sql}`,
            query_params: rendered.params,
            format: 'JSON',
            abort_signal: args.opts?.abort_signal,
            connectionId: id,
            attribution: { source: args.config.source },
          }),
        );
        return { isValid: true };
      } catch (error: unknown) {
        return {
          isValid: false,
          error:
            error instanceof QueryError
              ? error.message
              : 'Error while validating chart config',
        };
      }
    };
  }

  shouldUseRemoteMetadata(): boolean {
    const ctx = getQueryAuthContext();
    return Boolean(ctx && !ctx.internalMetadataBypass);
  }

  async metadataRequest(
    op: RemoteMetadataOp,
    payload: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const ctx = getQueryAuthContext();
    if (!ctx) {
      throw new Error(
        'Metadata request requires an active authorization context',
      );
    }
    const teamSources = await getSources(ctx.teamId);
    return executeAuthorizedMetadataOp({
      op,
      payload,
      rawClient: {
        query: inputs => super.query(inputs),
        close: () => super.close(),
        requestTimeoutMs: this.requestTimeoutMs,
      },
      teamId: ctx.teamId,
      effectivePrivileges: ctx.effectivePrivileges,
      teamSources,
      sampleSize: this.metadataMaxRows,
      signal,
      authCtx: ctx,
    });
  }

  override async query<F extends CouchbaseFormat = 'JSON'>(
    inputs: QueryInputs<F>,
  ): Promise<CouchbaseResultSet<F>> {
    const ctx = getQueryAuthContext();
    if (ctx && !ctx.internalMetadataBypass) {
      const id = inputs.connectionId;
      if (!id) {
        throw new Error('A connection id is required for Couchbase queries');
      }
      const [conn, teamSources] = await Promise.all([
        loadCouchbaseConnection(id),
        getSources(ctx.teamId),
      ]);
      await authorizeRawSqlpp({
        teamId: ctx.teamId,
        effectivePrivileges: ctx.effectivePrivileges,
        connectionId: id,
        conn,
        teamSources,
        statement: inputs.query,
        parameters: inputs.query_params,
        authCtx: ctx,
      });
    }
    return super.query<F>(inputs);
  }
}
