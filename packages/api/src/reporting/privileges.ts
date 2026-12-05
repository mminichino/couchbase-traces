import {
  can as canFeature,
  canManageTeam,
  type EffectivePrivileges,
  SUPERUSER_EFFECTIVE_PRIVILEGES,
} from '@couchbase-traces/common-utils/dist/rbac';
import type {
  ReportSourceObject,
  ReportType,
} from '@couchbase-traces/common-utils/dist/reporting/types';

import * as config from '@/config';
import { getMetadataStore, metadataReadiness } from '@/metadata';
import type { ReportJobDocument } from '@/metadata/schemas/reportJob';
import { resolvePrincipalPrivilegesInTeam } from '@/rbac/resolve';

export class ReportAccessError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 403) {
    super(message);
    this.name = 'ReportAccessError';
    this.statusCode = statusCode;
  }
}

export function resolveExportArtifactMeta(
  type: ReportType,
  baseStem: string,
): { fileName: string; contentType: string } {
  const safeStem =
    baseStem
      .trim()
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80) || 'export';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  switch (type) {
    case 'csv':
      return {
        fileName: `${safeStem}_${stamp}.csv`,
        contentType: 'text/csv; charset=utf-8',
      };
    case 'ndjson':
      return {
        fileName: `${safeStem}_${stamp}.ndjson`,
        contentType: 'application/x-ndjson; charset=utf-8',
      };
    case 'zip':
      return {
        fileName: `${safeStem}_${stamp}.zip`,
        contentType: 'application/zip',
      };
    case 'pdf':
      return {
        fileName: `${safeStem}_${stamp}.pdf`,
        contentType: 'application/pdf',
      };
    case 'png':
      return {
        fileName: `${safeStem}_${stamp}.png`,
        contentType: 'image/png',
      };
  }
}

export function assertExportPrivileges(
  eff: EffectivePrivileges,
  type: ReportType,
  sourceObject: ReportSourceObject,
): void {
  if (type === 'pdf' || type === 'png') {
    if (sourceObject.kind !== 'dashboard') {
      throw new ReportAccessError(
        'PDF and PNG exports are only supported for dashboards.',
        400,
      );
    }
    if (
      !canFeature(eff, 'dashboards', 'read') ||
      !eff.subFeatures.dashboardsExportPdf
    ) {
      throw new ReportAccessError(
        'Missing required privilege: dashboards.exportPdf',
        403,
      );
    }
    return;
  }

  if (sourceObject.kind === 'search') {
    if (type !== 'csv' && type !== 'ndjson') {
      throw new ReportAccessError(
        'Search exports support csv and ndjson formats only.',
        400,
      );
    }
    if (
      !canFeature(eff, 'search', 'read') ||
      !eff.subFeatures.searchExportData
    ) {
      throw new ReportAccessError(
        'Missing required privilege: search.exportData',
        403,
      );
    }
    return;
  }

  // dashboard_tile or dashboard data export
  if (sourceObject.kind === 'dashboard_tile' && type === 'zip') {
    throw new ReportAccessError(
      'Single-tile exports support csv and ndjson formats only.',
      400,
    );
  }
  if (
    !canFeature(eff, 'dashboards', 'read') ||
    !eff.subFeatures.dashboardsExportData
  ) {
    throw new ReportAccessError(
      'Missing required privilege: dashboards.exportData',
      403,
    );
  }
}

/**
 * Resolves the job owner's privileges at execution time. If the owner was
 * removed from the team, disabled, or had export privileges revoked since
 * queuing, throws ReportAccessError(403).
 */
export async function resolveOwnerExecutionPrivileges(
  ownerId: string,
  teamId: string,
): Promise<EffectivePrivileges> {
  if (config.IS_LOCAL_APP_MODE || ownerId === '_local_user_') {
    return SUPERUSER_EFFECTIVE_PRIVILEGES;
  }
  if (metadataReadiness().state === 'disabled') {
    return SUPERUSER_EFFECTIVE_PRIVILEGES;
  }
  const store = getMetadataStore();
  const eff = await resolvePrincipalPrivilegesInTeam(ownerId, teamId, store);
  if (!eff) {
    throw new ReportAccessError(
      'Report owner no longer has access to this team.',
      403,
    );
  }
  return eff;
}

export function canAccessReportJob(
  actorId: string,
  eff: EffectivePrivileges,
  job: Pick<ReportJobDocument, 'ownerId'>,
): boolean {
  if (eff.superuser || canManageTeam(eff)) {
    return true;
  }
  return job.ownerId === actorId;
}
