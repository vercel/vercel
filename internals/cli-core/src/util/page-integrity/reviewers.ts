import type Client from '../client';
import output from '../../output-manager';
import { getTeamMembersByIds, type TeamMember } from '../teams/get-team-member';

const systemActors: Record<string, string> = {
  'system:first-party-auto-approve': '[Vercel]',
  'system:script-approval-rule': '[Approval rule]',
};

/**
 * Looks up the people in a resource's review history and returns a function
 * that labels each user ID. A lookup failure never fails the command. The
 * label falls back to the ID in parentheses, so the reader still has something
 * to go on.
 */
export async function getReviewerLabels(
  client: Client,
  org: { id: string; type: 'user' | 'team' },
  userIds: string[]
): Promise<(userId: string) => string> {
  const people = [...new Set(userIds)].filter(id => !id.startsWith('system:'));
  let members: Map<string, TeamMember> | null = null;
  // Page Integrity is only available to teams, so there's no one to look up
  // for a personal account.
  if (people.length > 0 && org.type === 'team') {
    members = await getTeamMembersByIds(client, org.id, people).catch(error => {
      output.debug(`Couldn't look up reviewers: ${error}`);
      return null;
    });
  }

  return userId => {
    if (userId.startsWith('system:')) {
      return systemActors[userId] ?? '[Vercel]';
    }
    const member = members?.get(userId);
    const name = member?.username || member?.email;
    if (name) return name;
    // The lookup worked and the user isn't on the team, so they left.
    if (members && !member) return `a former team member (${userId})`;
    return `an unknown user (${userId})`;
  };
}
