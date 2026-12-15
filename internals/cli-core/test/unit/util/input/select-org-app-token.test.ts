import { beforeEach, describe, expect, it, vi } from 'vitest';
import selectOrg from '../../../../src/util/input/select-org';
import { introspectToken } from '../../../../src/util/introspect-token';
import { useAppToken } from '../../../mocks/app-token';
import { client } from '../../../mocks/client';
import { useTeams } from '../../../mocks/team';

vi.mock('../../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));

describe('selectOrg with an app token that cannot read its team', () => {
  beforeEach(() => {
    useTeams('team_dummy', { failNoAccess: true });
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
  });

  it('selects the token’s team without listing teams', async () => {
    await expect(selectOrg(client, 'Select the scope')).resolves.toEqual({
      type: 'team',
      id: 'team_dummy',
      slug: 'team_dummy',
    });
  });

  it('selects the token’s team when the scope names it', async () => {
    client.setArgv('deploy', '--scope', 'team_dummy');

    await expect(selectOrg(client, 'Select the scope', true)).resolves.toEqual({
      type: 'team',
      id: 'team_dummy',
      slug: 'team_dummy',
    });
  });

  it('does not select the token’s team for a scope naming another team', async () => {
    client.setArgv('deploy', '--scope', 'other-team');

    await expect(selectOrg(client, 'Select the scope', true)).rejects.toThrow();
  });
});
