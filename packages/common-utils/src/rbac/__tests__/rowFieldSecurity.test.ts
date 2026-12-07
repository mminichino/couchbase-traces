import { MetadataCache } from '@/core/metadata';
import { CouchbaseQueryError } from '@/couchbase/errors';
import { Metadata } from '@/couchbase/metadata';
import { renderChartConfigCouchbase } from '@/couchbase/render';
import { ROW_ID_ALIAS } from '@/couchbase/render/rowId';
import { getServiceMapQueryCouchbase } from '@/couchbase/serviceMap';
import type {
  CouchbaseFormat,
  CouchbaseQueryInputs,
  CouchbaseResultSet,
  DataClient,
} from '@/couchbase/types';
import {
  applyFieldPolicyToDocument,
  assertSqlExpressionFieldsAllowed,
  buildFeaturesMap,
  buildSecurityContextCacheHash,
  compileFieldPolicy,
  compileRowPolicy,
  compileSecurityContext,
  compileSingleRowFilter,
  extractStructuralSourceFields,
  filterColumnsByPolicy,
  getMapAccessMode,
  intersectFieldPolicies,
  intersectSecurityContexts,
  isFieldQueryAllowed,
  isRestrictedSecurityContext,
  matchFieldWildcard,
  type PrincipalContext,
  renderMapComprehensionSql,
  resolveEffectivePrivileges,
  resolveSourceAccess,
  resolveTemplateVariable,
  type RoleDefinition,
  SourceGrantSchema,
  UNRESTRICTED_FIELD_POLICY,
  UNRESTRICTED_SECURITY_CONTEXT,
} from '@/rbac';
import {
  DisplayType,
  MetricsDataType,
  SourceKind,
  type TTraceSource,
} from '@/types';

function makePrincipal(
  overrides: Partial<PrincipalContext> = {},
): PrincipalContext {
  return {
    userId: 'u-1',
    email: 'alice@acme.io',
    name: 'Alice',
    isSuperuser: false,
    activeTeamId: 'team-1',
    memberTeamIds: ['team-1'],
    ...overrides,
  };
}

function makeMockClient(
  handler: (q: string, params?: Record<string, unknown>) => unknown[],
): DataClient & {
  queries: Array<{ query: string; params?: Record<string, unknown> }>;
} {
  const queries: Array<{ query: string; params?: Record<string, unknown> }> =
    [];
  return {
    requestTimeoutMs: 5000,
    queries,
    async query<F extends CouchbaseFormat>(
      inputs: CouchbaseQueryInputs<F>,
    ): Promise<CouchbaseResultSet<F>> {
      queries.push({ query: inputs.query, params: inputs.query_params });
      const data = handler(inputs.query, inputs.query_params);
      return {
        query_id: 'q1',
        async json() {
          return JSON.parse(
            JSON.stringify({
              data,
              meta: [],
              rows: data.length,
              statistics: { elapsed: 0, rows_read: 0, bytes_read: 0 },
            }),
          );
        },
        stream() {
          throw new Error('not implemented');
        },
        async text() {
          return JSON.stringify(data);
        },
        close() {},
      };
    },
    async close() {},
  };
}

function makeMockMetadata() {
  const cache = new MetadataCache();
  const client = makeMockClient(q => {
    if (q.startsWith('INFER ')) {
      return [
        [
          {
            properties: {
              Timestamp: { type: 'string', samples: ['2026-01-01T00:00:00Z'] },
              ServiceName: {
                type: 'string',
                samples: ['checkout', 'secret-svc'],
              },
              SeverityText: { type: 'string', samples: ['INFO', 'ERROR'] },
              Body: { type: 'string', samples: ['secret body'] },
              Duration: { type: 'number', samples: [42] },
              TraceId: { type: 'string', samples: ['t1'] },
              SpanId: { type: 'string', samples: ['s1'] },
              ParentSpanId: { type: 'string', samples: ['p1'] },
              MetricName: { type: 'string', samples: ['http.latency'] },
              LogAttributes: {
                type: 'object',
                properties: {
                  'http.method': { type: 'string', samples: ['GET'] },
                  'http.status': { type: 'number', samples: [200] },
                  'http.token': { type: 'string', samples: ['tok_secret'] },
                  secret_key: { type: 'string', samples: ['hidden'] },
                },
              },
              SpanAttributes: {
                type: 'object',
                properties: {
                  'http.method': { type: 'string', samples: ['POST'] },
                  'auth.secret': { type: 'string', samples: ['shh'] },
                },
              },
              ResourceAttributes: {
                type: 'object',
                properties: {
                  'service.name': { type: 'string', samples: ['checkout'] },
                },
              },
            },
          },
        ],
      ];
    }
    if (q.includes('UNNEST OBJECT_NAMES')) {
      return ['http.method', 'http.status', 'http.token', 'secret_key'];
    }
    if (q.includes('SELECT DISTINCT RAW m.`MetricName`')) {
      return ['http.latency', 'db.latency'];
    }
    if (q.includes('COUNT(*) AS `count`')) {
      return [
        { value: 'checkout', count: 10 },
        { value: 'payments', count: 5 },
      ];
    }
    return [];
  });
  return { client, cache, metadata: new Metadata(client, cache) };
}

