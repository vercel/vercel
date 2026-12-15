import { getPlatformEnv } from '@vercel/build-utils';
import type Client from './client';
import getUser from './get-user';
import { outputAgentError } from './agent-output';
import { AGENT_REASON } from './agent-output-constants';
import {
  introspectToken,
  type TokenIntrospectionResponse,
} from './introspect-token';

export interface App {
  id: string;
  name?: string;
}

export function resolveAppFromToken(
  token: TokenIntrospectionResponse
): App | null {
  if (!token.active || !token.client_id) {
    return null;
  }

  return {
    id: token.client_id,
    name: token.client_name,
  };
}

/**
 * The team an app token is bound to. Like the other app-token checks, a token
 * counts as one only when it can't fetch the user. Introspection reports the
 * slug for every active token; only the team's name needs `read:team`.
 */
export async function getAppTokenTeam(
  client: Client
): Promise<{ id: string; slug?: string } | undefined> {
  try {
    await getUser(client);
    return undefined;
  } catch {
    return getIntrospectedAppTeam(client);
  }
}

/**
 * The team introspection reports for an app token, for callers that already
 * know the token can't fetch the user.
 */
export async function getIntrospectedAppTeam(
  client: Client
): Promise<{ id: string; slug?: string } | undefined> {
  const token = await introspectToken(client).catch(() => null);
  return token && resolveAppFromToken(token) ? token.team : undefined;
}

/**
 * The ID of the app an app token belongs to, which the API reports as the
 * creator of the deployments the token creates.
 */
export async function getAppTokenAppId(
  client: Client
): Promise<string | undefined> {
  const token = await introspectToken(client).catch(() => null);
  return token && resolveAppFromToken(token) ? token.app_id : undefined;
}

export async function getAppTokenTeamId(
  client: Client
): Promise<string | undefined> {
  return (await getAppTokenTeam(client))?.id;
}

/**
 * Fails when `VERCEL_ORG_ID` names a team other than the app token's own, as
 * `--scope` does, instead of quietly using the token's team.
 */
export function assertOrgIdMatchesAppTeam(
  client: Client,
  appTeamId: string
): void {
  const envOrgId = getPlatformEnv('ORG_ID');
  if (!envOrgId || envOrgId === appTeamId) {
    return;
  }

  const message = `This token only works with team ${appTeamId}, but VERCEL_ORG_ID is set to ${envOrgId}.`;
  outputAgentError(client, {
    status: 'error',
    reason: AGENT_REASON.SCOPE_NOT_ACCESSIBLE,
    message,
  });
  throw new Error(message);
}

/**
 * Resolves a `--scope` value against an app token's introspected team, since
 * app tokens cannot list users or teams. Applies the team as the current
 * scope on a match.
 */
export async function resolveAppTokenScope(
  client: Client,
  scope: string
): Promise<boolean> {
  const token = await introspectToken(client).catch(() => null);
  const app = token ? resolveAppFromToken(token) : null;
  const team = token?.team;

  if (!app || !team) {
    return false;
  }

  if (team.id !== scope && team.slug !== scope) {
    return false;
  }

  client.config.currentTeam = team.id;
  return true;
}

/**
 * The slug to show for `org`. A local link or a token that can't read its
 * team leaves the slug empty or set to the ID, so this falls back to the slug
 * introspection reports for the token's own team, then to the ID.
 */
export async function getOrgSlug(
  client: Client,
  org: { id: string; slug?: string }
): Promise<string> {
  if (org.slug && org.slug !== org.id) {
    return org.slug;
  }
  const slug = org.id
    ? await getIntrospectedTeamSlug(client, org.id)
    : undefined;
  return slug || org.id || org.slug || '';
}

/** The slug introspection reports for `teamId`, if it is the token's team. */
async function getIntrospectedTeamSlug(
  client: Client,
  teamId: string
): Promise<string | undefined> {
  let token: TokenIntrospectionResponse | undefined;
  try {
    token = await introspectToken(client);
  } catch {
    return undefined;
  }
  const team = token?.active ? token.team : undefined;
  return team && team.id === teamId ? team.slug : undefined;
}

/**
 * Whether the token is an active app token. A valid app token can still be
 * refused `/v2/user`, so a 403 there is not proof the credentials are bad.
 */
export async function isActiveAppToken(client: Client): Promise<boolean> {
  const token = await introspectToken(client).catch(() => null);
  return !!(token && resolveAppFromToken(token));
}
