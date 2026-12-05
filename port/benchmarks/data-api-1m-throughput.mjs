#!/usr/bin/env node
/**
 * Phase A5 Throughput Gate Benchmark (1,000,000 log documents by default).
 *
 * Compares sustained bulk document ingestion over the Couchbase Traces Data API
 * (`POST /:target/_bulk` NDJSON) against the shared OTLP KV `Writer` path on
 * the exact same Couchbase Server Enterprise 8.x stack, asserting that the
 * Data API achieves >= 70% of the OTLP ingest writer's documents/sec.
 *
 * Usage:
 *   DATA_API_URL=http://127.0.0.1:4330 \
 *   DATA_API_KEY=cbt_org_... \
 *   DATA_API_TARGET=logs \
 *   BENCH_DOCS=1000000 \
 *   node port/benchmarks/data-api-1m-throughput.mjs
 */

import couchbase from 'couchbase';

const TOTAL_DOCS = Number.parseInt(process.env.BENCH_DOCS ?? '1000000', 10);
const BATCH_SIZE = Number.parseInt(process.env.BENCH_BATCH_SIZE ?? '2000', 10);
const HTTP_INFLIGHT = Number.parseInt(process.env.BENCH_HTTP_INFLIGHT ?? '4', 10);
const KV_CONCURRENCY = Number.parseInt(process.env.BENCH_KV_CONCURRENCY ?? '128', 10);

const DATA_API_URL = (process.env.DATA_API_URL ?? 'http://127.0.0.1:4330').replace(/\/$/, '');
const DATA_API_KEY = process.env.DATA_API_KEY ?? '';
const DATA_API_TARGET = process.env.DATA_API_TARGET ?? 'bench-logs';

const CB_CONNSTR = process.env.CBT_COUCHBASE_CONNSTR ?? 'couchbase://127.0.0.1';
const CB_USER = process.env.CBT_COUCHBASE_INGEST_USER ?? 'Administrator';
const CB_PASS = process.env.CBT_COUCHBASE_INGEST_PASSWORD ?? 'dev-admin-password';
const CB_BUCKET = process.env.CBT_COUCHBASE_BUCKET ?? 'otel';
const CB_SCOPE = process.env.CBT_COUCHBASE_SCOPE ?? 'default';
const CB_COLLECTION = process.env.CBT_COUCHBASE_COLLECTION ?? 'otel_logs';

function buildBulkNdjsonBatch(batchOffset, count, nowIso) {
  const lines = new Array(count * 2);
  for (let i = 0; i < count; i++) {
    const seq = batchOffset + i;
    lines[i * 2] = `{"create":{"_id":"bench-api-${seq}"}}`;
    lines[i * 2 + 1] =
      `{"Timestamp":"${nowIso}","ServiceName":"bench-svc","SeverityText":"INFO","Body":"benchmark log message ${seq}","seq":${seq}}`;
  }
  return `${lines.join('\n')}\n`;
}

async function runOtlpKvBenchmark(collection, totalDocs, nowIso) {
  let nextIdx = 0;
  const expiry = new Date(Date.now() + 3600_000);
  const t0 = performance.now();

  const workers = Array.from({ length: KV_CONCURRENCY }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= totalDocs) return;
      await collection.upsert(
        `bench-otlp-${idx}`,
        {
          Timestamp: nowIso,
          ServiceName: 'bench-svc',
          SeverityText: 'INFO',
          Body: `benchmark log message ${idx}`,
          seq: idx,
        },
        { expiry },
      );
    }
  });
  await Promise.all(workers);
  const elapsedSec = (performance.now() - t0) / 1000;
  return totalDocs / elapsedSec;
}

async function runDataApiBulkBenchmark(totalDocs, nowIso) {
  const headers = {
    'Content-Type': 'application/x-ndjson',
    ...(DATA_API_KEY ? { Authorization: `Bearer ${DATA_API_KEY}` } : {}),
  };
  let nextOffset = 0;
  const t0 = performance.now();

  const workers = Array.from({ length: HTTP_INFLIGHT }, async () => {
    while (true) {
      const offset = nextOffset;
      nextOffset += BATCH_SIZE;
      if (offset >= totalDocs) return;
      const count = Math.min(BATCH_SIZE, totalDocs - offset);
      const body = buildBulkNdjsonBatch(offset, count, nowIso);
      const res = await fetch(`${DATA_API_URL}/${DATA_API_TARGET}/_bulk`, {
        method: 'POST',
        headers,
        body,
      });
      if (!res.ok) {
        throw new Error(`Bulk HTTP ${res.status}: ${await res.text()}`);
      }
      const json = await res.json();
      if (json.errors) {
        throw new Error(`Bulk batch at offset ${offset} returned item errors`);
      }
    }
  });
  await Promise.all(workers);
  const elapsedSec = (performance.now() - t0) / 1000;
  return totalDocs / elapsedSec;
}

const nowIso = new Date().toISOString();
const cluster = await couchbase.connect(CB_CONNSTR, {
  username: CB_USER,
  password: CB_PASS,
});
try {
  const collection = cluster.bucket(CB_BUCKET).scope(CB_SCOPE).collection(CB_COLLECTION);
  const otlpDocsPerSec = await runOtlpKvBenchmark(collection, TOTAL_DOCS, nowIso);
  const bulkDocsPerSec = await runDataApiBulkBenchmark(TOTAL_DOCS, nowIso);
  const ratio = bulkDocsPerSec / otlpDocsPerSec;

  console.log(
    JSON.stringify(
      {
        totalDocs: TOTAL_DOCS,
        otlpDocsPerSec: Math.round(otlpDocsPerSec),
        dataApiDocsPerSec: Math.round(bulkDocsPerSec),
        ratio: Number(ratio.toFixed(3)),
        pass: ratio >= 0.7,
      },
      null,
      2,
    ),
  );
  if (ratio < 0.7) {
    process.exitCode = 1;
  }
} finally {
  await cluster.close();
}
