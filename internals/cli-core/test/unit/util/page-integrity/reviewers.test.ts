import { beforeEach, describe, expect, it } from 'vitest';
import { getReviewerLabels } from '../../../../src/util/page-integrity/reviewers';
import { client } from '../../../mocks/client';

const team = { id: 'team_dummy', type: 'team' } as const;

let memberRequests: string[][];
let membersStatus: number;

describe('getReviewerLabels', () => {
  beforeEach(() => {
    client.reset();
    memberRequests = [];
    membersStatus = 200;
    client.scenario.get('/v2/teams/:teamId/members', (req, res) => {
      const ids = [req.query.filterByUserIds ?? []].flat() as string[];
      memberRequests.push(ids);
      res.status(membersStatus).json({
        members: [
          { uid: 'user_jane', username: 'jane', email: 'jane@example.com' },
          { uid: 'user_email_only', email: 'sam@example.com' },
        ].filter(member => ids.includes(member.uid)),
      });
    });
  });

  it('labels team members by username, then email', async () => {
    const label = await getReviewerLabels(client, team, [
      'user_jane',
      'user_email_only',
      'user_jane',
    ]);
    expect(label('user_jane')).toBe('jane');
    expect(label('user_email_only')).toBe('sam@example.com');
    expect(memberRequests).toEqual([['user_jane', 'user_email_only']]);
  });

  it('labels a user who left the team with their ID', async () => {
    const label = await getReviewerLabels(client, team, ['user_gone']);
    expect(label('user_gone')).toBe('a former team member (user_gone)');
  });

  it('labels everyone as unknown when the lookup fails', async () => {
    membersStatus = 403;
    const label = await getReviewerLabels(client, team, ['user_jane']);
    expect(label('user_jane')).toBe('an unknown user (user_jane)');
  });

  it('labels system actors without looking them up', async () => {
    const label = await getReviewerLabels(client, team, [
      'system:first-party-auto-approve',
      'system:script-approval-rule',
      'system:something-new',
    ]);
    expect(label('system:first-party-auto-approve')).toBe('[Vercel]');
    expect(label('system:script-approval-rule')).toBe('[Approval rule]');
    expect(label('system:something-new')).toBe('[Vercel]');
    expect(memberRequests).toEqual([]);
  });

  it('does not look anyone up for a personal account', async () => {
    const label = await getReviewerLabels(
      client,
      { id: 'user_owner', type: 'user' },
      ['user_owner']
    );
    expect(label('user_owner')).toBe('an unknown user (user_owner)');
    expect(memberRequests).toEqual([]);
  });
});
