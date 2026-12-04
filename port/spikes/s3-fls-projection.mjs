#!/usr/bin/env node
/**
 * Spike S3: Field-Level Security (FLS) Projection in SQL++ 8.0
 *
 * Tests allowlist, denylist, and wildcard pattern projection over top-level
 * columns and dynamic OTel attribute maps (`LogAttributes`, `ResourceAttributes`,
 * `SpanAttributes`) when maps are populated, empty, NULL, or MISSING.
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

async function main() {
  const cluster = await couchbase.connect(CONNSTR, {
    username: USER,
    password: PASSWORD,
  });
  try {
    const col = cluster.bucket('test').scope('app').collection('events');
    // Seed 4 edge-case OTel documents
    const fixtures = [
      {
        id: 'fls::full',
        doc: {
          ts: '2026-05-01T00:00:01.000000000Z',
          Body: 'Order placed',
          ServiceName: 'checkout',
          SeverityText: 'INFO',
          SecretTopLevel: 'top-secret-value',
          LogAttributes: {
            'http.method': 'POST',
            'http.route': '/orders',
            'user.email': 'alice@example.com',
            'auth.token': 'bearer-secret-123',
            'auth.session': 'sess-999',
          },
          ResourceAttributes: {
            'service.name': 'checkout',
            'host.ip': '10.0.1.25',
            'cloud.region': 'us-east-1',
          },
        },
      },
      {
        id: 'fls::empty_maps',
        doc: {
          ts: '2026-05-01T00:00:02.000000000Z',
          Body: 'Heartbeat',
          ServiceName: 'checkout',
          SeverityText: 'DEBUG',
          LogAttributes: {},
          ResourceAttributes: {},
        },
      },
      {
        id: 'fls::missing_maps',
        doc: {
          ts: '2026-05-01T00:00:03.000000000Z',
          Body: 'Bare log without maps',
          ServiceName: 'checkout',
        },
      },
      {
        id: 'fls::null_maps',
        doc: {
          ts: '2026-05-01T00:00:04.000000000Z',
          Body: 'Null map log',
          ServiceName: 'checkout',
          LogAttributes: null,
        },
      },
    ];

    for (const f of fixtures) {
      await col.upsert(f.id, f.doc);
    }

    // 1. Denylist projection: strip `SecretTopLevel`, `LogAttributes.auth.*`, `LogAttributes.user.email`, `ResourceAttributes.host.ip`
    // Using OBJECT v.name: v.val FOR v IN OBJECT_PAIRS(...) WHEN ... END for wildcard support + OBJECT_REMOVE for top-level
    const denySql = `
      SELECT
        META(d).id AS __cbt_id,
        OBJECT_CONCAT(
          OBJECT_REMOVE(d, "SecretTopLevel", "LogAttributes", "ResourceAttributes"),
          CASE WHEN ISOBJECT(d.\`LogAttributes\`) THEN {
            "LogAttributes": OBJECT p.\`name\`: p.\`val\`
              FOR p IN OBJECT_PAIRS(d.\`LogAttributes\`)
              WHEN p.\`name\` != $denyExact AND p.\`name\` NOT LIKE $denyPrefix
            END
          } ELSE {} END,
          CASE WHEN ISOBJECT(d.\`ResourceAttributes\`) THEN {
            "ResourceAttributes": OBJECT_REMOVE(d.\`ResourceAttributes\`, "host.ip")
          } ELSE {} END
        ) AS doc
      FROM \`test\`.\`app\`.\`events\` AS d
      USE KEYS ["fls::full", "fls::empty_maps", "fls::missing_maps", "fls::null_maps"]
    `;
    const denyRes = await cluster.query(denySql, {
      parameters: { denyExact: 'user.email', denyPrefix: 'auth.%' },
      readOnly: true,
    });

    // 2. Allowlist projection: allow only `ts`, `Body`, `ServiceName`, `LogAttributes.http.*`, `ResourceAttributes.service.name`
    const allowSql = `
      SELECT
        META(d).id AS __cbt_id,
        d.\`ts\`,
        d.\`Body\`,
        d.\`ServiceName\`,
        CASE WHEN ISOBJECT(d.\`LogAttributes\`) THEN
          OBJECT p.\`name\`: p.\`val\`
            FOR p IN OBJECT_PAIRS(d.\`LogAttributes\`)
            WHEN p.\`name\` LIKE $allowPrefix
          END
        ELSE MISSING END AS \`LogAttributes\`,
        CASE WHEN ISOBJECT(d.\`ResourceAttributes\`) THEN
          OBJECT p.\`name\`: p.\`val\`
            FOR p IN OBJECT_PAIRS(d.\`ResourceAttributes\`)
            WHEN p.\`name\` IN $allowResKeys
          END
        ELSE MISSING END AS \`ResourceAttributes\`
      FROM \`test\`.\`app\`.\`events\` AS d
      USE KEYS ["fls::full", "fls::empty_maps", "fls::missing_maps", "fls::null_maps"]
    `;
    const allowRes = await cluster.query(allowSql, {
      parameters: { allowPrefix: 'http.%', allowResKeys: ['service.name'] },
      readOnly: true,
    });

    // 3. Benchmark overhead on 1,000-row scan: baseline vs OBJECT comprehension projection
    const baseTimes = [];
    const flsTimes = [];
    for (let i = 0; i < 30; i++) {
      const t0 = performance.now();
      await cluster.query(
        'SELECT d.ts, d.service, d.message, d.attrs FROM `test`.`app`.`events` AS d WHERE d.ts >= "2026-01-01" LIMIT 500',
        { readOnly: true },
      );
      baseTimes.push(performance.now() - t0);

      const t1 = performance.now();
      await cluster.query(
        `SELECT d.ts, d.service, d.message,
          CASE WHEN ISOBJECT(d.attrs) THEN
            OBJECT p.\`name\`: p.\`val\` FOR p IN OBJECT_PAIRS(d.attrs) WHEN p.\`name\` != $deny END
          ELSE MISSING END AS attrs
         FROM \`test\`.\`app\`.\`events\` AS d WHERE d.ts >= "2026-01-01" LIMIT 500`,
        { parameters: { deny: 'host' }, readOnly: true },
      );
      flsTimes.push(performance.now() - t1);
    }
    baseTimes.sort((a, b) => a - b);
    flsTimes.sort((a, b) => a - b);
    const median = arr => +arr[Math.floor(arr.length / 2)].toFixed(2);

    // Cleanup fixtures
    for (const f of fixtures) {
      await col.remove(f.id).catch(() => {});
    }

    console.log(
      JSON.stringify(
        {
          denyRows: denyRes.rows,
          allowRows: allowRes.rows,
          benchmark500RowsMedianMs: {
            baselineMs: median(baseTimes),
            flsProjectionMs: median(flsTimes),
            deltaMs: +(median(flsTimes) - median(baseTimes)).toFixed(2),
          },
        },
        null,
        2,
      ),
    );
  } finally {
    await cluster.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
