import type { TeamQuerySettings } from '@couchbase-traces/common-utils/dist/types';

import { getTeam } from '@/controllers/team';

export async function getTeamQuerySettings(
  teamId: Parameters<typeof getTeam>[0],
): Promise<TeamQuerySettings | null> {
  const team = await getTeam(teamId, [
    'queryTimeout',
    'metadataMaxRowsToRead',
    'searchRowLimit',
    'fieldMetadataDisabled',
    'parallelizeWhenPossible',
    'filterKeysFetchLimit',
    'queryScanConsistency',
    'queryMaxParallelism',
  ]);
  if (team == null) return null;
  return {
    queryTimeout: team.queryTimeout ?? undefined,
    metadataMaxRowsToRead: team.metadataMaxRowsToRead ?? undefined,
    searchRowLimit: team.searchRowLimit ?? undefined,
    fieldMetadataDisabled: team.fieldMetadataDisabled ?? undefined,
    parallelizeWhenPossible: team.parallelizeWhenPossible ?? undefined,
    filterKeysFetchLimit: team.filterKeysFetchLimit ?? undefined,
    queryScanConsistency: team.queryScanConsistency ?? undefined,
    queryMaxParallelism: team.queryMaxParallelism ?? undefined,
  };
}
