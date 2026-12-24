import { beforeEach, describe, expect, it, vi } from 'vitest';
import alias from '../../../../src/commands/alias';
import { introspectToken } from '../../../../src/util/introspect-token';
import { useAppToken } from '../../../mocks/app-token';
import { client } from '../../../mocks/client';
import { useTeams } from '../../../mocks/team';

vi.mock('../../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));

describe('alias with an app token that cannot read its team', () => {
  beforeEach(() => {
    useTeams('team_dummy', { failNoAccess: true });
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
  });

  it('lists aliases in the token’s team', async () => {
    let teamId: unknown;
    client.scenario.get('/v3/now/aliases', (req, res) => {
      teamId = req.query.teamId;
      res.json({
        aliases: [],
        pagination: { count: 0, total: 0, page: 1, pages: 1 },
      });
    });
    client.setArgv('alias', 'ls');

    const exitCode = await alias(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(teamId).toEqual('team_dummy');
    expect(client.stderr.getFullOutput()).toContain('team_dummy');
  });

  it('sets an alias on a deployment without a user', async () => {
    let aliasTarget: string | undefined;
    client.scenario.post(
      '/:version/deployments/:id/aliases',
      (request, response) => {
        aliasTarget = request.body.alias;
        response.json({});
      }
    );
    client.setArgv('alias', 'set', 'dpl_123', 'custom');

    const exitCode = await alias(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(aliasTarget).toEqual('custom');
  });
});
