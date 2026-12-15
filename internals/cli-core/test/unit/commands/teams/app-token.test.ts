import { describe, expect, it, vi } from 'vitest';
import teams from '../../../../src/commands/teams';
import { introspectToken } from '../../../../src/util/introspect-token';
import { useAppToken } from '../../../mocks/app-token';
import { client } from '../../../mocks/client';

vi.mock('../../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));

describe('teams ls with an app token', () => {
  it('lists the token’s team without a personal account', async () => {
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
    client.scenario.get('/v2/teams', (_req, res) => {
      res.json({
        teams: [{ id: 'team_dummy', slug: 'dummy', name: 'Dummy' }],
        pagination: { count: 1, next: null, prev: null },
      });
    });
    client.setArgv('teams', 'ls', '--format', 'json');

    const exitCode = await teams(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(JSON.parse(client.stdout.getFullOutput()).teams).toEqual([
      {
        id: 'team_dummy',
        slug: 'dummy',
        name: 'Dummy',
        plan: null,
        current: false,
      },
    ]);
  });
});
