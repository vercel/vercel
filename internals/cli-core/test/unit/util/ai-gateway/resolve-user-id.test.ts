import { beforeEach, describe, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import {
  resolveUserId,
  UnknownMemberError,
} from '../../../../src/util/ai-gateway/resolve-user-id';

const alice = { uid: 'usr_alice', email: 'alice@example.com', username: 'al' };

describe('resolveUserId', () => {
  beforeEach(() => {
    useUser({ id: 'usr_me' });
    client.config.currentTeam = useTeam('team_acme').id;
    client.scenario.get('/v2/teams/team_acme/members', (req, res) => {
      const search = String(req.query.search).toLowerCase();
      const found = [alice.email, alice.username].includes(search);
      res.json({ members: found ? [alice] : [] });
    });
  });

  it.each([
    ['me', 'usr_me'],
    ['Alice@Example.com', 'usr_alice'],
    ['AL', 'usr_alice'],
    ['usr_gone', 'usr_gone'],
  ])('resolves %s to the user ID %s', async (identifier, id) => {
    await expect(resolveUserId(client, identifier)).resolves.toBe(id);
  });

  it('rejects an email that matches no team member', async () => {
    const unknown = new UnknownMemberError('nobody@example.com');
    expect(unknown.message).toBe(
      'No team member matches "nobody@example.com".'
    );
    await expect(resolveUserId(client, 'nobody@example.com')).rejects.toThrow(
      unknown
    );
  });
});
