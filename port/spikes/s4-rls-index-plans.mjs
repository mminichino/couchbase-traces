#!/usr/bin/env node
/**
 * Spike S4: Row-Level Security (RLS) Predicate Pushdown with Existing GSI Indexes
 *
 * Verifies Couchbase 8.0 optimizer index selection (`EXPLAIN`) and scan latency
 * when injecting parameterized RLS predicates alongside user time-range and
 * search predicates on `test.app.events` (`idx_events_ts`, `ix_events_service`,
 * `ix_events_attr_items`).
 */
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';

const require = createRequire(
  new URL('../../packages/api/package.json', import.meta.url),
);
const couchbase = require('couchbase');

const CONNSTR =
  process.env.CBT_SPIKE_CONNSTR ?? 'couchbase://localhost?enable_dns_srv=false';
const USER = process.env.CBT_SPIKE_USER ?? 'Administrator';
const PASSWORD = process.env.CBT_SPIKE_PASSWORD ?? 'cbt-test-admin';

function collectIndexScans(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const x of node) collectIndexScans(x, out);
    return out;
  }
  const op = node['#operator'];
  if (op && op.includes('Scan')) {
    out.push({
      operator: op,
      index: node.index,
      covers: node.covers,
      spans: node.spans,
    });
  }
  for (const v of Object.values(node)) {
    if (v && typeof v === 'object') collectIndexScans(v, out);
  }
  return out;
}

async function main() {
  const cluster = await couchbase.connect(CONNSTR, {
    username: USER,
    password: PASSWORD,
  });
  try {
    const queries = [
      {
        name: 'baseline_time_range_only',
        sql: 'SELECT META(d).id, d.ts, d.service FROM `test`.`app`.`events` AS d WHERE d.ts >= $t0 AND d.ts <= $t1 ORDER BY d.ts DESC LIMIT 50',
        params: {
          t0: '2026-01-01T00:00:00.000Z',
          t1: '2026-01-02T00:00:00.000Z',
        },
      },
      {
        name: 'rls_top_level_equality',
        sql: 'SELECT META(d).id, d.ts, d.service FROM `test`.`app`.`events` AS d WHERE (d.ts >= $t0 AND d.ts <= $t1) AND (d.`service` = $rls_svc) ORDER BY d.ts DESC LIMIT 50',
        params: {
          t0: '2026-01-01T00:00:00.000Z',
          t1: '2026-01-02T00:00:00.000Z',
          rls_svc: 'svc-1',
        },
      },
      {
        name: 'rls_top_level_in_array_param',
        sql: 'SELECT META(d).id, d.ts, d.service FROM `test`.`app`.`events` AS d WHERE (d.ts >= $t0 AND d.ts <= $t1) AND (d.`service` IN $rls_svcs) ORDER BY d.ts DESC LIMIT 50',
        params: {
          t0: '2026-01-01T00:00:00.000Z',
          t1: '2026-01-02T00:00:00.000Z',
          rls_svcs: ['svc-1', 'svc-2'],
        },
      },
      {
        name: 'rls_map_attr_array_index_pairs_literal_vs_param',
        sql: 'SELECT META(d).id, d.ts, d.service FROM `test`.`app`.`events` AS d WHERE (d.ts >= $t0 AND d.ts <= $t1) AND (ANY p IN OBJECT_PAIRS(d.`attrs`) SATISFIES (p.`name` || "=" || p.`val`) = $rls_pair END) LIMIT 50',
        params: {
          t0: '2026-01-01T00:00:00.000Z',
          t1: '2026-01-02T00:00:00.000Z',
          rls_pair: 'host=host-1',
        },
      },
      {
        name: 'rls_map_attr_direct_dot_path',
        sql: 'SELECT META(d).id, d.ts, d.service FROM `test`.`app`.`events` AS d WHERE (d.ts >= $t0 AND d.ts <= $t1) AND (d.`attrs`.`host` = $rls_host) LIMIT 50',
        params: {
          t0: '2026-01-01T00:00:00.000Z',
          t1: '2026-01-02T00:00:00.000Z',
          rls_host: 'host-1',
        },
      },
    ];

    const report = [];
    for (const q of queries) {
      const explainRes = await cluster.query(`EXPLAIN ${q.sql}`, {
        parameters: q.params,
        readOnly: true,
      });
      const scans = collectIndexScans(explainRes.rows);
      const t0 = performance.now();
      const execRes = await cluster.query(q.sql, {
        parameters: q.params,
        readOnly: true,
        metrics: true,
      });
      const elapsedMs = +(performance.now() - t0).toFixed(2);
      report.push({
        name: q.name,
        rowCount: execRes.rows.length,
        elapsedMs,
        scans,
      });
    }

    console.log(JSON.stringify({ report }, null, 2));
  } finally {
    await cluster.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
