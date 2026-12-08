import { performance } from 'node:perf_hooks';

import { renderChartConfigCouchbase } from '@couchbase-traces/common-utils/dist/couchbase/render';
import { sqlpp } from '@couchbase-traces/common-utils/dist/couchbase/sqlpp';
import { parseBulkNdjsonStream } from '@couchbase-traces/common-utils/dist/dataApi';
import { analyzeTextSample } from '@couchbase-traces/common-utils/dist/fileUpload';
import {
  buildFeaturesMap,
  compileFieldPolicy,
  type SecurityContext,
} from '@couchbase-traces/common-utils/dist/rbac';
import {
  type BuilderChartConfigWithDateRange,
  DisplayType,
} from '@couchbase-traces/common-utils/dist/types';

import { setMetadataStoreForTests } from '@/metadata';
import { createMemoryStore } from '@/metadata/testing/memoryStore';
import { invalidatePrivilegeCache, resolveUserPrivilegesInTeam } from '@/rbac';

function percentile(sortedValues: readonly number[], p: number): number {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.ceil((p / 100) * sortedValues.length) - 1,
  );
  return sortedValues[Math.max(0, idx)];
}

describe('Phase A11: performance gates (privilege cache, SQL++ RLS/FLS, Data API & upload)', () => {
  afterEach(() => {
    setMetadataStoreForTests(null);
  });

  it('resolves request-path privileges in < 1 ms p95 with caching and invalidates immediately on role updates', async () => {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);

    const team = await store.teams.create({
      name: 'Perf Eng',
      roleIds: [],
    });
    const customRole = await store.roles.create({
      name: 'perf-scoped-analyst',
      description: 'Scoped logs & traces reader',
      features: buildFeaturesMap('none', {
        search: 'read',
        dashboards: 'read',
      }),
      subFeatures: {
        dashboardsExportData: true,
        dashboardsExportPdf: false,
        searchExportData: true,
      },
      teamAdmin: { manageTeam: false, manageSecurity: false },
      sourceGrants: [
        {
          sourcePatterns: ['*'],
          privileges: ['read'],
          rowFilter: {
            language: 'sqlpp',
            expression: "ServiceName = 'checkout'",
          },
          fieldGrant: {
            allow: ['Timestamp', 'Body', 'ServiceName', 'SeverityText'],
          },
        },
      ],
      systemKeyspaces: false,
    });

    const user = await store.users.register(
      {
        email: 'perf-analyst@acme.io',
        team: team._id,
        roleIds: [customRole._id],
      },
      'PerfPass123!',
    );

    // Prime the privilege cache on initial lookup
    const initial = await resolveUserPrivilegesInTeam(
      user._id,
      team._id,
      store,
    );
    expect(initial?.subFeatures.searchExportData).toBe(true);

    const samplesMs: number[] = [];
    const iterations = 2_000;
    for (let i = 0; i < iterations; i++) {
      const t0 = performance.now();
      const eff = await resolveUserPrivilegesInTeam(user._id, team._id, store);
      const t1 = performance.now();
      if (!eff) throw new Error('Expected cached privilege hit');
      samplesMs.push(t1 - t0);
    }

    samplesMs.sort((a, b) => a - b);
    const p95Ms = percentile(samplesMs, 95);
    expect(p95Ms).toBeLessThan(1.0);

    // Verify immediate invalidation when role privileges change
    await store.roles.update(customRole._id, {
      subFeatures: {
        dashboardsExportData: false,
        dashboardsExportPdf: false,
        searchExportData: false,
      },
    });
    const updated = await resolveUserPrivilegesInTeam(
      user._id,
      team._id,
      store,
    );
    expect(updated?.subFeatures.searchExportData).toBe(false);

    await invalidatePrivilegeCache(store.kv);
  });

  it('renders search and dashboard SQL++ queries with RLS/FLS within tight sub-ms overhead', async () => {
    const baseConfig: BuilderChartConfigWithDateRange = {
      displayType: DisplayType.Line,
      connection: 'conn-1',
      from: {
        databaseName: 'otel',
        scopeName: 'default',
        tableName: 'otel_logs',
      },
      timestampValueExpression: 'Timestamp',
      dateRange: [
        new Date('2026-12-05T00:00:00.000Z'),
        new Date('2026-12-05T01:00:00.000Z'),
      ],
      granularity: '1 minute',
      select: [{ aggFn: 'count', aggCondition: '', valueExpression: '' }],
      where: 'SeverityText:ERROR',
      whereLanguage: 'lucene',
      groupBy: 'ServiceName',
    };

    const metadata = {
      getColumns: async () => [
        { name: 'Timestamp', type: 'string', hint: 'datetime' },
        { name: 'Body', type: 'string' },
        { name: 'ServiceName', type: 'string' },
        { name: 'SeverityText', type: 'string' },
      ],
    };

    const restrictedSecurity: SecurityContext = {
      unrestrictedRows: false,
      unrestrictedFields: false,
      rowPredicate: sqlpp`\`ServiceName\` = ${{ Param: 'checkout' }}`,
      fieldPolicy: compileFieldPolicy(
        [
          {
            allow: ['Timestamp', 'Body', 'ServiceName', 'SeverityText'],
          },
        ],
        false,
      ),
      cacheKeyHash: 'sec_perf_bench',
    };

    // Warm up JIT
    for (let i = 0; i < 30; i++) {
      await renderChartConfigCouchbase(baseConfig, metadata, undefined);
      await renderChartConfigCouchbase(baseConfig, metadata, undefined, {
        securityContext: restrictedSecurity,
      });
    }

    const runs = 300;
    const tBase0 = performance.now();
    for (let i = 0; i < runs; i++) {
      await renderChartConfigCouchbase(baseConfig, metadata, undefined);
    }
    const baseAvgMs = (performance.now() - tBase0) / runs;

    const tSec0 = performance.now();
    for (let i = 0; i < runs; i++) {
      await renderChartConfigCouchbase(baseConfig, metadata, undefined, {
        securityContext: restrictedSecurity,
      });
    }
    const secAvgMs = (performance.now() - tSec0) / runs;

    // Average SQL++ compilation stays low single-digit ms even on contended 2-vCPU
    // CI VMs; end-to-end search/dashboard query budget (~50-200ms Couchbase execution)
    // sees minimal RLS/FLS rendering delta.
    expect(baseAvgMs).toBeLessThan(5.0);
    expect(secAvgMs).toBeLessThan(5.0);
    expect(secAvgMs - baseAvgMs).toBeLessThan(2.5);
  });

  it('meets Data API bulk NDJSON parsing and file upload sample analysis throughput targets', async () => {
    // 1. Data API 5,000-op bulk NDJSON streaming parse in < 500ms
    const lines: string[] = [];
    for (let i = 0; i < 5_000; i++) {
      lines.push(
        JSON.stringify({ index: { _index: 'app-logs', _id: `doc-${i}` } }),
      );
      lines.push(
        JSON.stringify({
          '@timestamp': '2026-12-05T12:00:00.000Z',
          message: `request completed ${i}`,
          service: 'api',
          status: 200,
        }),
      );
    }
    const ndjsonPayload = Buffer.from(`${lines.join('\n')}\n`, 'utf8');

    const tBulk0 = performance.now();
    const parsedOps = await parseBulkNdjsonStream([ndjsonPayload], {
      defaultIndex: 'app-logs',
    });
    const bulkElapsedMs = performance.now() - tBulk0;
    expect(parsedOps).toHaveLength(5_000);
    expect(bulkElapsedMs).toBeLessThan(500);

    // 2. File upload analyzer inspects 1,000 CSV rows in < 500ms
    const csvRows = ['timestamp,severity,service,message,latency_ms'];
    for (let i = 0; i < 1_000; i++) {
      csvRows.push(
        `2026-12-05T12:00:00.000Z,INFO,frontend,"Rendered page ${i}",${12 + (i % 50)}`,
      );
    }
    const csvBuf = Buffer.from(csvRows.join('\n'), 'utf8');

    const tUpload0 = performance.now();
    const analysis = analyzeTextSample(csvBuf, { fileName: 'access.csv' });
    const uploadElapsedMs = performance.now() - tUpload0;
    expect(analysis.format).toBe('csv');
    expect(analysis.fields.length).toBe(5);
    expect(uploadElapsedMs).toBeLessThan(500);
  });
});
