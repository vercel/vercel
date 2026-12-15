import type Client from '../client';
import type { Org } from '@vercel-internals/types';
import { isAPIError, UserUnavailable } from '../errors-ts';
import getUser from '../get-user';
import getTeamByIdOrSlug from '../teams/get-team-by-id-or-slug';

/**
 * Resolves a `team_*` ID to a team `Org`, or a user ID to a user `Org`.
 * Returns `null` if the org could not be resolved.
 */
export default async function getOrgById(
  client: Client,
  orgId: string
): Promise<Org | null> {
  if (orgId.startsWith('team_')) {
    try {
      // The path names the team, so the lookup must not depend on (or choose)
      // the current team: a link read from another directory names its own.
      const team = await getTeamByIdOrSlug(client, orgId, {
        useCurrentTeam: false,
      });
      if (!team) return null;
      return { type: 'team', id: team.id, slug: team.slug };
    } catch (err) {
      // If the linked team no longer exists (or test mocks intentionally omit
      // this endpoint), treat it as "not linked" instead of hard-failing.
      if (
        isAPIError(err) &&
        (err.status === 404 ||
          err.code === 'not_found' ||
          err.code === 'mock_unimplemented')
      ) {
        return null;
      }
      throw err;
    }
  }

  let user;
  try {
    user = await getUser(client);
  } catch (err) {
    // A token that can't read the user, such as a project-only token, can't
    // confirm the account. Trust the ID, as for a team it can't read; the
    // API checks access to the account's resources.
    if (err instanceof UserUnavailable) {
      return { type: 'user', id: orgId, slug: orgId };
    }
    throw err;
  }
  if (user.id !== orgId) return null;
  return { type: 'user', id: orgId, slug: user.username };
}
