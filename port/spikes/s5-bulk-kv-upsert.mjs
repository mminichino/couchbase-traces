#!/usr/bin/env node
/**
 * Spike S5: Bulk KV Upsert Throughput, CAS Conflicts, and `cbt.v` Versioning
 *
 * Benchmarks Node SDK 4.7.2 KV operations (`insert`, `upsert`, CAS `replace`,
 * `remove`) across batch sizes and concurrency caps for the A5 Data API.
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

async function runWithConcurrency(items, concurrency, worker) {
  let cursor = 0;
  const results = new Array(items.length);
  const runners = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= items.length) break;
        results[idx] = await worker(items[idx], idx);
      }
    },
  );
  await Promise.all(runners);
  return results;
}

async function main() {
  const cluster = await couchbase.connect(CONNSTR, {
    username: USER,
    password: PASSWORD,
  });
  try {
    const col = cluster.bucket('test').scope('app').collection('events');

    // 1. Throughput matrix across batchSizes [100, 1000, 5000] & concurrencies [64, 128, 256, 512]
    const matrix = [];
    for (const batchSize of [100, 1000, 5000]) {
      for (const concurrency of [64, 128, 256, 512]) {
        const docs = Array.from({ length: batchSize }, (_, i) => ({
          key: `s5::bench::${batchSize}::${concurrency}::${i}`,
          val: {
            Timestamp: '2026-05-01T12:00:00.000000000Z',
            Body: `Bulk event payload number ${i} with realistic attributes`,
            ServiceName: 'orders-api',
            SeverityText: 'INFO',
            LogAttributes: { 'http.method': 'POST', 'order.id': `ord-${i}` },
            cbt: { v: 1 },
          },
        }));
        const t0 = performance.now();
        await runWithConcurrency(docs, concurrency, d =>
          col.upsert(d.key, d.val, { expiry: 120 }),
        );
        const totalMs = performance.now() - t0;
        const docsPerSec = Math.round((batchSize / totalMs) * 1000);
        matrix.push({
          batchSize,
          concurrency,
          totalMs: +totalMs.toFixed(1),
          docsPerSec,
        });
      }
    }

    // 2. CAS conflict & `cbt.v` versioned lifecycle verification
    const testKey = 's5::cas::doc-1';
    await col.remove(testKey).catch(() => {});

    // Create (`op_type: create` -> `insert`)
    const ins = await col.insert(
      testKey,
      { Body: 'v1', cbt: { v: 1 } },
      { expiry: 120 },
    );
    const cas1 = ins.cas.toString();

    // Duplicate create -> DocumentExistsError (maps to 409)
    let duplicateCreateError = null;
    try {
      await col.insert(testKey, { Body: 'dup', cbt: { v: 1 } });
    } catch (err) {
      duplicateCreateError = err.constructor.name;
    }

    // Read + CAS replace (`if_cas` match -> increments `cbt.v` to 2)
    const got1 = await col.get(testKey, { withExpiry: true });
    const rep = await col.replace(
      testKey,
      { ...got1.content, Body: 'v2', cbt: { v: (got1.content.cbt?.v ?? 0) + 1 } },
      {
        cas: got1.cas,
        expiry: got1.expiryTime ? new Date(got1.expiryTime * 1000) : undefined,
      },
    );
    const cas2 = rep.cas.toString();

    // Stale CAS replace -> CasMismatchError (maps to 409)
    let staleCasError = null;
    try {
      await col.replace(
        testKey,
        { Body: 'stale', cbt: { v: 3 } },
        { cas: got1.cas },
      );
    } catch (err) {
      staleCasError = err.constructor.name;
    }

    const finalDoc = await col.get(testKey);
    await col.remove(testKey, { cas: rep.cas });

    console.log(
      JSON.stringify(
        {
          throughputMatrix: matrix,
          casLifecycle: {
            cas1,
            cas2,
            casChanged: cas1 !== cas2,
            duplicateCreateError,
            staleCasError,
            finalVersion: finalDoc.content.cbt.v,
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
