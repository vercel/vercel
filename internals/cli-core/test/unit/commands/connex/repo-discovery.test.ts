import { describe, beforeEach, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import connect from '../../../../src/commands/connex';
import { getRepoLink } from '../../../../src/util/link/repo';

// A run that stops for approval must find a repository link without Git,
// which on Windows can be a `git.exe` the checkout supplies.
vi.mock('../../../../src/util/link/repo', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../../../src/util/link/repo')>();
  return { ...actual, getRepoLink: vi.fn(actual.getRepoLink) };
});

describe('connect delete, detach and revoke-tokens', () => {
  beforeEach(() => {
    client.reset();
    useUser();
    const team = useTeam();
    client.config.currentTeam = team.id;
    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: 'scl_abc123', uid: 'slack/my-bot', name: 'My Bot' });
    });
    client.scenario.get(
      '/v1/connect/connectors/:clientId/projects',
      (_req, res) => {
        res.json({ projects: [] });
      }
    );
  });

  it.each([
    [['delete', 'scl_abc123', '--json']],
    [['detach', 'scl_abc123', '--json']],
    [['revoke-tokens', 'scl_abc123', '--all-tokens', '--json']],
  ])('finds a repository link without Git for an agent running %j', async args => {
    const gitAllowed: boolean[] = [];
    const actual = await vi.importActual<
      typeof import('../../../../src/util/link/repo')
    >('../../../../src/util/link/repo');
    vi.mocked(getRepoLink).mockImplementation((c, cwd, opts) => {
      gitAllowed.push(opts?.git ?? !c.filesystemOnlyRepoDiscovery);
      return actual.getRepoLink(c, cwd, opts);
    });
    // People and scripts running `--json` without `--yes` stop before any
    // lookup, so only an agent's run reaches the approval this way.
    client.isAgent = true;
    client.setArgv('connect', ...args);

    await connect(client);

    expect(gitAllowed.length).toBeGreaterThan(0);
    expect(gitAllowed).not.toContain(true);
  });

  it.each([
    [['delete', 'scl_abc123', '--json']],
    [['detach', 'scl_abc123', '--json']],
    [['revoke-tokens', 'scl_abc123', '--all-tokens', '--json']],
  ])('looks nothing up for a script running %j without --yes', async args => {
    vi.mocked(getRepoLink).mockClear();
    client.setArgv('connect', ...args);

    expect(await connect(client)).toBe(2);
    expect(getRepoLink).not.toHaveBeenCalled();
  });
});
