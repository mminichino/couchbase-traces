import { renderChartConfig } from '@couchbase-traces/common-utils/dist/core/renderChartConfig';
import { describeColumns } from '@couchbase-traces/common-utils/dist/couchbase/describeColumns';
import { assertSafeRawStatement } from '@couchbase-traces/common-utils/dist/couchbase/explainKeyspaces';
import {
  buildFeaturesMap,
  type EffectivePrivileges,
  intersectSecurityContexts,
  type PrincipalContext,
  RolePreviewBodySchema,
  type RolePreviewResponse,
  type SourceGrant,
  SUPERUSER_EFFECTIVE_PRIVILEGES,
} from '@couchbase-traces/common-utils/dist/rbac';
import {
  type BuilderChartConfigWithDateRange,
  DisplayType,
  SourceKind,
} from '@couchbase-traces/common-utils/dist/types';
import type { NextFunction, Request, Response } from 'express';

import {
  getConnectionById,
  toCouchbaseConnectionConfig,
} from '@/controllers/connection';
import { getSources } from '@/controllers/sources';
import { getNonNullUserWithTeam } from '@/middleware/auth';
import { DataClient } from '@/query';
import {
  compileSourceSecurityContext,
  createAuthorizedMetadataPair,
  hasSourcePrivilege,
  resolveRequestEffectivePrivileges,
  runCachedExplain,
  verifyPlanKeyspaces,
  withInternalMetadataBypass,
} from '@/rbac';

const PREVIEW_LOOKBACK_MS = 24 * 60 * 60 * 1000;

