import { beforeEach, describe, expect, it, vi } from 'vitest';
import redirects from '../../../../src/commands/redirects';
import { introspectToken } from '../../../../src/util/introspect-token';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import { useAppToken } from '../../../mocks/app-token';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useRedirects } from '../../../mocks/redirects';
import { useTeams } from '../../../mocks/team';

vi.mock('../../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));

describe('redirects with an app token that cannot read its team', () => {
  beforeEach(() => {
    useTeams('team_dummy', { failNoAccess: true });
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
    useProject({
      ...defaultProject,
      id: 'redirects-test',
      name: 'redirects-test',
    });
    client.cwd = setupUnitFixture('commands/redirects');
  });

  it('lists the linked project’s redirects', async () => {
    useRedirects(3);
    client.setArgv('redirects', 'list');

    const exitCode = await redirects(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    await expect(client.stderr).toOutput('3 Redirects found');
  });
});
