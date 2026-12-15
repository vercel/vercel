import assert from 'assert';
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs-extra';
import path from 'path';
import pull from '../../../../src/commands/pull';
import {
  setupTmpDir,
  setupUnitFixture,
} from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import {
  readJsonResult,
  readJsonError,
} from '../../../helpers/read-json-output';
import {
  defaultProject,
  useProject,
  useUnknownProject,
} from '../../../mocks/project';
import { useTeams, createTeam } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import humanizePath from '../../../../src/util/humanize-path';
import { writeProjectSettings } from '../../../../src/util/projects/project-settings';
import stripAnsi from 'strip-ansi';

describe('pull', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('--non-interactive', () => {
    it('outputs action_required JSON and exits when not linked and multiple teams (no --scope)', async () => {
      const cwd = setupUnitFixture('vercel-pull-unlinked');
      useUser({ version: 'northstar' });
      useTeams('team_dummy');
      createTeam();
      client.cwd = cwd;
      client.setArgv('pull', '--non-interactive');
      (client as { nonInteractive: boolean }).nonInteractive = true;

      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(code => {
        throw new Error(`process.exit(${code})`);
      });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await expect(pull(client)).rejects.toThrow('process.exit(1)');

      expect(logSpy).toHaveBeenCalledTimes(1);
      const payload = JSON.parse(logSpy.mock.calls[0][0]);
      expect(payload.status).toBe('action_required');
      expect(payload.reason).toBe('missing_scope');
      expect(payload.message).toContain('--scope');
      expect(payload.message).toContain('non-interactive');
      expect(Array.isArray(payload.choices)).toBe(true);
      expect(payload.choices.length).toBeGreaterThanOrEqual(2);
      expect(exitSpy).toHaveBeenCalledWith(1);

      exitSpy.mockRestore();
      logSpy.mockRestore();
      (client as { nonInteractive: boolean }).nonInteractive = false;
    });
  });

  describe('--json', () => {
    it('returns the files it wrote, with variable names but no values', async () => {
      const cwd = setupUnitFixture('vercel-pull-next');
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'vercel-pull-next',
        name: 'vercel-pull-next',
      });
      client.setArgv('pull', cwd, '--json');

      const exitCode = await pull(client);

      expect(exitCode).toEqual(0);
      const result = readJsonResult(client);
      expect(result).toMatchObject({
        envFile: {
          path: path.join(cwd, '.vercel', '.env.development.local'),
        },
        projectSettings: {
          path: path.join(cwd, '.vercel', 'project.json'),
        },
        outcome: 'pulled',
        next: [
          {
            argv: ['vercel', 'env', 'list', '--environment', 'development'],
          },
        ],
      });
      expect(result.envFile.variables).toContain('SPECIAL_FLAG');
      // Values stay in the file.
      expect(Object.keys(result.envFile)).toEqual(['path', 'variables']);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:projectPath', value: '[REDACTED]' },
        { key: 'flag:json', value: 'TRUE' },
      ]);
    });

    it('writes the missing-team error to stderr when the team is ambiguous', async () => {
      const cwd = setupUnitFixture('vercel-pull-unlinked');
      useUser({ version: 'northstar' });
      useTeams('team_dummy');
      createTeam();
      client.cwd = cwd;
      client.setArgv('pull', '--json');

      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(code => {
        throw new Error(`process.exit(${code})`);
      });

      await expect(pull(client)).rejects.toThrow('process.exit(1)');
      exitSpy.mockRestore();

      expect(readJsonError(client)).toMatchObject({
        status: 'action_required',
        reason: 'missing_scope',
      });
    });

    it('writes an error document when linking fails', async () => {
      useUser({ version: 'northstar' });
      client.scenario.get('/v1/teams', (_req, res) => {
        res.status(400).json({
          error: { code: 'TEAM_DELETED', message: 'The team was deleted.' },
        });
      });
      client.cwd = setupUnitFixture('vercel-pull-unlinked');
      client.setArgv('pull', '--yes', '--json');

      const exitCode = await pull(client);

      expect(exitCode).toEqual(1);
      expect(readJsonError(client)).toMatchObject({
        status: 'error',
        reason: 'command_failed',
        message: expect.stringContaining('The team was deleted.'),
      });
    });
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'pull';

      client.setArgv(command, '--help');
      const exitCodePromise = pull(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: command,
        },
      ]);
    });
  });

  it('should handle pulling', async () => {
    const cwd = setupUnitFixture('vercel-pull-next');
    useUser();
    const teams = useTeams('team_dummy');
    assert(Array.isArray(teams));
    useProject({
      ...defaultProject,
      id: 'vercel-pull-next',
      name: 'vercel-pull-next',
    });
    client.setArgv('pull', cwd);
    const exitCodePromise = pull(client);
    await expect(client.stderr).toOutput(
      'Downloading `development` environment variables for vercel-pull-next'
    );
    await expect(client.stderr).toOutput(
      `✓ Created         .vercel${path.sep}.env.development.local file`
    );
    await expect(client.stderr).toOutput(
      `Downloaded project settings to ${cwd}${path.sep}.vercel${path.sep}project.json`
    );
    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "pull"').toEqual(0);

    const rawDevEnv = await fs.readFile(
      path.join(cwd, '.vercel', '.env.development.local')
    );
    const devFileHasDevEnv = rawDevEnv.toString().includes('SPECIAL_FLAG');
    expect(devFileHasDevEnv).toBeTruthy();
  });

  it('fails when the environment file is a symbolic link', async () => {
    const cwd = setupUnitFixture('vercel-pull-next');
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-pull-next',
      name: 'vercel-pull-next',
    });
    const outside = setupTmpDir('outside-env');
    const target = path.join(outside, 'target.env');
    await fs.outputFile(target, 'untouched', 'utf8');
    await fs.symlink(
      target,
      path.join(cwd, '.vercel', '.env.development.local')
    );
    client.setArgv('pull', cwd, '--yes');

    await expect(pull(client)).resolves.toEqual(1);

    expect(client.stderr.getFullOutput()).toContain('symbolic link');
    expect(await fs.readFile(target, 'utf8')).toBe('untouched');
  });

  // The link step runs first in a directory that is not linked.
  it('refuses a symbolic link at a link file before it links the directory', async () => {
    useUser({ version: 'northstar' });
    useTeams('team_dummy');
    const cwd = setupTmpDir();
    useProject({
      ...defaultProject,
      id: path.basename(cwd),
      name: path.basename(cwd),
    });
    useUnknownProject();
    const outside = setupTmpDir('outside-link');
    // The link has no target. A write through it creates the file outside.
    const target = path.join(outside, 'created.json');
    await fs.mkdirp(path.join(cwd, '.vercel'));
    await fs.symlink(target, path.join(cwd, '.vercel', 'project.json'));
    client.cwd = cwd;
    client.setArgv('pull', '--yes');

    await expect(pull(client)).rejects.toThrow(/symbolic link/);

    // The refusal comes before the project search and the link.
    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).not.toContain('Searching for existing projects');
    expect(stderr).not.toContain('Linked');
    expect(await fs.pathExists(target)).toBe(false);
  });

  describe('symbolic link at the env file path', () => {
    // Windows needs a privilege to create a symbolic link.
    const posixIt = it.skipIf(process.platform === 'win32');
    const envFile = path.join('.vercel', '.env.development.local');

    function setupSymlinkedEnvFile() {
      const cwd = setupUnitFixture('vercel-pull-next');
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'vercel-pull-next',
        name: 'vercel-pull-next',
      });
      const target = path.join(cwd, 'target.env');
      fs.writeFileSync(target, 'ORIGINAL\n');
      fs.symlinkSync(target, path.join(cwd, envFile));
      return { cwd, target };
    }

    posixIt('refuses the symbolic link and exits 1', async () => {
      const { cwd, target } = setupSymlinkedEnvFile();
      client.setArgv('pull', cwd, '--yes');

      await expect(pull(client)).resolves.toBe(1);

      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toContain(
        [
          `✗ Can't write ${envFile}. It's a symbolic link.`,
          `  File            ${humanizePath(path.join(cwd, envFile))}`,
          '',
          '  Replace the symbolic link with a regular file, then run:',
          `    vercel pull ${cwd} --environment development --yes`,
          '',
        ].join('\n')
      );
      expect(stderr).not.toContain('Downloaded project settings');
      expect(fs.readFileSync(target, 'utf8')).toBe('ORIGINAL\n');
    });

    posixIt('keeps the options in the recovery command', async () => {
      const cwd = setupUnitFixture('vercel-pull-next');
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'vercel-pull-next',
        name: 'vercel-pull-next',
      });
      fs.symlinkSync(
        path.join(cwd, 'target.env'),
        path.join(cwd, '.vercel', '.env.preview.local')
      );
      client.cwd = cwd;
      client.setArgv(
        'pull',
        '--environment',
        'preview',
        '--git-branch',
        'feat/my branch',
        '--project',
        'vercel-pull-next'
      );

      await expect(pull(client)).resolves.toBe(1);

      // No directory and no `--yes`: the user gave neither.
      expect(stripAnsi(client.stderr.getFullOutput())).toContain(
        "    vercel pull --environment preview --git-branch 'feat/my branch' --project vercel-pull-next\n"
      );
    });

    posixIt(
      'writes the env_file_symlink error document with --json',
      async () => {
        const { cwd, target } = setupSymlinkedEnvFile();
        client.setArgv('pull', cwd, '--yes', '--json');

        await expect(pull(client)).resolves.toBe(1);

        expect(readJsonError(client)).toMatchObject({
          status: 'action_required',
          reason: 'env_file_symlink',
          message: `Can't write ${envFile}. It's a symbolic link.`,
          next: [
            {
              argv: [
                'vercel',
                'pull',
                cwd,
                '--environment',
                'development',
                '--yes',
              ],
              when: 'After the symbolic link is replaced with a regular file',
            },
          ],
          data: { path: path.join(cwd, envFile) },
        });
        expect(fs.readFileSync(target, 'utf8')).toBe('ORIGINAL\n');
      }
    );

    posixIt('refuses a symbolic link at the .vercel directory', async () => {
      const cwd = setupUnitFixture('vercel-pull-next');
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'vercel-pull-next',
        name: 'vercel-pull-next',
      });
      // The link target has the project link, so the project stays linked.
      const state = path.join(setupTmpDir(), 'state');
      fs.moveSync(path.join(cwd, '.vercel'), state);
      fs.symlinkSync(state, path.join(cwd, '.vercel'));
      const before = fs.readdirSync(state).sort();
      const settings = fs.readFileSync(
        path.join(state, 'project.json'),
        'utf8'
      );
      client.cwd = cwd;
      client.setArgv('pull', '--yes');

      await expect(pull(client)).resolves.toBe(1);

      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toContain(
        [
          `✗ Can't write ${envFile}. A directory in its path is a symbolic link.`,
          `  Directory       ${humanizePath(path.join(cwd, '.vercel'))}`,
          '',
          '  Replace the symbolic link with a directory, then run:',
          '    vercel pull --environment development --yes',
          '',
        ].join('\n')
      );
      expect(stderr).not.toContain('Downloading');
      // Neither the env file nor the project settings went through the link.
      expect(fs.readdirSync(state).sort()).toEqual(before);
      expect(fs.readFileSync(path.join(state, 'project.json'), 'utf8')).toBe(
        settings
      );
    });

    posixIt(
      'refuses a symbolic link at the project directory of a repository link',
      async () => {
        const repoRoot = setupUnitFixture('monorepo-link');
        useUser();
        useTeams('team_dummy');
        useProject({
          ...defaultProject,
          id: 'QmbKpqpiUqbcke',
          name: 'dashboard',
          rootDirectory: 'dashboard',
          accountId: 'team_dummy',
        });
        // The checkout replaces the project directory with a symbolic link
        // to a different directory in the repository. The Root Directory
        // check accepts a link that stays in the repository. A link that
        // goes out of it is a test in `repository-link.test.ts`.
        const target = path.join(repoRoot, 'dashboard-target');
        fs.moveSync(path.join(repoRoot, 'dashboard'), target);
        fs.symlinkSync(target, path.join(repoRoot, 'dashboard'));
        // `vercel pull` joins the repository root and the Root Directory.
        client.cwd = repoRoot;
        client.setArgv('pull', '--yes', '--project', 'QmbKpqpiUqbcke');

        await expect(pull(client)).resolves.toBe(1);

        const stderr = stripAnsi(client.stderr.getFullOutput());
        expect(stderr).toContain(
          [
            `✗ Can't write ${envFile}. A directory in its path is a symbolic link.`,
            `  Directory       ${humanizePath(path.join(repoRoot, 'dashboard'))}`,
          ].join('\n')
        );
        expect(stderr).not.toContain('Downloading');
        expect(fs.readdirSync(target)).toEqual(['package.json']);
      }
    );

    posixIt(
      'refuses a symbolic link on the way to the directory argument',
      async () => {
        const project = setupUnitFixture('vercel-pull-next');
        useUser();
        useTeams('team_dummy');
        useProject({
          ...defaultProject,
          id: 'vercel-pull-next',
          name: 'vercel-pull-next',
        });
        // The checkout ships `apps` as a symbolic link to another directory.
        const cwd = setupTmpDir();
        fs.symlinkSync(path.dirname(project), path.join(cwd, 'apps'));
        const directory = path.join('apps', path.basename(project));
        const before = fs.readdirSync(path.join(project, '.vercel')).sort();
        client.cwd = cwd;
        client.setArgv('pull', directory, '--yes', '--json');

        await expect(pull(client)).resolves.toBe(1);

        expect(readJsonError(client)).toMatchObject({
          status: 'action_required',
          reason: 'env_file_symlink',
          message: `Can't write ${envFile}. A directory in its path is a symbolic link.`,
          next: [
            {
              argv: [
                'vercel',
                'pull',
                directory,
                '--environment',
                'development',
                '--yes',
              ],
              when: 'After the symbolic link is replaced with a directory',
            },
          ],
          data: { path: path.join(cwd, 'apps'), kind: 'directory' },
        });
        // Nothing went through the link: no env file, the same settings.
        expect(fs.readdirSync(path.join(project, '.vercel')).sort()).toEqual(
          before
        );
      }
    );

    posixIt(
      'refuses a symbolic link at .vercel/project.json before the download',
      async () => {
        const cwd = setupUnitFixture('vercel-pull-next');
        useUser();
        useTeams('team_dummy');
        useProject({
          ...defaultProject,
          id: 'vercel-pull-next',
          name: 'vercel-pull-next',
        });
        const settingsPath = path.join(cwd, '.vercel', 'project.json');
        const target = path.join(setupTmpDir(), 'project.json');
        fs.moveSync(settingsPath, target);
        fs.symlinkSync(target, settingsPath);
        const settings = fs.readFileSync(target, 'utf8');
        client.cwd = cwd;
        client.setArgv('pull', '--yes');

        await expect(pull(client)).resolves.toBe(1);

        const stderr = stripAnsi(client.stderr.getFullOutput());
        expect(stderr).toContain(
          [
            `✗ Can't write ${humanizePath(settingsPath)}. It's a symbolic link.`,
            '',
            '  Replace the symbolic link with a regular file, then run:',
            '    vercel pull --environment development --yes',
            '',
          ].join('\n')
        );
        expect(stderr).not.toContain('unexpected error');
        // The refusal comes before the download: there is no partial pull.
        expect(stderr).not.toContain('Downloading');
        expect(fs.existsSync(path.join(cwd, envFile))).toBe(false);
        expect(fs.readFileSync(target, 'utf8')).toBe(settings);
        expect(fs.lstatSync(settingsPath).isSymbolicLink()).toBe(true);
      }
    );

    posixIt(
      'writes the unsafe_write_path error document with --json',
      async () => {
        const cwd = setupUnitFixture('vercel-pull-next');
        useUser();
        useTeams('team_dummy');
        useProject({
          ...defaultProject,
          id: 'vercel-pull-next',
          name: 'vercel-pull-next',
        });
        const settingsPath = path.join(cwd, '.vercel', 'project.json');
        const target = path.join(setupTmpDir(), 'project.json');
        fs.moveSync(settingsPath, target);
        fs.symlinkSync(target, settingsPath);
        client.cwd = cwd;
        client.setArgv('pull', '--yes', '--json');

        await expect(pull(client)).resolves.toBe(1);

        expect(readJsonError(client)).toMatchObject({
          status: 'action_required',
          reason: 'unsafe_write_path',
          message: `Can't write ${humanizePath(settingsPath)}. It's a symbolic link.`,
          next: [
            {
              argv: ['vercel', 'pull', '--environment', 'development', '--yes'],
              when: 'After the symbolic link is replaced with a regular file',
            },
          ],
          data: { path: settingsPath, problem: 'symlink' },
        });
        expect(client.stdout.getFullOutput()).toBe('');
        expect(fs.existsSync(path.join(cwd, envFile))).toBe(false);
      }
    );

    posixIt(
      'writes the project settings only below real directories of the root',
      async () => {
        const repoRoot = setupTmpDir();
        const outside = setupTmpDir();
        fs.symlinkSync(outside, path.join(repoRoot, 'dashboard'));
        const cwd = path.join(repoRoot, 'dashboard');
        const org = { id: 'team_dummy', slug: 'dummy', type: 'team' as const };

        // With the project directory as the root, the link is not in the check.
        await writeProjectSettings(cwd, defaultProject, org, true);
        expect(fs.readdirSync(path.join(outside, '.vercel'))).toEqual([
          'project.json',
        ]);
        fs.removeSync(path.join(outside, '.vercel'));

        // With the repository root as the root, the write is refused.
        await expect(
          writeProjectSettings(cwd, defaultProject, org, true, repoRoot)
        ).rejects.toMatchObject({
          code: 'UNSAFE_WRITE_PATH',
          meta: { path: cwd, problem: 'symlink' },
        });
        expect(fs.readdirSync(outside)).toEqual([]);
      }
    );
  });

  it.each([
    undefined,
    {},
    { enabledAt: 1700000000000 },
  ])('saves Vercel Flags project metadata: %j', async vercelFlags => {
    const cwd = setupUnitFixture('vercel-pull-next');
    useTeams('team_dummy', { failNoAccess: true });
    useProject({
      ...defaultProject,
      accountId: 'team_dummy',
      id: 'vercel-pull-next',
      name: 'vercel-pull-next',
      vercelFlags,
    });
    client.setArgv('pull', cwd, '--yes');

    await expect(pull(client)).resolves.toBe(0);
    const project = await fs.readJSON(
      path.join(cwd, '.vercel', 'project.json')
    );
    expect(project.settings.vercelFlags).toEqual(vercelFlags);
    if (vercelFlags === undefined) {
      expect(project.settings).not.toHaveProperty('vercelFlags');
    }
  });

  describe('values from an earlier pull', () => {
    const cachePath = (cwd: string) =>
      path.join(cwd, '.vercel', '.env.development.local');

    it('replaces a cache that has no record of its pull', async () => {
      const cwd = setupUnitFixture('vercel-pull-next');
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        accountId: 'team_dummy',
        id: 'vercel-pull-next',
        name: 'vercel-pull-next',
      });
      // The cache as an earlier CLI version wrote it, for some project.
      await fs.outputFile(
        cachePath(cwd),
        '# Created by Vercel CLI\nOTHER_PROJECT_SECRET="from-another-project"\n'
      );

      client.setArgv('pull', cwd, '--yes');
      const exitCodePromise = pull(client);
      await expect(client.stderr).toOutput(
        'Removed OTHER_PROJECT_SECRET (the file has no record of the project it was pulled for)'
      );

      await expect(exitCodePromise).resolves.toBe(0);
      const contents = await fs.readFile(cachePath(cwd), 'utf8');
      expect(contents).not.toContain('OTHER_PROJECT_SECRET');
      expect(contents).toContain('SPECIAL_FLAG');
      expect(contents).toContain('"projectId":"vercel-pull-next"');
    });

    it('replaces the cache after the directory is linked to another project', async () => {
      const cwd = setupUnitFixture('vercel-pull-next');
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        accountId: 'team_dummy',
        id: 'vercel-pull-next',
        name: 'vercel-pull-next',
      });
      client.setArgv('pull', cwd, '--yes');
      await expect(pull(client)).resolves.toBe(0);
      // A value in the cache of the first project that the second project
      // does not have.
      await fs.appendFile(
        cachePath(cwd),
        'FIRST_PROJECT_SECRET="from-first"\n'
      );

      useProject({
        ...defaultProject,
        accountId: 'team_dummy',
        id: 'vercel-pull-other',
        name: 'vercel-pull-other',
      });
      await fs.writeJSON(path.join(cwd, '.vercel', 'project.json'), {
        orgId: 'team_dummy',
        projectId: 'vercel-pull-other',
      });
      client.setArgv('pull', cwd, '--yes');
      const exitCodePromise = pull(client);
      await expect(client.stderr).toOutput(
        'Removed FIRST_PROJECT_SECRET (the file was pulled for a different project, environment, Git branch, or deployment)'
      );

      await expect(exitCodePromise).resolves.toBe(0);
      const contents = await fs.readFile(cachePath(cwd), 'utf8');
      expect(contents).not.toContain('FIRST_PROJECT_SECRET');
      expect(contents).toContain('"projectId":"vercel-pull-other"');
    });

    it('keeps a local value in a cache that it pulled for the same project', async () => {
      const cwd = setupUnitFixture('vercel-pull-next');
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        accountId: 'team_dummy',
        id: 'vercel-pull-next',
        name: 'vercel-pull-next',
      });
      client.setArgv('pull', cwd, '--yes');
      await expect(pull(client)).resolves.toBe(0);
      await fs.appendFile(cachePath(cwd), 'LOCAL_ONLY="kept"\n');

      client.setArgv('pull', cwd, '--yes');
      await expect(pull(client)).resolves.toBe(0);
      expect(await fs.readFile(cachePath(cwd), 'utf8')).toContain(
        'LOCAL_ONLY="kept"'
      );
    });
  });

  it('pulls without looking up the project owner', async () => {
    const cwd = setupUnitFixture('vercel-pull-next');

    useTeams('team_dummy', { failNoAccess: true });
    useProject({
      ...defaultProject,
      accountId: 'team_dummy',
      id: 'vercel-pull-next',
      name: 'vercel-pull-next',
    });
    const fetchSpy = vi.spyOn(client, 'fetch');
    client.setArgv('pull', cwd, '--yes');

    await expect(pull(client)).resolves.toBe(0);
    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
      '/v9/projects/vercel-pull-next',
      '/v3/env/pull/vercel-pull-next/development?source=vercel-cli%3Apull',
    ]);
    expect(client.stderr.getFullOutput()).not.toContain(
      'Could not retrieve Project Settings'
    );
  });

  it('should fail with message to pull without a link and without --env', async () => {
    client.stdin.isTTY = false;
    (client as { nonInteractive: boolean }).nonInteractive = false;

    const cwd = setupUnitFixture('vercel-pull-unlinked');
    useUser();
    useTeams('team_dummy');

    client.setArgv('pull', cwd);
    const exitCodePromise = pull(client);
    await expect(client.stderr).toOutput(
      'Command `vercel pull` requires confirmation. Use option "--yes" to confirm.'
    );
    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "pull"').toEqual(1);
  });

  it('should fail without message to pull without a link and with --env', async () => {
    const fixtureName = 'vercel-pull-next';
    const cwd = setupUnitFixture(fixtureName);

    client.scenario.get(`/v9/projects/${fixtureName}`, (req, res) => {
      return res.status(404).json({});
    });

    // Northstar + a single team: the team resolves unambiguously, since
    // `--yes` no longer guesses a team when several are available.
    useUser({ version: 'northstar' });
    useTeams('team_dummy');
    (client as { nonInteractive: boolean }).nonInteractive = false;

    client.setArgv('pull', cwd, '--yes');
    const exitCodePromise = pull(client);
    await expect(client.stderr).not.toOutput(
      'Command `vercel pull` requires confirmation. Use option "--yes" to confirm.'
    );
    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "pull"').toEqual(1);
  });

  it('should handle pulling with env vars (headless mode)', async () => {
    try {
      process.env.VERCEL_PROJECT_ID = 'vercel-pull-next';
      process.env.VERCEL_ORG_ID = 'team_dummy';

      const cwd = setupUnitFixture('vercel-pull-next');

      // Remove the `.vercel` dir to ensure that the `pull`
      // command creates a new one based on env vars
      await fs.remove(path.join(cwd, '.vercel'));

      useUser();
      const teams = useTeams('team_dummy');
      assert(Array.isArray(teams));
      useProject({
        ...defaultProject,
        id: 'vercel-pull-next',
        name: 'vercel-pull-next',
        accountId: 'team_dummy',
      });
      client.setArgv('pull', cwd);
      const exitCodePromise = pull(client);
      await expect(client.stderr).toOutput(
        'Downloading `development` environment variables for vercel-pull-next'
      );
      await expect(client.stderr).toOutput(
        `✓ Created         .vercel${path.sep}.env.development.local file`
      );
      await expect(client.stderr).toOutput(
        `Downloaded project settings to ${cwd}${path.sep}.vercel${path.sep}project.json`
      );
      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "pull"').toEqual(0);

      const config = await fs.readJSON(path.join(cwd, '.vercel/project.json'));
      expect(config).toMatchInlineSnapshot(`
        {
          "orgId": "team_dummy",
          "projectId": "vercel-pull-next",
          "projectName": "vercel-pull-next",
          "settings": {
            "createdAt": 1555413045188,
          },
        }
      `);
    } finally {
      delete process.env.VERCEL_PROJECT_ID;
      delete process.env.VERCEL_ORG_ID;
    }
  });

  it('should handle --environment=preview flag', async () => {
    const cwd = setupUnitFixture('vercel-pull-next');
    useUser();
    const teams = useTeams('team_dummy');
    assert(Array.isArray(teams));
    useProject({
      ...defaultProject,
      id: 'vercel-pull-next',
      name: 'vercel-pull-next',
    });
    client.setArgv('pull', '--environment=preview', cwd);
    const exitCodePromise = pull(client);
    await expect(client.stderr).toOutput(
      'Downloading `preview` environment variables for vercel-pull-next'
    );
    await expect(client.stderr).toOutput(
      `✓ Created         .vercel${path.sep}.env.preview.local file`
    );
    await expect(client.stderr).toOutput(
      `Downloaded project settings to ${cwd}${path.sep}.vercel${path.sep}project.json`
    );
    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "pull"').toEqual(0);

    const rawPreviewEnv = await fs.readFile(
      path.join(cwd, '.vercel', '.env.preview.local')
    );
    const previewFileHasPreviewEnv = rawPreviewEnv
      .toString()
      .includes('REDIS_CONNECTION_STRING');
    expect(previewFileHasPreviewEnv).toBeTruthy();

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'argument:projectPath',
        value: '[REDACTED]',
      },
      {
        key: 'option:environment',
        value: 'preview',
      },
    ]);
  });

  it('should handle --environment=production flag', async () => {
    const cwd = setupUnitFixture('vercel-pull-next');
    useUser();
    const teams = useTeams('team_dummy');
    assert(Array.isArray(teams));
    useProject({
      ...defaultProject,
      id: 'vercel-pull-next',
      name: 'vercel-pull-next',
      accountId: 'team_dummy',
    });
    client.setArgv('pull', '--environment=production', cwd);
    const exitCodePromise = pull(client);
    await expect(client.stderr).toOutput(
      'Downloading `production` environment variables for vercel-pull-next'
    );
    await expect(client.stderr).toOutput(
      `✓ Created         .vercel${path.sep}.env.production.local file`
    );
    await expect(client.stderr).toOutput(
      `Downloaded project settings to ${cwd}${path.sep}.vercel${path.sep}project.json`
    );
    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "pull"').toEqual(0);

    const rawProdEnv = await fs.readFile(
      path.join(cwd, '.vercel', '.env.production.local')
    );
    const previewFileHasPreviewEnv1 = rawProdEnv
      .toString()
      .includes('REDIS_CONNECTION_STRING');
    expect(previewFileHasPreviewEnv1).toBeTruthy();
    const previewFileHasPreviewEnv2 = rawProdEnv
      .toString()
      .includes('SQL_CONNECTION_STRING');
    expect(previewFileHasPreviewEnv2).toBeTruthy();

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'argument:projectPath',
        value: '[REDACTED]',
      },
      {
        key: 'option:environment',
        value: 'production',
      },
    ]);
  });

  it('should work with repo link', async () => {
    const cwd = setupUnitFixture('monorepo-link');
    useUser();
    const teams = useTeams('team_dummy');
    assert(Array.isArray(teams));
    useProject({
      ...defaultProject,
      id: 'QmbKpqpiUqbcke',
      name: 'dashboard',
      rootDirectory: 'dashboard',
      accountId: 'team_dummy',
    });
    client.cwd = path.join(cwd, 'dashboard');
    client.setArgv('pull');
    const exitCodePromise = pull(client);
    await expect(client.stderr).toOutput(
      'Downloading `development` environment variables for dashboard'
    );
    await expect(client.stderr).toOutput(
      `✓ Created         .vercel${path.sep}.env.development.local file`
    );
    await expect(client.stderr).toOutput(
      `Downloaded project settings to ${cwd}${path.sep}dashboard${path.sep}.vercel${path.sep}project.json`
    );
    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "pull"').toEqual(0);
  });

  it('ignores a repoRoot outside the checked out project', async () => {
    const cwd = setupUnitFixture('vercel-pull-next');
    const outside = setupTmpDir('outside');
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-pull-next',
      name: 'vercel-pull-next',
    });
    await fs.outputJSON(path.join(cwd, '.vercel', 'project.json'), {
      orgId: 'team_dummy',
      projectId: 'vercel-pull-next',
      repoRoot: outside,
    });
    client.cwd = cwd;
    client.setArgv('pull', '--yes');

    const exitCode = await pull(client);

    expect(exitCode).toEqual(0);
    expect(fs.existsSync(path.join(cwd, '.vercel', 'project.json'))).toBe(true);
    expect(fs.existsSync(path.join(outside, '.vercel'))).toBe(false);
  });

  it('should track --yes', async () => {
    const cwd = setupUnitFixture('vercel-pull-next');
    useUser();
    const teams = useTeams('team_dummy');
    assert(Array.isArray(teams));
    useProject({
      ...defaultProject,
      id: 'vercel-pull-next',
      name: 'vercel-pull-next',
    });
    client.setArgv('pull', '--yes', cwd);
    const exitCodePromise = pull(client);

    await expect(exitCodePromise).resolves.toEqual(0);

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'argument:projectPath',
        value: '[REDACTED]',
      },
      {
        key: 'flag:yes',
        value: 'TRUE',
      },
    ]);
  });

  it('should track --environment', async () => {
    const cwd = setupUnitFixture('vercel-pull-next');
    useUser();
    const teams = useTeams('team_dummy');
    assert(Array.isArray(teams));
    useProject({
      ...defaultProject,
      id: 'vercel-pull-next',
      name: 'vercel-pull-next',
    });
    client.setArgv('pull', '--yes', '--environment=preview', cwd);
    const exitCodePromise = pull(client);

    await expect(exitCodePromise).resolves.toEqual(0);

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'argument:projectPath',
        value: '[REDACTED]',
      },
      {
        key: 'flag:yes',
        value: 'TRUE',
      },
      {
        key: 'option:environment',
        value: 'preview',
      },
    ]);
  });

  it('should track custom --prod', async () => {
    const cwd = setupUnitFixture('vercel-pull-next');
    useUser();
    const teams = useTeams('team_dummy');
    assert(Array.isArray(teams));
    useProject({
      ...defaultProject,
      id: 'vercel-pull-next',
      name: 'vercel-pull-next',
    });
    client.setArgv('pull', '--yes', '--prod', cwd);
    const exitCodePromise = pull(client);

    await expect(exitCodePromise).resolves.toEqual(0);

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'argument:projectPath',
        value: '[REDACTED]',
      },
      {
        key: 'flag:yes',
        value: 'TRUE',
      },
      {
        key: 'flag:prod',
        value: 'TRUE',
      },
    ]);
  });

  it('should warn that --prod is deprecated', async () => {
    const cwd = setupUnitFixture('vercel-pull-next');
    useUser();
    const teams = useTeams('team_dummy');
    assert(Array.isArray(teams));
    useProject({
      ...defaultProject,
      id: 'vercel-pull-next',
      name: 'vercel-pull-next',
    });
    client.setArgv('pull', '--yes', '--prod', cwd);

    await expect(pull(client)).resolves.toEqual(0);
    expect(client.stderr.getFullOutput()).toContain(
      '--prod is deprecated. Use --environment production.'
    );
  });

  it('should accept -e for --environment', async () => {
    const cwd = setupUnitFixture('vercel-pull-next');
    useUser();
    const teams = useTeams('team_dummy');
    assert(Array.isArray(teams));
    useProject({
      ...defaultProject,
      id: 'vercel-pull-next',
      name: 'vercel-pull-next',
    });
    client.setArgv('pull', '--yes', '-e', 'production', cwd);

    await expect(pull(client)).resolves.toEqual(0);
    expect(client.stderr.getFullOutput()).toContain(
      'Downloading `production` environment variables'
    );
    expect(client.stderr.getFullOutput()).not.toContain('deprecated');
  });

  it('should track --git-branch', async () => {
    const cwd = setupUnitFixture('vercel-pull-next');
    useUser();
    const teams = useTeams('team_dummy');
    assert(Array.isArray(teams));
    useProject({
      ...defaultProject,
      id: 'vercel-pull-next',
      name: 'vercel-pull-next',
    });
    client.setArgv('pull', '--yes', '--git-branch=custom', cwd);
    const exitCodePromise = pull(client);

    await expect(exitCodePromise).resolves.toEqual(0);

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'argument:projectPath',
        value: '[REDACTED]',
      },
      {
        key: 'flag:yes',
        value: 'TRUE',
      },
      {
        key: 'option:git-branch',
        value: '[REDACTED]',
      },
    ]);
  });

  describe('--project', () => {
    it('resolves the project via API in an unlinked directory', async () => {
      const cwd = setupUnitFixture('vercel-pull-unlinked');
      useUser();
      const teams = useTeams('team_dummy');
      assert(Array.isArray(teams));
      useProject({
        ...defaultProject,
        id: 'prj_via_flag',
        name: 'project-via-flag',
        accountId: 'team_dummy',
      });

      client.setArgv(
        'pull',
        '--yes',
        '--project=project-via-flag',
        '--environment=production',
        cwd
      );
      const exitCodePromise = pull(client);

      await expect(client.stderr).toOutput(
        'Downloading `production` environment variables for project-via-flag'
      );
      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "pull"').toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'argument:projectPath',
          value: '[REDACTED]',
        },
        {
          key: 'flag:yes',
          value: 'TRUE',
        },
        {
          key: 'option:environment',
          value: 'production',
        },
        {
          key: 'option:project',
          value: '[REDACTED]',
        },
      ]);
    });

    it('fails fast with a clean error when --project does not resolve', async () => {
      const cwd = setupUnitFixture('vercel-pull-unlinked');
      useUser();
      useTeams('team_dummy');
      useUnknownProject();

      client.setArgv('pull', '--yes', '--project=does-not-exist', cwd);
      const exitCodePromise = pull(client);

      await expect(client.stderr).toOutput(
        'Project "does-not-exist" was not found'
      );
      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "pull"').toEqual(1);
    });
  });
});
