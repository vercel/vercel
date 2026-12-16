import { beforeEach, describe, expect, it, vi } from 'vitest';
import integrationCommand from '../../../../src/commands/integration';
import { getRepoLink } from '../../../../src/util/link/repo';
import { client } from '../../../mocks/client';
import { useConfiguration, useResources } from '../../../mocks/integration';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

// A run that stops for approval must find a repository link without Git,
// which on Windows can be a `git.exe` the checkout supplies.
vi.mock('../../../../src/util/link/repo', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../../../src/util/link/repo')>();
  return { ...actual, getRepoLink: vi.fn(actual.getRepoLink) };
});

describe('integration remove, resource delete and resource disconnect', () => {
  beforeEach(() => {
    client.reset();
    useUser();
    const teams = useTeams('team_dummy');
    client.config.currentTeam = Array.isArray(teams)
      ? teams[0].id
      : teams.teams[0].id;
    useResources();
    useConfiguration();
  });

  it.each([
    [['remove', 'acme-no-projects', '--json']],
    [['resource', 'delete', 'store-acme-no-projects', '--json']],
    [['resource', 'disconnect', 'store-acme-connected-project', '--json']],
  ])('finds a repository link without Git for %j', async args => {
    const gitAllowed: boolean[] = [];
    const actual = await vi.importActual<
      typeof import('../../../../src/util/link/repo')
    >('../../../../src/util/link/repo');
    vi.mocked(getRepoLink).mockImplementation((c, cwd, opts) => {
      gitAllowed.push(opts?.git ?? !c.filesystemOnlyRepoDiscovery);
      return actual.getRepoLink(c, cwd, opts);
    });
    client.isAgent = true;
    client.nonInteractive = true;
    client.setArgv('integration', ...args);

    await integrationCommand(client);

    expect(gitAllowed).not.toContain(true);
    expect(client.filesystemOnlyRepoDiscovery).toBe(true);
  });
});
