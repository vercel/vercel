import type Client from '../client';
import output from '../../output-manager';
import getUser from '../get-user';
import { getTeamMemberByIdentifier } from '../teams/get-team-member';

export class UnknownMemberError extends Error {
  constructor(identifier: string) {
    super(`No team member matches "${identifier}".`);
    this.name = 'UnknownMemberError';
  }
}

// `me` is the signed-in user; anything else is looked up on the team roster.
// An email must match a member; any other identifier falls through as a raw
// user id, since the user may have left the team.
export async function resolveUserId(
  client: Client,
  identifier: string
): Promise<string> {
  if (identifier === 'me') {
    const user = await getUser(client);
    return user.id;
  }
  const member = await getTeamMemberByIdentifier(
    client,
    client.config.currentTeam as string,
    identifier
  );
  if (member) {
    return member.uid;
  }
  if (identifier.includes('@')) {
    throw new UnknownMemberError(identifier);
  }
  output.debug(
    `No team member matches "${identifier}"; using it as a user id.`
  );
  return identifier;
}
