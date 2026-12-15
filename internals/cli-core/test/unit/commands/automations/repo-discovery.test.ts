import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import { TEAM_NOT_CHOSEN } from '../../../../src/util/client';
import automations from '../../../../src/commands/automations';
import listCommand from '../../../../src/commands/automations/list';
import { getRepoLink } from '../../../../src/util/link/repo';

// Automations commands may run inside an untrusted checkout under an AI agent.
// Local team/repository discovery must stay on the filesystem so Windows never
// executes a checkout-supplied `git.exe`.
vi.mock('../../../../src/util/link/repo', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../../../src/util/link/repo')>();
  return { ...actual, getRepoLink: vi.fn(actual.getRepoLink) };
});

describe('automations filesystem-only repo discovery', () => {
  let tempDir: string;
  let originalCwd: string;

  beforeEach(() => {
    client.reset();
    originalCwd = client.cwd;
    tempDir = mkdtempSync(join(tmpdir(), 'vc-automations-repo-discovery-'));
    client.cwd = tempDir;
    useUser();
    useTeam('team_one');
    useTeam('team_two');
    client.isAgent = true;
    client.nonInteractive = true;
    client.ignoresSavedTeam = true;
    client.config.currentTeam = TEAM_NOT_CHOSEN;
    vi.mocked(getRepoLink).mockClear();
  });

  afterEach(() => {
    client.cwd = originalCwd;
    rmSync(tempDir, { recursive: true, force: true });
  });

  it.each([
    [['list', '--json']],
    [['runs', 'list', '--json']],
    [['plans', 'list', '--json']],
  ])('finds a repository link without Git when an agent runs `automations %j` without scope', async args => {
    const gitAllowed: boolean[] = [];
    const actual = await vi.importActual<
      typeof import('../../../../src/util/link/repo')
    >('../../../../src/util/link/repo');
    vi.mocked(getRepoLink).mockImplementation((c, cwd, opts) => {
      gitAllowed.push(opts?.git ?? !c.filesystemOnlyRepoDiscovery);
      return actual.getRepoLink(c, cwd, opts);
    });

    client.setArgv('automations', ...args);
    expect(await automations(client)).toBe(2);

    expect(client.filesystemOnlyRepoDiscovery).toBe(true);
    expect(gitAllowed.length).toBeGreaterThan(0);
    expect(gitAllowed).not.toContain(true);
  });

  it('sets filesystemOnlyRepoDiscovery even when a subcommand handler is invoked directly', async () => {
    const gitAllowed: boolean[] = [];
    const actual = await vi.importActual<
      typeof import('../../../../src/util/link/repo')
    >('../../../../src/util/link/repo');
    vi.mocked(getRepoLink).mockImplementation((c, cwd, opts) => {
      gitAllowed.push(opts?.git ?? !c.filesystemOnlyRepoDiscovery);
      return actual.getRepoLink(c, cwd, opts);
    });

    client.setArgv('automations', 'list', '--json');
    expect(await listCommand(client, ['--json'])).toBe(2);

    expect(client.filesystemOnlyRepoDiscovery).toBe(true);
    expect(gitAllowed.length).toBeGreaterThan(0);
    expect(gitAllowed).not.toContain(true);
  });
});
