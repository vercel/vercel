import type Client from '../client';
import { isAPIError } from '../errors-ts';
import output from '../../output-manager';
import getTeamByIdOrSlug from './get-team-by-id-or-slug';
import { isPlainScope } from './is-plain-scope';

/**
 * Resolves a `--scope` slug for a token that can't read the user or list its
 * teams, such as a project-only token, and applies the team. When the token
 * can't read the team either, applies the slug itself: the API reads
 * `teamId` as a team ID or slug and checks the token against that team.
 * Returns `false` when the scope can't be used.
 */
export async function resolveUnreadableScope(
  client: Client,
  scope: string
): Promise<boolean> {
  // Commands show the applied scope, so only a plain slug is applied.
  if (!isPlainScope(scope)) {
    return false;
  }
  try {
    const team = await getTeamByIdOrSlug(client, scope, {
      useCurrentTeam: false,
    });
    client.config.currentTeam = team.id;
    return true;
  } catch (err: unknown) {
    if (
      isAPIError(err) &&
      err.status === 403 &&
      !err.invalidToken &&
      !err.missingToken
    ) {
      output.debug(`Can't read team "${scope}"; sending it as the team`);
      client.config.currentTeam = scope;
      return true;
    }
    output.debug(`Team lookup for scope "${scope}" failed: ${err}`);
    return false;
  }
}
