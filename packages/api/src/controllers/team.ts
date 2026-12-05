import {
  TagResourceType,
  TagResourceTypeSchema,
  TeamQuerySettingsUpdate,
  TeamSummary,
} from '@couchbase-traces/common-utils/dist/types';
import pick from 'lodash/pick';
import { v4 as uuidv4 } from 'uuid';

import * as config from '@/config';
import { getMetadataStore } from '@/metadata';
import type { CouchbaseTagKind } from '@/metadata/repos/tags';
import type { ITeam, TeamInput } from '@/metadata/schemas/team';
import type { IUser } from '@/metadata/schemas/user';

export type { ITeam } from '@/metadata/schemas/team';

type IdLike = string | { toString(): string };

const teams = () => getMetadataStore().teams;
const memberships = () => getMetadataStore().memberships;

export function getTeamInviteUrl(token: string) {
  return `${config.FRONTEND_URL}/join-team?token=${token}`;
}

const LOCAL_APP_TEAM_ID = '_local_team_';
const LOCAL_APP_TEAM_HEX = Buffer.from(LOCAL_APP_TEAM_ID).toString('hex');
export const LOCAL_APP_TEAM: ITeam = {
  _id: LOCAL_APP_TEAM_HEX,
  id: LOCAL_APP_TEAM_ID,
  name: 'Local App Team',
  allowedAuthMethods: [],
  hookId: uuidv4(),
  apiKey: uuidv4(),
  collectorAuthenticationEnforced: false,
  isMetricsSeriesTableEnabled: false,
  isAdminTeam: true,
  roleIds: ['superuser'],
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

export function toTeamSummary(team: ITeam, memberCount?: number): TeamSummary {
  return {
    id: team._id,
    name: team.name,
    isAdminTeam: team.isAdminTeam,
    roleIds: team.roleIds,
    ...(memberCount !== undefined ? { memberCount } : {}),
    ...(team.deletingAt ? { deletingAt: team.deletingAt.toISOString() } : {}),
  };
}

export async function isTeamExisting() {
  if (config.IS_LOCAL_APP_MODE) {
    return true;
  }
  return teams().exists();
}

/** Creates the installation's initial Admin team on first-time setup. */
export async function createInitialAdminTeam({
  name = 'Admin',
  collectorAuthenticationEnforced = true,
}: {
  name?: string;
  collectorAuthenticationEnforced?: boolean;
} = {}) {
  return teams().createInitialAdmin({ name, collectorAuthenticationEnforced });
}

/** Creates an additional workspace team (or a test team). */
export async function createTeam({
  name,
  collectorAuthenticationEnforced = true,
  isAdminTeam = false,
  roleIds,
}: TeamInput) {
  return teams().create({
    name,
    collectorAuthenticationEnforced,
    isAdminTeam,
    roleIds: roleIds ?? (isAdminTeam ? ['superuser'] : ['admin']),
  });
}

export function removeTeam(
  teamId: IdLike,
  opts: { allowAdminRollback?: boolean } = {},
) {
  return teams().remove(teamId.toString(), opts);
}

export async function getAllTeams(): Promise<ITeam[]> {
  if (config.IS_LOCAL_APP_MODE) {
    return [LOCAL_APP_TEAM];
  }
  return teams().listAll();
}

export async function getTeamsForUser(userId: IdLike): Promise<ITeam[]> {
  if (config.IS_LOCAL_APP_MODE) {
    return [LOCAL_APP_TEAM];
  }
  return teams().listForUser(userId.toString());
}

export async function isUserAdmin(
  user: Pick<IUser, '_id' | 'isSuperuser' | 'isVirtual'> | null | undefined,
): Promise<boolean> {
  if (config.IS_LOCAL_APP_MODE) return true;
  if (!user || user.isVirtual) return false;
  if (user.isSuperuser) return true;
  const adminTeam = await teams().getAdminTeam();
  if (!adminTeam) return false;
  return memberships().isMember(adminTeam._id, user._id);
}

export async function getTeam<const F extends readonly (keyof ITeam)[]>(
  id: IdLike,
  fields: F,
): Promise<Pick<ITeam, F[number] | '_id' | 'id'> | null>;
export async function getTeam(id: IdLike): Promise<ITeam | null>;
export async function getTeam(id: IdLike, fields?: readonly (keyof ITeam)[]) {
  const team = config.IS_LOCAL_APP_MODE
    ? LOCAL_APP_TEAM
    : await teams().getById(id.toString());
  if (team == null || fields == null) return team;
  return pick(team, ['_id', 'id', ...fields]);
}

export async function getTeamByApiKey(apiKey: string) {
  if (config.IS_LOCAL_APP_MODE) {
    return LOCAL_APP_TEAM;
  }
  return teams().getByApiKey(apiKey);
}

export function rotateTeamApiKey(teamId: IdLike) {
  return teams().rotateApiKey(teamId.toString());
}

export function setTeamName(teamId: IdLike, name: string) {
  return teams().setName(teamId.toString(), name);
}

export function updateTeamQuerySettings(
  teamId: IdLike,
  settings: TeamQuerySettingsUpdate,
) {
  return teams().updateQuerySettings(teamId.toString(), settings);
}

export async function getTags(teamId: IdLike, resourceType?: TagResourceType) {
  if (
    resourceType != null &&
    !TagResourceTypeSchema.safeParse(resourceType).success
  ) {
    throw new Error(`${resourceType} is not a valid TagResourceType`);
  }

  const kinds: CouchbaseTagKind[] =
    resourceType == null
      ? ['dashboard', 'savedSearch', 'alert']
      : [resourceType];
  return getMetadataStore().tags.distinct(teamId.toString(), kinds);
}
