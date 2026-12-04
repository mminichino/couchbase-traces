#!/usr/bin/env node
/**
 * Spike S2: SQL++ Keyspace Extraction via EXPLAIN on Couchbase Server 8.0.x
 *
 * Usage:
 *   CBT_SPIKE_CONNSTR=couchbase://localhost?enable_dns_srv=false \
 *   CBT_SPIKE_USER=Administrator \
 *   CBT_SPIKE_PASSWORD=cbt-test-admin \
 *   node port/spikes/s2-explain-keyspaces.mjs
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

/**
 * Recursively walks a Couchbase 8.0 EXPLAIN plan JSON object and extracts:
 * - User keyspaces (`{ bucket, scope, collection, operator, as }`)
 * - System keyspaces (`{ namespace: '#system', keyspace, operator }`)
 * - CTE aliases defined via `withBindings` so CTE self-references are not confused with collections
 */
export function extractPlanKeyspaces(planNode) {
  const userKeyspaces = new Map();
  const systemKeyspaces = new Set();
  const operators = new Set();

  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const op = typeof node['#operator'] === 'string' ? node['#operator'] : null;
    if (op) operators.add(op);

    if (node.namespace === '#system' && typeof node.keyspace === 'string') {
      systemKeyspaces.add(`system:${node.keyspace}`);
    } else if (typeof node.keyspace === 'string' && op && op !== 'Alias') {
      // Couchbase 8.0 sets bucket+scope+keyspace on collection scans, or
      // bucket-less keyspace when bucket is default/top-level
      const bucket =
        typeof node.bucket === 'string' ? node.bucket : node.keyspace;
      const scope = typeof node.bucket === 'string' ? (node.scope ?? '_default') : '_default';
      const collection =
        typeof node.bucket === 'string' ? node.keyspace : '_default';
      const fq = `${bucket}.${scope}.${collection}`;
      userKeyspaces.set(fq, { bucket, scope, collection, operator: op });
    }

    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') walk(val);
    }
  }

  walk(planNode);
  return {
    userKeyspaces: [...userKeyspaces.values()],
    systemKeyspaces: [...systemKeyspaces],
    operators: [...operators],
  };
}

const CASES = [
  {
    name: 'simple_select',
    sql: 'SELECT * FROM `test`.`app`.`events` AS d WHERE d.ts >= $t0 LIMIT 5',
    params: { t0: '2026-01-01T00:00:00Z' },
  },
  {
    name: 'use_keys',
    sql: 'SELECT * FROM `test`.`app`.`events` AS d USE KEYS ["event::1", "event::2"]',
    params: {},
  },
  {
    name: 'ansi_join_two_collections',
    sql: 'SELECT a.ts AS ts1, b.ts AS ts2 FROM `test`.`app`.`events` AS a JOIN `test`.`app`.`metrics_gauge` AS b ON a.ts = b.ts LIMIT 5',
    params: {},
  },
  {
    name: 'cross_bucket_join',
    sql: 'SELECT a.ts, b.x FROM `test`.`app`.`events` AS a LEFT JOIN `restricted`.`_default`.`_default` AS b ON META(a).id = META(b).id LIMIT 5',
    params: {},
  },
  {
    name: 'unnest_array_and_subquery',
    sql: 'SELECT p.name FROM `test`.`app`.`events` AS d UNNEST OBJECT_PAIRS(d.attrs) AS p WHERE d.ts IS NOT MISSING LIMIT 5',
    params: {},
  },
  {
    name: 'union_all_two_collections',
    sql: '(SELECT ts FROM `test`.`app`.`events` WHERE ts IS NOT MISSING LIMIT 2) UNION ALL (SELECT ts FROM `test`.`app`.`metrics_gauge` LIMIT 2)',
    params: {},
  },
  {
    name: 'with_cte_and_subquery_in_where',
    sql: 'WITH recent AS (SELECT service FROM `test`.`app`.`events` WHERE ts >= "2026-01-01") SELECT * FROM recent WHERE service IN (SELECT RAW m.service FROM `test`.`app`.`metrics_gauge` AS m) LIMIT 5',
    params: {},
  },
  {
    name: 'correlated_exists_subquery',
    sql: 'SELECT a.service FROM `test`.`app`.`events` AS a WHERE a.ts IS NOT MISSING AND EXISTS (SELECT 1 FROM `restricted`.`_default`.`_default` AS r WHERE r.service = a.service) LIMIT 5',
    params: {},
  },
  {
    name: 'system_indexes_catalog',
    sql: 'SELECT name, keyspace_id, state FROM system:indexes WHERE bucket_id = "test"',
    params: {},
  },
  {
    name: 'system_completed_requests',
    sql: 'SELECT statement FROM system:completed_requests LIMIT 5',
    params: {},
  },
  {
    name: 'constant_scan',
    sql: 'SELECT 1 AS ok',
    params: {},
  },
];

async function main() {
  const cluster = await couchbase.connect(CONNSTR, {
    username: USER,
    password: PASSWORD,
  });
  try {
    const verRes = await cluster.query('SELECT RAW ds_version()');
    const serverVersion = verRes.rows[0];
    const results = [];

    for (const tc of CASES) {
      const explainSql = `EXPLAIN ${tc.sql}`;
      const t0 = performance.now();
      const res = await cluster.query(explainSql, {
        parameters: tc.params,
        readOnly: true,
      });
      const elapsedMs = +(performance.now() - t0).toFixed(2);
      const extracted = extractPlanKeyspaces(res.rows);
      results.push({
        name: tc.name,
        elapsedMs,
        extracted,
        rawSample: tc.name === 'use_keys' ? res.rows[0] : undefined,
      });
    }

    // Check INFER behavior under EXPLAIN
    let explainInferBehavior;
    try {
      const r = await cluster.query('EXPLAIN INFER `test`.`app`.`events`');
      explainInferBehavior = { supported: true, rows: r.rows };
    } catch (err) {
      explainInferBehavior = {
        supported: false,
        errorName: err.name,
        message: err.message?.split('\n')[0],
      };
    }

    // Latency benchmark (100 EXPLAIN calls on CTE + subquery query)
    const latencies = [];
    const benchCase = CASES[6];
    for (let i = 0; i < 100; i++) {
      const t0 = performance.now();
      await cluster.query(`EXPLAIN ${benchCase.sql}`, { readOnly: true });
      latencies.push(performance.now() - t0);
    }
    latencies.sort((a, b) => a - b);
    const pct = p => +latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * p))].toFixed(2);

    console.log(
      JSON.stringify(
        {
          serverVersion,
          explainInferBehavior,
          latencyBenchmark100: {
            p50Ms: pct(0.5),
            p95Ms: pct(0.95),
            p99Ms: pct(0.99),
          },
          cases: results,
        },
        null,
        2,
      ),
    );
  } finally {
    await cluster.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
