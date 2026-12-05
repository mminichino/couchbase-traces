import { isRecord } from '@couchbase-traces/common-utils/dist/couchbase/cluster';
import {
  compileQueryDsl,
  DataApiError,
  parseScript,
  type ScriptSpec,
} from '@couchbase-traces/common-utils/dist/dataApi';
import type { EffectivePrivileges } from '@couchbase-traces/common-utils/dist/rbac';

import { getMetadataStore } from '@/metadata';
import logger from '@/utils/logger';

import {
  type ByQuerySummary,
  runByQueryPages,
  toTaskProgress,
} from './byQueryRunner';
import { getDataApiConfig } from './config';
import { resolveTargetSources } from './targetResolver';
import { DATA_API_NODE_ID } from './taskHandlers';

export type { ByQuerySummary };

export async function executeByQuery(opts: {
  mode: 'delete' | 'update';
  teamId: string;
  userId: string;
  eff: EffectivePrivileges;
  target: string;
  body: unknown;
  queryParams: Record<string, unknown>;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const targets = await resolveTargetSources({
    teamId: opts.teamId,
    eff: opts.eff,
    target: opts.target,
    op: opts.mode === 'delete' ? 'deleteByQuery' : 'updateByQuery',
    allowWildcard: true,
  });

  const b = isRecord(opts.body) ? opts.body : {};

  const compiledDsl = compileQueryDsl(b.query ?? { match_all: {} }, {
    alias: 'd',
    paramPrefix: 'bq_dsl',
  });
  let rawScript: ScriptSpec | undefined;
  if (opts.mode === 'update' && b.script !== undefined) {
    if (!isRecord(b.script) || typeof b.script.source !== 'string') {
      throw new DataApiError({
        status: 400,
        type: 'illegal_argument_exception',
        reason: 'script must be an object with a string [source]',
      });
    }
    rawScript = {
      source: b.script.source,
      ...(typeof b.script.lang === 'string' ? { lang: b.script.lang } : {}),
      ...(isRecord(b.script.params) ? { params: b.script.params } : {}),
    };
    parseScript(rawScript);
  }

  const conflictsParam = String(
    opts.queryParams.conflicts ?? b.conflicts ?? 'abort',
  );
  if (conflictsParam !== 'abort' && conflictsParam !== 'proceed') {
    throw new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason: `Invalid conflicts policy [${conflictsParam}]; expected abort or proceed`,
    });
  }

  const cfg = getDataApiConfig();
  const rawMaxDocs = opts.queryParams.max_docs ?? b.max_docs ?? b.size;
  const maxDocs =
    rawMaxDocs !== undefined && Number.isFinite(Number(rawMaxDocs))
      ? Math.max(0, Math.trunc(Number(rawMaxDocs)))
      : cfg.maxByQueryDocs;
  const rawBatch =
    opts.queryParams.scroll_size ?? b.scroll_size ?? cfg.batchSize;
  const batchSize = Math.max(
    1,
    Math.min(Math.trunc(Number(rawBatch) || cfg.batchSize), cfg.batchSize),
  );
  const rawRps =
    opts.queryParams.requests_per_second ?? b.requests_per_second ?? -1;
  const requestsPerSecond = Number.isFinite(Number(rawRps))
    ? Number(rawRps)
    : -1;
  const waitForCompletion =
    String(opts.queryParams.wait_for_completion ?? 'true') !== 'false';

  const jobSpec = {
    mode: opts.mode,
    teamId: opts.teamId,
    eff: opts.eff,
    targets,
    compiledDsl,
    script: rawScript,
    conflicts: conflictsParam as 'abort' | 'proceed',
    maxDocs,
    batchSize,
    requestsPerSecond,
    refresh: opts.queryParams.refresh,
  };

  if (!waitForCompletion) {
    const store = getMetadataStore();
    const taskDoc = await store.dataTasks.create({
      team: opts.teamId,
      createdBy: opts.userId,
      action:
        opts.mode === 'delete'
          ? 'indices:data/write/delete/byquery'
          : 'indices:data/write/update/byquery',
      description: `${opts.mode}_by_query [${targets.map(t => t.alias).join(',')}]`,
      targets: targets.map(t => t.alias),
    });

    void (async () => {
      const t0 = Date.now();
      try {
        const res = await runByQueryPages({ ...jobSpec, taskId: taskDoc._id });
        await store.dataTasks.updateProgress(opts.teamId, taskDoc._id, {
          completed: true,
          cancelled: res.cancelled,
          runningTimeNanos: Math.max(0, Date.now() - t0) * 1_000_000,
          status: toTaskProgress(res.summary),
          failures: res.summary.failures,
        });
      } catch (err) {
        logger.warn({ err, taskId: taskDoc._id }, 'Async by-query task failed');
        await store.dataTasks.updateProgress(opts.teamId, taskDoc._id, {
          completed: true,
          runningTimeNanos: Math.max(0, Date.now() - t0) * 1_000_000,
          error: {
            type:
              err instanceof DataApiError ? err.type : 'internal_server_error',
            reason: err instanceof Error ? err.message : 'Task failed',
          },
        });
      }
    })();

    return {
      status: 200,
      body: { task: `${DATA_API_NODE_ID}:${taskDoc._id}` },
    };
  }

  const { summary, abortedConflict } = await runByQueryPages(jobSpec);
  return { status: abortedConflict ? 409 : 200, body: summary };
}
