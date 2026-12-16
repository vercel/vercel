import { beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'fs-extra';
import { join } from 'node:path';
import pull from '../../../../src/commands/pull';
import { readJsonError } from '../../../helpers/read-json-output';
import {
  setupTmpDir,
  setupUnitFixture,
} from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

// A pull that asks an unexpected question waits for an answer. Fail such a
// test in one minute, not after the default of the repository.
const timeout = 60_000;

const projectId = 'QmbKpqpiUqbcke';

const headline =
  "Can't pull the project. Its Root Directory does not resolve to a directory in the repository.";

/** The files and empty directories in `directory`, as sorted paths from it. */
function listEntries(directory: string, prefix = ''): string[] {
  return fs
    .readdirSync(directory, { withFileTypes: true })
    .flatMap(entry => {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (!entry.isDirectory()) {
        return [path];
      }
      const entries = listEntries(join(directory, entry.name), path);
      return entries.length > 0 ? entries : [`${path}/`];
    })
    .sort();
}

describe(
  'pull with a repository link',
  {
    timeout,
  },
  () => {
    let repoRoot: string;
    let before: string[];

    /** The linked project is `dashboard`. The API gives its Root Directory. */
    function useDashboardProject(rootDirectory: string) {
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: projectId,
        name: 'dashboard',
        rootDirectory,
        accountId: 'team_dummy',
      });
    }

    beforeEach(() => {
      repoRoot = setupUnitFixture('monorepo-link');
      client.cwd = join(repoRoot, 'dashboard');
      before = listEntries(repoRoot);
    });

    it('refuses a Root Directory that a symbolic link takes out of the repository', async () => {
      // `<root>/linked` is a link to a directory that is not in the repository.
      const outside = setupTmpDir('outside-repository');
      fs.symlinkSync(outside, join(repoRoot, 'linked'), 'junction');
      useDashboardProject('linked');
      client.setArgv('pull', '--yes');

      expect(await pull(client)).toBe(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(headline);
      // The Root Directory is a plain path, so a row shows it.
      expect(stderr).toMatch(/Root Directory\s+linked\n/);
      expect(stderr).toContain(
        'Check the Root Directory in the Project Settings and the symbolic links in that path.'
      );
      expect(listEntries(outside)).toEqual([]);
      expect(listEntries(repoRoot)).toEqual([...before, 'linked'].sort());
    });

    it('refuses a Root Directory that a symbolic link in a parent takes out of the repository', async () => {
      const outside = setupTmpDir('outside-repository');
      fs.mkdirSync(join(outside, 'app'));
      fs.symlinkSync(outside, join(repoRoot, 'linked'), 'junction');
      useDashboardProject('linked/app');
      client.setArgv('pull', '--yes');

      expect(await pull(client)).toBe(1);
      expect(listEntries(outside)).toEqual(['app/']);
    });

    it('refuses a Root Directory that is not in the repository', async () => {
      useDashboardProject('missing');
      client.setArgv('pull', '--yes');

      expect(await pull(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(headline);
      // The pull does not make the directory.
      expect(listEntries(repoRoot)).toEqual(before);
    });

    it('refuses a Root Directory that is a file', async () => {
      useDashboardProject('dashboard/package.json');
      client.setArgv('pull', '--yes');

      expect(await pull(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(headline);
      expect(listEntries(repoRoot)).toEqual(before);
    });

    it('writes the refusal as an error document with --json', async () => {
      const outside = setupTmpDir('outside-repository');
      fs.symlinkSync(outside, join(repoRoot, 'linked'), 'junction');
      useDashboardProject('linked');
      client.setArgv('pull', '--yes', '--json');

      expect(await pull(client)).toBe(1);
      // The message is the headline. It does not hold the Root Directory.
      expect(readJsonError(client)).toMatchObject({
        status: 'error',
        reason: 'command_failed',
        message: headline,
      });
      expect(listEntries(outside)).toEqual([]);
    });

    it('does not show a Root Directory that is not a plain path', async () => {
      // The Root Directory is remote text.
      useDashboardProject('missing-\u001b[31mdirectory');
      client.setArgv('pull', '--yes');

      expect(await pull(client)).toBe(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(headline);
      expect(stderr).not.toContain('Root Directory  ');
      expect(stderr).not.toContain('missing-');
    });

    // The Root Directory check accepts this link, because it stays in the
    // repository. The pull does not write through a symbolic link, so the
    // check of the write path refuses it.
    it('refuses a Root Directory that is a symbolic link to a directory in the repository', async () => {
      fs.symlinkSync(
        join(repoRoot, 'dashboard'),
        join(repoRoot, 'linked'),
        'junction'
      );
      useDashboardProject('linked');
      client.setArgv('pull', '--yes');

      expect(await pull(client)).toBe(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).not.toContain(headline);
      expect(stderr).toContain('A directory in its path is a symbolic link.');
      expect(stderr).toMatch(/^\s*Directory\s.*linked\n/m);
      expect(stderr).not.toContain('Downloading');
      // The pull writes no file: not at the link, and not at its target.
      expect(listEntries(repoRoot)).toEqual([...before, 'linked'].sort());
    });
  }
);

describe(
  'a Git configuration that names a root outside the selected directory',
  {
    timeout,
  },
  () => {
    let checkout: string;
    let outside: string;

    beforeEach(async () => {
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: projectId,
        name: 'app',
        accountId: 'team_dummy',
      });

      // A repository that the user did not select. Its repository link has a
      // project for each path, so it also matches the selected directory.
      // The native call gives the paths that Git reports (no 8.3 short names).
      outside = fs.realpathSync.native(setupTmpDir('outside-repository'));
      await fs.outputJSON(join(outside, '.vercel/repo.json'), {
        remoteName: 'origin',
        projects: [
          {
            id: projectId,
            name: 'app',
            directory: '.',
            orgId: 'team_dummy',
          },
        ],
      });

      // The selected directory. Its Git configuration names the other one.
      checkout = fs.realpathSync.native(setupTmpDir('checkout'));
      await fs.outputFile(join(checkout, 'index.html'), '<h1>Hello</h1>');
      execFileSync('git', ['init', '-q'], { cwd: checkout });
      execFileSync('git', ['config', 'core.worktree', outside], {
        cwd: checkout,
      });
      client.cwd = checkout;
    });

    it.each([
      { args: ['pull', '--yes'] },
      { args: ['pull', '--yes', '--environment', 'production'] },
    ])('refuses $args before it writes', async ({ args }) => {
      client.setArgv(...args);

      expect(await pull(client)).toBe(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain("Can't pull into");
      expect(stderr).toContain('which does not contain this directory');
      expect(stderr).toContain('core.worktree');
      // No env file and no settings, in the other repository or in this one.
      expect(listEntries(outside)).toEqual(['.vercel/repo.json']);
      expect(fs.existsSync(join(checkout, '.vercel'))).toBe(false);
    });
  }
);