function resolvePreviewTableName(source: {
  from?: { tableName?: string };
  metricTables?: Record<string, unknown>;
}): string {
  if (source.from?.tableName?.trim()) {
    return source.from.tableName.trim();
  }
  for (const val of Object.values(source.metricTables ?? {})) {
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return '';
}

export async function handleRolePreview(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  try {
    const parsed = RolePreviewBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        message: parsed.error.issues.map(i => i.message).join('; '),
      });
    }
    const body = parsed.data;
    const teamId = getNonNullUserWithTeam(req).teamId.toString();

    const [resolvedCallerEff, teamSources] = await Promise.all([
      resolveRequestEffectivePrivileges(req),
      getSources(teamId),
    ]);
    const callerEff = resolvedCallerEff ?? SUPERUSER_EFFECTIVE_PRIVILEGES;

    const source = teamSources.find(
      s => String(s._id) === String(body.sourceId),
    );
    if (!source || !hasSourcePrivilege(callerEff, source, 'read')) {
      return res.status(404).json({ message: 'Source not found' });
    }
    if (source.kind === SourceKind.Promql) {
      const out: RolePreviewResponse = {
        valid: false,
        error: 'PromQL sources are deprecated and cannot be previewed.',
      };
      return res.json({ data: out });
    }

    const connectionDoc = await getConnectionById(
      teamId,
      String(source.connection),
      true,
    );
    if (!connectionDoc) {
      return res.status(404).json({ message: 'Source connection not found' });
    }
    const conn = toCouchbaseConnectionConfig(connectionDoc);
    const tableName = resolvePreviewTableName(source);
    if (!tableName || !source.from?.databaseName) {
      const out: RolePreviewResponse = {
        valid: false,
        error: 'Source has no configured collection to preview.',
      };
      return res.json({ data: out });
    }

    const sourceGrants: SourceGrant[] =
      body.sourceGrants && body.sourceGrants.length > 0
        ? body.sourceGrants
        : [
            {
              sourcePatterns: ['*'],
              privileges: ['read'],
              rowFilter: body.rowFilter ?? null,
              fieldGrant: body.fieldGrant ?? null,
            },
          ];

    const principal: PrincipalContext = {
      userId: callerEff.principal?.userId ?? 'preview',
      email: body.previewPrincipal?.email ?? callerEff.principal?.email ?? '',
      name: body.previewPrincipal?.name ?? callerEff.principal?.name ?? '',
      isSuperuser: false,
      activeTeamId: teamId,
      memberTeamIds: body.previewPrincipal?.teams ??
        callerEff.principal?.memberTeamIds ?? [teamId],
      attributes:
        body.previewPrincipal?.attributes ??
        callerEff.principal?.attributes ??
        {},
    };

    const previewEff: EffectivePrivileges = {
      superuser: false,
      features: buildFeaturesMap('read'),
      subFeatures: {
        searchExportData: false,
        dashboardsExportData: false,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: false, manageSecurity: false },
      sourceGrants,
      systemKeyspaces: false,
      roleIds: ['preview'],
      principal,
    };

    if (!hasSourcePrivilege(previewEff, source, 'read')) {
      const out: RolePreviewResponse = {
        valid: false,
        error: 'No source grant matches this source with read privilege.',
      };
      return res.json({ data: out });
    }

    const dataClient = new DataClient({});
    const rawAdapter = {
      query: (inputs: Parameters<DataClient['query']>[0]) =>
        withInternalMetadataBypass(() => dataClient.query(inputs)),
      close: () => dataClient.close(),
      requestTimeoutMs: dataClient.requestTimeoutMs,
    };
    const { unrestrictedMetadata, scopedMetadata } =
      createAuthorizedMetadataPair({
        rawClient: rawAdapter,
        eff: callerEff.superuser ? previewEff : callerEff,
        teamSources,
      });

    try {
      const draftSec = await compileSourceSecurityContext({
        eff: previewEff,
        source,
        unrestrictedMetadata,
        tableNameOverride: tableName,
      });
      const sec = callerEff.superuser
        ? draftSec
        : intersectSecurityContexts(
            await compileSourceSecurityContext({
              eff: callerEff,
              source,
              unrestrictedMetadata,
              tableNameOverride: tableName,
            }),
            draftSec,
          );

      const now = new Date();
      const sampleConfig: BuilderChartConfigWithDateRange = {
        displayType: DisplayType.Search,
        select: '*',
        from: {
          ...source.from,
          tableName,
        },
        where: '',
        whereLanguage: 'sql',
        connection: String(source.connection),
        timestampValueExpression: source.timestampValueExpression,
        implicitColumnExpression:
          'implicitColumnExpression' in source
            ? source.implicitColumnExpression
            : undefined,
        limit: { limit: body.limit },
        dateRange: [new Date(now.getTime() - PREVIEW_LOOKBACK_MS), now],
      };

      const rendered = await withInternalMetadataBypass(() =>
        renderChartConfig(
          sampleConfig,
          unrestrictedMetadata,
          source.querySettings,
          { securityContext: sec },
        ),
      );

      const { explainTarget, leading } = assertSafeRawStatement(rendered.sql);
      const plan = await runCachedExplain({
        conn,
        statement: rendered.sql,
        explainTarget,
        leading,
        parameters: rendered.params,
      });
      await verifyPlanKeyspaces({
        plan,
        eff: previewEff,
        connectionId: String(source.connection),
        teamSources,
        requireUnrestricted: false,
        statement: rendered.sql,
        authCtx: { teamId },
      });
      if (!callerEff.superuser) {
        await verifyPlanKeyspaces({
          plan,
          eff: callerEff,
          connectionId: String(source.connection),
          teamSources,
          requireUnrestricted: false,
          statement: rendered.sql,
          authCtx: { teamId },
        });
      }

      const cols = await withInternalMetadataBypass(() =>
        describeColumns(scopedMetadata, {
          connectionId: String(source.connection),
          databaseName: source.from.databaseName,
          scopeName: source.from.scopeName ?? undefined,
          tableName,
          fieldPolicy: sec.fieldPolicy,
        }),
      );

      let sampleRows: Record<string, unknown>[] | undefined;
      if (!body.dryRun) {
        const execRes = await withInternalMetadataBypass(() =>
          dataClient.query({
            query: rendered.sql,
            query_params: rendered.params,
            format: 'JSON',
            connectionId: String(source.connection),
          }),
        );
        const json = await execRes.json<Record<string, unknown>>();
        sampleRows = json.data ?? [];
      }

      const out: RolePreviewResponse = {
        valid: true,
        unrestrictedRows: sec.unrestrictedRows,
        unrestrictedFields: sec.unrestrictedFields,
        renderedSql: rendered.sql,
        visibleColumns: cols.columns.map(c => c.name),
        alwaysAllowedFields: [...sec.fieldPolicy.alwaysAllowed].sort(),
        ...(sampleRows !== undefined ? { sampleRows } : {}),
      };
      return res.json({ data: out });
    } catch (previewErr) {
      const out: RolePreviewResponse = {
        valid: false,
        error:
          previewErr instanceof Error ? previewErr.message : 'Preview failed',
      };
      return res.json({ data: out });
    }
  } catch (err) {
    next(err);
  }
}