describe('Phase A4: Row-level and field-level security', () => {
  describe('SourceGrantSchema & privilege evaluation rules', () => {
    it('rejects write/delete/manage privileges on row- or field-restricted grants', () => {
      const badRow = SourceGrantSchema.safeParse({
        sourcePatterns: ['src-1'],
        privileges: ['read', 'write'],
        rowFilter: { language: 'lucene', expression: 'ServiceName:checkout' },
      });
      expect(badRow.success).toBe(false);

      const badField = SourceGrantSchema.safeParse({
        sourcePatterns: ['src-1'],
        privileges: ['delete'],
        fieldGrant: { allow: ['ServiceName'] },
      });
      expect(badField.success).toBe(false);

      const good = SourceGrantSchema.safeParse({
        sourcePatterns: ['src-1'],
        privileges: ['read', 'createDoc'],
        rowFilter: { language: 'lucene', expression: 'ServiceName:checkout' },
        fieldGrant: {
          allow: ['ServiceName', 'LogAttributes.http.*'],
          except: ['LogAttributes.http.token'],
        },
      });
      expect(good.success).toBe(true);
    });

    it('strips write/delete/manage when effective access is restricted and unions unrestricted role', () => {
      const restrictedRole: RoleDefinition = {
        id: 'r-restricted',
        name: 'Restricted Reader',
        description: '',
        builtIn: false,
        superuser: false,
        features: buildFeaturesMap('read'),
        subFeatures: {
          searchExportData: false,
          dashboardsExportData: false,
          dashboardsExportPdf: false,
        },
        teamAdmin: { manageTeam: false, manageSecurity: false },
        sourceGrants: [
          {
            sourcePatterns: ['src-logs'],
            privileges: ['read', 'createDoc'],
            rowFilter: {
              language: 'sqlpp',
              expression: "d.ServiceName = 'web'",
            },
            fieldGrant: { allow: ['ServiceName'] },
          },
        ],
        systemKeyspaces: false,
      };

      const effRestricted = resolveEffectivePrivileges({
        principal: makePrincipal({ email: 'alice@example.com' }),
        teamRoles: [],
        membershipRoles: [restrictedRole],
      });
      const src1 = resolveSourceAccess(effRestricted, {
        id: 'src-logs',
        name: 'src-logs',
      });
      expect(src1.unrestrictedRows).toBe(false);
      expect(src1.unrestrictedFields).toBe(false);
      expect([...src1.privileges]).toEqual(['read', 'createDoc']);
      expect(effRestricted.principal?.email).toBe('alice@example.com');

      const fullReaderRole: RoleDefinition = {
        ...restrictedRole,
        id: 'r-full',
        sourceGrants: [
          { sourcePatterns: ['*'], privileges: ['read', 'write'] },
        ],
      };
      const effUnioned = resolveEffectivePrivileges({
        principal: makePrincipal(),
        teamRoles: [fullReaderRole],
        membershipRoles: [restrictedRole],
      });
      const srcUnioned = resolveSourceAccess(effUnioned, {
        id: 'src-logs',
        name: 'src-logs',
      });
      expect(srcUnioned.unrestrictedRows).toBe(true);
      expect(srcUnioned.unrestrictedFields).toBe(true);
      expect(srcUnioned.privileges.has('write')).toBe(true);
    });
  });

  describe('FieldPolicy & SQL++ comprehension compiler', () => {
    it('evaluates wildcards, grant exceptions, multi-role union, and map modes', () => {
      expect(
        matchFieldWildcard('LogAttributes.http.*', 'LogAttributes.http.method'),
      ).toBe(true);
      expect(
        matchFieldWildcard('LogAttributes.http.*', 'LogAttributes.http_other'),
      ).toBe(false);
      expect(matchFieldWildcard('*', 'Body')).toBe(true);

      const policy = compileFieldPolicy(
        [
          {
            allow: ['ServiceName', 'SeverityText', 'LogAttributes.http.*'],
            except: ['LogAttributes.http.token'],
          },
          {
            allow: ['Duration', 'LogAttributes.secret_key'],
          },
        ],
        false,
      );

      const maps = new Set(['LogAttributes', 'SpanAttributes']);
      expect(isFieldQueryAllowed(policy, 'Timestamp', maps)).toBe(true);
      expect(isFieldQueryAllowed(policy, ROW_ID_ALIAS, maps)).toBe(true);
      expect(isFieldQueryAllowed(policy, 'ServiceName', maps)).toBe(true);
      expect(isFieldQueryAllowed(policy, 'Duration', maps)).toBe(true);
      expect(isFieldQueryAllowed(policy, 'Body', maps)).toBe(false);
      expect(
        isFieldQueryAllowed(policy, 'LogAttributes.http.method', maps),
      ).toBe(true);
      expect(
        isFieldQueryAllowed(policy, 'LogAttributes.http.token', maps),
      ).toBe(false);
      expect(
        isFieldQueryAllowed(policy, 'LogAttributes.secret_key', maps),
      ).toBe(true);
      expect(isFieldQueryAllowed(policy, 'LogAttributes', maps)).toBe(false);
      expect(getMapAccessMode(policy, 'LogAttributes')).toBe('partial');
      expect(getMapAccessMode(policy, 'SpanAttributes')).toBe('none');

      const comp = renderMapComprehensionSql(policy, 'LogAttributes', 'd');
      expect(comp).not.toBeNull();
      expect(comp!.statement).toContain(
        'OBJECT p.`name`: p.`val` FOR p IN OBJECT_PAIRS(IFMISSINGORNULL(`d`.`LogAttributes`, {})) WHEN',
      );
      expect(comp!.statement).toContain('SUBSTR(p.`name`, 0,');
      expect(Object.values(comp!.parameters)).toContain('http.');
      expect(Object.values(comp!.parameters)).toContain('http.token');

      const filteredDoc = applyFieldPolicyToDocument(
        {
          Timestamp: '2026-01-01T00:00:00Z',
          ServiceName: 'checkout',
          Body: 'top-secret',
          LogAttributes: {
            'http.method': 'GET',
            'http.token': 'tok-123',
            secret_key: 'allowed-by-grant-2',
            other: 'blocked',
          },
          SpanAttributes: { 'http.method': 'POST' },
        },
        policy,
        maps,
      );
      expect(filteredDoc).toEqual({
        Timestamp: '2026-01-01T00:00:00Z',
        ServiceName: 'checkout',
        LogAttributes: {
          'http.method': 'GET',
          secret_key: 'allowed-by-grant-2',
        },
      });

      const cols = filterColumnsByPolicy(
        [
          { name: 'Timestamp' },
          { name: 'ServiceName' },
          { name: 'Body' },
          { name: 'LogAttributes' },
          { name: 'SpanAttributes' },
        ],
        policy,
        maps,
      );
      expect(cols.map(c => c.name)).toEqual([
        'Timestamp',
        'ServiceName',
        'LogAttributes',
      ]);
    });

    it('extracts custom structural fields from source expressions', () => {
      const fields = extractStructuralSourceFields({
        timestampValueExpression: 'd.CustomTs',
        traceIdExpression: 'CustomTraceId',
      });
      expect(fields).toContain('CustomTs');
      expect(fields).toContain('CustomTraceId');
      expect(fields).toContain('Timestamp');
    });
  });

  describe('SQL++ clause field security validator', () => {
    const policy = compileFieldPolicy(
      [
        {
          allow: ['ServiceName', 'Duration', 'LogAttributes.http.*'],
          except: ['LogAttributes.http.token'],
        },
      ],
      false,
    );
    const maps = new Set(['LogAttributes', 'SpanAttributes']);

    it('permits allowed columns, subscripts, COUNT(*), multiplication, and META(d).id', () => {
      expect(() =>
        assertSqlExpressionFieldsAllowed(
          "LOWER(d.ServiceName) = 'checkout' AND Duration * 1000 > 50 AND LogAttributes['http.method'] = 'GET'",
          policy,
          { mapColumns: maps },
        ),
      ).not.toThrow();

      expect(() =>
        assertSqlExpressionFieldsAllowed('COUNT(*) * 2', policy, {
          mapColumns: maps,
        }),
      ).not.toThrow();

      expect(() =>
        assertSqlExpressionFieldsAllowed('COUNT(DISTINCT *)', policy, {
          mapColumns: maps,
        }),
      ).not.toThrow();

      expect(() =>
        assertSqlExpressionFieldsAllowed('META(d).id', policy, {
          mapColumns: maps,
        }),
      ).not.toThrow();

      expect(() =>
        assertSqlExpressionFieldsAllowed(
          'ANY v IN [1, 2] SATISFIES v > 0 END',
          policy,
          { mapColumns: maps },
        ),
      ).not.toThrow();
    });

    it('rejects denied fields, partial map root, whole-object functions, wildcards, and subqueries', () => {
      const deniedCases = [
        'Body',
        "d.Body LIKE '%secret%'",
        "LogAttributes['http.token']",
        'LogAttributes.`http.token`',
        'LogAttributes',
        'ENCODE_JSON(d)',
        'OBJECT_NAMES(d.LogAttributes)',
        'OBJECT_VALUES(LogAttributes)',
        'OBJECT_PAIRS(d)',
        'SELF',
        'd',
        'd.*',
        'ARRAY_AGG(*)',
        'META(d).xattrs',
        "CURL('http://evil.internal')",
        'ServiceName IN (SELECT RAW s FROM other_bucket s)',
        "ServiceName = 'unterminated",
      ];

      for (const expr of deniedCases) {
        expect(() =>
          assertSqlExpressionFieldsAllowed(expr, policy, { mapColumns: maps }),
        ).toThrow(CouchbaseQueryError);
      }
    });
  });

  describe('RowPolicy template binding & fail-closed behavior', () => {
    const { metadata } = makeMockMetadata();
    const tc = {
      connectionId: 'conn-1',
      databaseName: 'otel',
      scopeName: 'default',
      tableName: 'otel_logs',
    };

    it('resolves principal placeholders and fails closed on missing attributes', async () => {
      expect(
        resolveTemplateVariable(
          'user.email',
          makePrincipal({ email: 'alice@acme.io' }),
        ),
      ).toEqual({ status: 'value', value: 'alice@acme.io' });
      expect(
        resolveTemplateVariable('user.attributes.dept', makePrincipal()),
      ).toEqual({ status: 'missing' });
      expect(
        resolveTemplateVariable('system.secret', makePrincipal()).status,
      ).toBe('invalid');

      const missingSql = await compileSingleRowFilter(
        {
          language: 'sqlpp',
          expression: "d.ServiceName = '{{user.attributes.dept}}'",
        },
        { metadata, tableConnection: tc, principal: makePrincipal() },
      );
      expect(missingSql.statement).toBe('(1 = 0)');

      const missingLucene = await compileSingleRowFilter(
        {
          language: 'lucene',
          expression: 'ServiceName:{{user.attributes.dept}}',
        },
        { metadata, tableConnection: tc, principal: makePrincipal() },
      );
      expect(missingLucene.statement).toBe('(1 = 0)');
    });

    it('expands {{user.teams}} to team ids only and {{team.id}} to the active team id (M10)', async () => {
      // The principal carries ids only; a rename cannot change the expansion.
      const principal = makePrincipal({
        activeTeamId: 'team-id-1',
        memberTeamIds: ['team-id-1', 'team-id-2', 'team-id-1'],
      });
      expect(resolveTemplateVariable('user.teams', principal)).toEqual({
        status: 'value',
        value: ['team-id-1', 'team-id-2'],
      });
      expect(resolveTemplateVariable(' team.id ', principal)).toEqual({
        status: 'value',
        value: 'team-id-1',
      });
      expect(
        resolveTemplateVariable('team.id', makePrincipal({ activeTeamId: '' })),
      ).toEqual({ status: 'missing' });
      expect(
        resolveTemplateVariable(
          'user.teams',
          makePrincipal({ memberTeamIds: [] }),
        ),
      ).toEqual({ status: 'missing' });

      const sql = await compileSingleRowFilter(
        {
          language: 'sqlpp',
          expression: 'd.TeamId = {{team.id}} AND d.Owner IN {{user.teams}}',
        },
        { metadata, tableConnection: tc, principal },
      );
      expect(Object.values(sql.parameters)).toContain('team-id-1');
      expect(Object.values(sql.parameters)).toContainEqual([
        'team-id-1',
        'team-id-2',
      ]);
    });

    it('binds untrusted attribute values as SQL++ parameters in both SQL++ and Lucene without injection', async () => {
      const maliciousPrincipal = makePrincipal({
        email: "alice' OR 1=1 --@acme.io",
        name: 'Alice") OR Body:*',
        memberTeamIds: ['team-alpha', 'team-beta'],
        attributes: {
          env: 'prod OR SeverityText:ERROR',
        },
      });

      const sqlPred = await compileSingleRowFilter(
        {
          language: 'sqlpp',
          expression:
            "d.LogAttributes['user.email'] = '{{user.email}}' AND d.ServiceName IN {{user.teams}} AND d.SeverityText = 'svc-{{user.attributes.env}}'",
        },
        { metadata, tableConnection: tc, principal: maliciousPrincipal },
      );
      expect(sqlPred.statement).not.toContain('1=1');
      expect(Object.values(sqlPred.parameters)).toContain(
        "alice' OR 1=1 --@acme.io",
      );
      expect(Object.values(sqlPred.parameters)).toContainEqual([
        'team-alpha',
        'team-beta',
      ]);

      const lucenePred = await compileSingleRowFilter(
        {
          language: 'lucene',
          expression:
            'ServiceName:"{{user.attributes.env}}" AND SeverityText:{{user.teams}}',
        },
        { metadata, tableConnection: tc, principal: maliciousPrincipal },
      );
      expect(lucenePred.statement).not.toContain('SeverityText:ERROR');
      expect(Object.values(lucenePred.parameters)).toContain(
        'prod OR SeverityText:ERROR',
      );
      expect(Object.values(lucenePred.parameters)).toContain('team-alpha');
      expect(Object.values(lucenePred.parameters)).toContain('team-beta');
    });

    it('unions multiple row filters with OR', async () => {
      const unioned = await compileRowPolicy(
        [
          { language: 'sqlpp', expression: "d.ServiceName = 'checkout'" },
          { language: 'lucene', expression: 'SeverityText:ERROR' },
        ],
        false,
        { metadata, tableConnection: tc },
      );
      expect(unioned).not.toBeNull();
      expect(unioned!.statement).toContain(' OR ');
      expect(Object.values(unioned!.parameters)).toContain('%error%');
    });
  });

  describe('SQL++ chart renderer & metadata security integration', () => {
    const { metadata, client } = makeMockMetadata();

    async function makeSecContext() {
      const role: RoleDefinition = {
        id: 'role-sec',
        name: 'Checkout Reader',
        description: '',
        builtIn: false,
        superuser: false,
        features: buildFeaturesMap('read'),
        subFeatures: {
          searchExportData: false,
          dashboardsExportData: false,
          dashboardsExportPdf: false,
        },
        teamAdmin: { manageTeam: false, manageSecurity: false },
        sourceGrants: [
          {
            sourcePatterns: ['src-logs'],
            privileges: ['read'],
            rowFilter: {
              language: 'lucene',
              expression: 'ServiceName:{{user.attributes.service}}',
            },
            fieldGrant: {
              allow: [
                'ServiceName',
                'SeverityText',
                'Duration',
                'LogAttributes.http.*',
                'SpanAttributes.http.*',
                'ResourceAttributes.*',
              ],
              except: ['LogAttributes.http.token'],
            },
          },
        ],
        systemKeyspaces: false,
      };
      const eff = resolveEffectivePrivileges({
        principal: makePrincipal({
          email: 'dev@acme.io',
          attributes: { service: 'checkout' },
        }),
        teamRoles: [],
        membershipRoles: [role],
      });
      const access = resolveSourceAccess(eff, {
        id: 'src-logs',
        name: 'src-logs',
      });
      return compileSecurityContext({
        unrestrictedRows: access.unrestrictedRows,
        rowFilters: access.rowFilters,
        unrestrictedFields: access.unrestrictedFields,
        fieldGrants: access.fieldGrants,
        principal: eff.principal,
        metadata,
        tableConnection: {
          connectionId: 'conn-1',
          databaseName: 'otel',
          scopeName: 'default',
          tableName: 'otel_logs',
        },
      });
    }

    it('rewrites SELECT *, string selects, and partial maps while injecting RLS WHERE predicate', async () => {
      const sec = await makeSecContext();
      expect(isRestrictedSecurityContext(sec)).toBe(true);
      expect(
        buildSecurityContextCacheHash({
          unrestrictedRows: sec.unrestrictedRows,
          unrestrictedFields: sec.unrestrictedFields,
          rowPredicate: sec.rowPredicate,
          fieldPolicy: sec.fieldPolicy,
        }),
      ).toMatch(/^sec_[0-9a-f]+_\d+$/);

      const starQuery = await renderChartConfigCouchbase(
        {
          connection: 'conn-1',
          from: {
            databaseName: 'otel',
            scopeName: 'default',
            tableName: 'otel_logs',
          },
          timestampValueExpression: 'Timestamp',
          dateRange: [
            new Date('2026-01-01T00:00:00Z'),
            new Date('2026-01-01T01:00:00Z'),
          ],
          select: '*',
          where: '',
          whereLanguage: 'lucene',
        },
        metadata,
        undefined,
        { securityContext: sec },
      );

      expect(starQuery.sql).not.toContain('d.*');
      expect(starQuery.sql).not.toContain('`Body`');
      expect(starQuery.sql).toContain('`d`.`ServiceName`');
      expect(starQuery.sql).toContain(
        'OBJECT p.`name`: p.`val` FOR p IN OBJECT_PAIRS(IFMISSINGORNULL(`d`.`LogAttributes`, {})) WHEN',
      );
      expect(Object.values(starQuery.params)).toContain('checkout');

      const stringListQuery = await renderChartConfigCouchbase(
        {
          connection: 'conn-1',
          from: {
            databaseName: 'otel',
            scopeName: 'default',
            tableName: 'otel_logs',
          },
          timestampValueExpression: 'Timestamp',
          dateRange: [
            new Date('2026-01-01T00:00:00Z'),
            new Date('2026-01-01T01:00:00Z'),
          ],
          select: 'Timestamp, ServiceName, Body, LogAttributes',
          where: 'error',
          whereLanguage: 'lucene',
          implicitColumnExpression: 'Body',
        },
        metadata,
        undefined,
        { securityContext: sec },
      );
      expect(stringListQuery.sql).not.toContain('`Body`');
      expect(stringListQuery.sql).toContain('AS `LogAttributes`');
    });

    it('blocks oracle probes in SELECT, WHERE, GROUP BY, HAVING, ORDER BY, and raw SQL, while allowing structural correlations', async () => {
      const sec = await makeSecContext();
      const baseCfg = {
        connection: 'conn-1',
        from: {
          databaseName: 'otel',
          scopeName: 'default',
          tableName: 'otel_logs',
        },
        timestampValueExpression: 'Timestamp',
        dateRange: [
          new Date('2026-01-01T00:00:00Z'),
          new Date('2026-01-01T01:00:00Z'),
        ] as [Date, Date],
      };

      await expect(
        renderChartConfigCouchbase(
          {
            ...baseCfg,
            select: 'ServiceName',
            where: 'Body:secret',
            whereLanguage: 'lucene',
          },
          metadata,
          undefined,
          { securityContext: sec },
        ),
      ).rejects.toThrow(CouchbaseQueryError);

      await expect(
        renderChartConfigCouchbase(
          {
            ...baseCfg,
            select: 'ServiceName',
            where: "ServiceName = 'checkout'",
            whereLanguage: 'sql',
          },
          metadata,
          undefined,
          { securityContext: sec },
        ),
      ).rejects.toThrow(CouchbaseQueryError);

      const traceCorr = await renderChartConfigCouchbase(
        {
          ...baseCfg,
          select: 'ServiceName, TraceId',
          where: "TraceId = 'abc123'",
          whereLanguage: 'sql',
        },
        metadata,
        undefined,
        { securityContext: sec },
      );
      expect(traceCorr.sql).toContain('TraceId');
      expect(Object.values(traceCorr.params)).toContain('checkout');

      await expect(
        renderChartConfigCouchbase(
          {
            ...baseCfg,
            select: [{ aggFn: 'count', valueExpression: '' }],
            groupBy: "LogAttributes['http.token']",
            where: '',
            whereLanguage: 'lucene',
          },
          metadata,
          undefined,
          { securityContext: sec },
        ),
      ).rejects.toThrow(CouchbaseQueryError);

      await expect(
        renderChartConfigCouchbase(
          {
            ...baseCfg,
            select: 'ServiceName',
            orderBy: 'Body DESC',
            where: '',
            whereLanguage: 'lucene',
          },
          metadata,
          undefined,
          { securityContext: sec },
        ),
      ).rejects.toThrow(CouchbaseQueryError);

      await expect(
        renderChartConfigCouchbase(
          {
            configType: 'sql',
            connection: 'conn-1',
            sqlTemplate: 'SELECT * FROM otel.default.otel_logs LIMIT 1',
          },
          metadata,
          undefined,
          { securityContext: sec },
        ),
      ).rejects.toThrow(CouchbaseQueryError);
    });

    it('propagates security context to service map and multi-series metrics', async () => {
      const sec = await makeSecContext();
      const traceSource: TTraceSource = {
        id: 'src-logs',
        name: 'Traces',
        kind: SourceKind.Trace,
        connection: 'conn-1',
        from: {
          databaseName: 'otel',
          scopeName: 'default',
          tableName: 'otel_logs',
        },
        timestampValueExpression: 'Timestamp',
        defaultTableSelectExpression: 'Timestamp, ServiceName',
        spanNameExpression: 'ServiceName',
        spanKindExpression: 'SeverityText',
        durationExpression: 'Duration',
        durationPrecision: 3,
        traceIdExpression: 'TraceId',
        spanIdExpression: 'SpanId',
        parentSpanIdExpression: 'ParentSpanId',
        serviceNameExpression: "ResourceAttributes['service.name']",
        statusCodeExpression: 'SeverityText',
      };
      const smQuery = await getServiceMapQueryCouchbase({
        source: traceSource,
        dateRange: [
          new Date('2026-01-01T00:00:00Z'),
          new Date('2026-01-01T01:00:00Z'),
        ],
        samplingFactor: 1,
        metadata,
        renderOptions: { securityContext: sec },
      });
      expect(Object.values(smQuery.params)).toContain('checkout');

      await expect(
        renderChartConfigCouchbase(
          {
            connection: 'conn-1',
            from: {
              databaseName: 'otel',
              scopeName: 'default',
              tableName: 'otel_logs',
            },
            timestampValueExpression: 'Timestamp',
            dateRange: [
              new Date('2026-01-01T00:00:00Z'),
              new Date('2026-01-01T01:00:00Z'),
            ],
            displayType: DisplayType.Line,
            granularity: '1 minute',
            metricTables: {
              gauge: 'otel_logs',
              histogram: 'otel_logs',
              sum: 'otel_logs',
              summary: 'otel_logs',
              'exponential histogram': 'otel_logs',
            },
            select: [
              {
                aggFn: 'avg',
                valueExpression: 'Value',
                metricName: 'cpu.util',
                metricType: MetricsDataType.Gauge,
              },
              {
                aggFn: 'max',
                valueExpression: 'Value',
                metricName: 'mem.util',
                metricType: MetricsDataType.Gauge,
              },
            ],
            groupBy: 'Body',
            where: '',
          },
          metadata,
          undefined,
          { securityContext: sec },
        ),
      ).rejects.toThrow(CouchbaseQueryError);
    });

    it('enforces RLS + FLS and cache isolation across Metadata methods', async () => {
      const sec = await makeSecContext();
      const cache = new MetadataCache();
      const securedMeta = new Metadata(client, cache, { securityContext: sec });
      const unrestrictedMeta = new Metadata(client, cache);

      const tc = {
        connectionId: 'conn-1',
        databaseName: 'otel',
        scopeName: 'default',
        tableName: 'otel_logs',
        dateRange: [
          new Date('2026-01-01T00:00:00Z'),
          new Date('2026-01-01T01:00:00Z'),
        ] as [Date, Date],
        timestampValueExpression: 'Timestamp',
      };

      const unrestrictedCols = await unrestrictedMeta.getColumns(tc);
      const restrictedCols = await securedMeta.getColumns(tc);
      expect(unrestrictedCols.map(c => c.name)).toContain('Body');
      expect(restrictedCols.map(c => c.name)).not.toContain('Body');
      expect(restrictedCols.map(c => c.name)).toContain('LogAttributes');

      const mapKeys = await securedMeta.getMapKeys({
        ...tc,
        column: 'LogAttributes',
      });
      expect(mapKeys).toEqual(['http.method', 'http.status']);

      await expect(
        securedMeta.getMapValues({
          ...tc,
          column: 'LogAttributes',
          key: 'http.token',
        }),
      ).rejects.toThrow(CouchbaseQueryError);

      await expect(
        securedMeta.getKeyValues({
          chartConfig: {
            connection: 'conn-1',
            from: tc,
            dateRange: tc.dateRange,
            timestampValueExpression: 'Timestamp',
          },
          keys: ['Body'],
        }),
      ).rejects.toThrow(CouchbaseQueryError);

      const validExpr = await securedMeta.validateExpression({
        ...tc,
        expression: 'LOWER(d.ServiceName)',
      });
      expect(validExpr.ok).toBe(true);

      const deniedExpr = await securedMeta.validateExpression({
        ...tc,
        expression: 'LOWER(d.Body)',
      });
      expect(deniedExpr.ok).toBe(false);
    });

    it('rewrites aliased, expression, full-map, none-map, and all-denied string selects', async () => {
      const fullMapPolicy = compileFieldPolicy(
        [{ allow: ['ServiceName', 'LogAttributes.*'] }],
        false,
        ['Timestamp'],
      );
      const secFullMap = await compileSecurityContext({
        unrestrictedRows: true,
        rowFilters: [],
        unrestrictedFields: false,
        fieldGrants: [{ allow: ['ServiceName', 'LogAttributes.*'] }],
        metadata,
        tableConnection: {
          connectionId: 'conn-1',
          databaseName: 'otel',
          scopeName: 'default',
          tableName: 'otel_logs',
        },
      });
      expect(fullMapPolicy.unrestricted).toBe(false);

      const renderedAliased = await renderChartConfigCouchbase(
        {
          connection: 'conn-1',
          from: {
            databaseName: 'otel',
            scopeName: 'default',
            tableName: 'otel_logs',
          },
          timestampValueExpression: 'Timestamp',
          dateRange: [
            new Date('2026-01-01T00:00:00Z'),
            new Date('2026-01-01T01:00:00Z'),
          ],
          select:
            'ServiceName AS svc, ServiceName AS "SvcTitle", LogAttributes AS attrs, ResourceAttributes, LOWER(d.ServiceName)',
          where: '',
        },
        metadata,
        undefined,
        { securityContext: secFullMap },
      );
      expect(renderedAliased.sql).toContain('AS `svc`');
      expect(renderedAliased.sql).toContain('AS `SvcTitle`');
      expect(renderedAliased.sql).toContain('`d`.`LogAttributes` AS `attrs`');
      expect(renderedAliased.sql).not.toContain('ResourceAttributes');
      expect(renderedAliased.sql).toContain('LOWER(d.ServiceName)');

      const renderedFallback = await renderChartConfigCouchbase(
        {
          connection: 'conn-1',
          from: {
            databaseName: 'otel',
            scopeName: 'default',
            tableName: 'otel_logs',
          },
          timestampValueExpression: 'Timestamp',
          dateRange: [
            new Date('2026-01-01T00:00:00Z'),
            new Date('2026-01-01T01:00:00Z'),
          ],
          select: 'Body, ResourceAttributes',
          where: '',
        },
        metadata,
        undefined,
        { securityContext: secFullMap },
      );
      expect(renderedFallback.sql).toContain('`d`.`Timestamp`');
      expect(renderedFallback.sql).not.toContain('Body');
    });
  });

  describe('Policy intersection, document sanitization, and SQL++ template edge cases', () => {
    it('intersects field policies across wildcard, exact, map, and unrestricted combinations', () => {
      const pWild = compileFieldPolicy(
        [
          {
            allow: ['Service*', 'LogAttributes.http.*'],
            except: ['LogAttributes.http.secret'],
          },
        ],
        false,
        ['Timestamp'],
      );
      const pExact = compileFieldPolicy(
        [
          {
            allow: [
              'ServiceName',
              'LogAttributes.http.method',
              'LogAttributes',
              'Body',
            ],
            except: ['ServiceInternal'],
          },
        ],
        false,
        ['TraceId'],
      );

      expect(
        intersectFieldPolicies(
          UNRESTRICTED_FIELD_POLICY,
          UNRESTRICTED_FIELD_POLICY,
        ).unrestricted,
      ).toBe(true);
      expect(
        intersectFieldPolicies(UNRESTRICTED_FIELD_POLICY, pExact).unrestricted,
      ).toBe(false);
      expect(
        intersectFieldPolicies(pWild, UNRESTRICTED_FIELD_POLICY).unrestricted,
      ).toBe(false);

      const both = intersectFieldPolicies(pWild, pExact);
      expect(both.alwaysAllowed.has('Timestamp')).toBe(true);
      expect(both.alwaysAllowed.has('TraceId')).toBe(true);
      expect(isFieldQueryAllowed(both, 'ServiceName')).toBe(true);
      expect(isFieldQueryAllowed(both, 'Body')).toBe(false);
      expect(isFieldQueryAllowed(both, 'LogAttributes.http.method')).toBe(true);
      expect(isFieldQueryAllowed(both, 'LogAttributes.http.secret')).toBe(
        false,
      );

      const pSuperWild = compileFieldPolicy(
        [{ allow: ['*', 'LogAttributes.*'] }],
        false,
        [],
      );
      const interWild = intersectFieldPolicies(pSuperWild, pWild);
      expect(isFieldQueryAllowed(interWild, 'LogAttributes.http.status')).toBe(
        true,
      );
      expect(isFieldQueryAllowed(interWild, 'LogAttributes.http.secret')).toBe(
        false,
      );
    });

    it('intersects security contexts for unrestricted and restricted combinations', async () => {
      expect(
        intersectSecurityContexts(
          UNRESTRICTED_SECURITY_CONTEXT,
          UNRESTRICTED_SECURITY_CONTEXT,
        ),
      ).toBe(UNRESTRICTED_SECURITY_CONTEXT);

      const stubMeta = new Metadata(
        makeMockClient(() => []),
        new MetadataCache(),
      );
      const tc = {
        connectionId: 'conn-1',
        databaseName: 'otel',
        scopeName: 'default',
        tableName: 'otel_logs',
      };
      const principal = makePrincipal({ email: 'alice@example.com' });
      const ctxA = await compileSecurityContext({
        unrestrictedRows: false,
        rowFilters: [
          { language: 'sqlpp', expression: 'd.ServiceName = {{user.email}}' },
        ],
        unrestrictedFields: false,
        fieldGrants: [{ allow: ['ServiceName', 'LogAttributes.*'] }],
        principal,
        metadata: stubMeta,
        tableConnection: tc,
      });
      const ctxB = await compileSecurityContext({
        unrestrictedRows: false,
        rowFilters: [
          { language: 'sqlpp', expression: "d.SeverityText = 'ERROR'" },
        ],
        unrestrictedFields: false,
        fieldGrants: [{ allow: ['ServiceName', 'LogAttributes.http.*'] }],
        principal,
        metadata: stubMeta,
        tableConnection: tc,
      });

      const combined = intersectSecurityContexts(ctxA, ctxB);
      expect(combined.unrestrictedRows).toBe(false);
      expect(combined.unrestrictedFields).toBe(false);
      expect(combined.rowPredicate?.statement).toContain('AND');
      expect(
        isFieldQueryAllowed(combined.fieldPolicy, 'LogAttributes.http.url'),
      ).toBe(true);
      expect(
        isFieldQueryAllowed(combined.fieldPolicy, 'LogAttributes.db.stmt'),
      ).toBe(false);

      const oneSideRow = intersectSecurityContexts(
        UNRESTRICTED_SECURITY_CONTEXT,
        ctxB,
      );
      expect(oneSideRow.unrestrictedRows).toBe(false);
      expect(oneSideRow.rowPredicate?.statement).toContain('ERROR');
    });

    it('sanitizes documents via applyFieldPolicyToDocument for full, partial, and denied maps', () => {
      const doc = {
        Timestamp: '2026-01-01T00:00:00Z',
        ServiceName: 'checkout',
        Body: 'secret-body',
        LogAttributes: {
          'http.method': 'POST',
          'http.token': 'tok-123',
        },
        SpanAttributes: {
          env: 'prod',
        },
        ResourceAttributes: {
          secret: 'hidden',
        },
      };
      expect(
        applyFieldPolicyToDocument(doc, UNRESTRICTED_FIELD_POLICY),
      ).toEqual(doc);

      const policy = compileFieldPolicy(
        [
          {
            allow: ['ServiceName', 'LogAttributes.http.*', 'SpanAttributes.*'],
            except: ['LogAttributes.http.token'],
          },
        ],
        false,
        ['Timestamp'],
      );
      const sanitized = applyFieldPolicyToDocument(
        doc,
        policy,
        new Set(['LogAttributes', 'SpanAttributes', 'ResourceAttributes']),
      );
      expect(sanitized).toEqual({
        Timestamp: '2026-01-01T00:00:00Z',
        ServiceName: 'checkout',
        LogAttributes: {
          'http.method': 'POST',
        },
        SpanAttributes: {
          env: 'prod',
        },
      });
    });

    it('handles SQL++ row filter partial string templates, IN arrays, and syntax errors', async () => {
      const stubMeta = new Metadata(
        makeMockClient(() => []),
        new MetadataCache(),
      );
      const tc = {
        connectionId: 'conn-1',
        databaseName: 'otel',
        scopeName: 'default',
        tableName: 'otel_logs',
      };
      const principal = makePrincipal({
        memberTeamIds: ['ops', 'platform'],
        attributes: { env: 'prod', tags: ['blue', 'green'] },
      });
      const opts = { principal, metadata: stubMeta, tableConnection: tc };

      const partialStr = await compileSingleRowFilter(
        {
          language: 'sqlpp',
          expression:
            "d.`Service``Name` = 'svc-{{user.attributes.env}}-v1' AND d.`Team` IN {{user.teams}}",
        },
        opts,
      );
      expect(partialStr.statement).toContain('||');
      expect(Object.values(partialStr.parameters)).toContain('prod');
      expect(Object.values(partialStr.parameters)).toContainEqual([
        'ops',
        'platform',
      ]);

      await expect(
        compileSingleRowFilter(
          { language: 'sqlpp', expression: 'd.`unclosed_ident = 1' },
          opts,
        ),
      ).rejects.toThrow(CouchbaseQueryError);

      await expect(
        compileSingleRowFilter(
          { language: 'sqlpp', expression: 'd.`{{user.email}}` = 1' },
          opts,
        ),
      ).rejects.toThrow(CouchbaseQueryError);

      await expect(
        compileSingleRowFilter(
          { language: 'sqlpp', expression: "d.ServiceName = 'unclosed" },
          opts,
        ),
      ).rejects.toThrow(CouchbaseQueryError);

      await expect(
        compileSingleRowFilter(
          {
            language: 'sqlpp',
            expression: 'd.ServiceName = {{user.password}}',
          },
          opts,
        ),
      ).rejects.toThrow(CouchbaseQueryError);
    });
  });
});
