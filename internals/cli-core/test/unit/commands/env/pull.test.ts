import { describe, expect, it, vi } from 'vitest';
import fs from 'fs-extra';
import { open } from 'fs/promises';
import path from 'path';
import { parse } from 'dotenv';
import env from '../../../../src/commands/env';
import pull, { envPullCommandLogic } from '../../../../src/commands/env/pull';
import { getAcrValuesFromWWWAuthenticate } from '../../../../src/util/challenge-recovery';
import { symlinkCheckPaths } from '../../../../src/util/fs';
import {
  setupTmpDir,
  setupUnitFixture,
} from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import {
  defaultProject,
  envs,
  useProject,
  useUnknownProject,
} from '../../../mocks/project';
import { useTeams, type Team } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { performDeviceCodeFlow } from '../../../../src/commands/login/future';
import { VERCEL_OIDC_TOKEN } from '../../../../src/util/env/constants';
import { EnvFileSymlinkError } from '../../../../src/util/errors-ts';
import humanizePath from '../../../../src/util/humanize-path';
import chars from '../../../../src/util/output/chars';
import {
  peekCliError,
  takeCliError,
} from '../../../../src/util/telemetry/cli-error';
import stripAnsi from 'strip-ansi';

vi.mock('../../../../src/commands/login/future', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../src/commands/login/future')
  >()),
  performDeviceCodeFlow: vi.fn(),
}));

// `open` passes through, except in the test that makes the env file write fail.
vi.mock('fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  return { ...actual, open: vi.fn(actual.open) };
});

const PULL_CONTEXT_PREFIX = '# vercel-env-pull: ';

/** The context that a pull recorded in an env file. */
function readPullContext(contents: string): Record<string, string> | undefined {
  const line = contents
    .split(/\r?\n/)
    .find(line => line.startsWith(PULL_CONTEXT_PREFIX));
  return line ? JSON.parse(line.slice(PULL_CONTEXT_PREFIX.length)) : undefined;
}

describe('getAcrValuesFromWWWAuthenticate', () => {
  it.each([
    [undefined, undefined],
    ['', undefined],
    ['Basic realm="Vercel"', undefined],
    ['Bearer error="insufficient_user_authentication"', undefined],
    [
      'Bearer error="insufficient_user_authentication", acr_values="urn:vercel:loa:sudo"',
      'urn:vercel:loa:sudo',
    ],
    [
      'Bearer error="insufficient_user_authentication", acr_values="foo bar"',
      'foo bar',
    ],
    [
      'Bearer error="insufficient_user_authentication", acr_values=urn:vercel:loa:sudo',
      'urn:vercel:loa:sudo',
    ],
    [
      'Digest realm="api", Bearer error="insufficient_user_authentication", acr_values="urn:vercel:loa:sudo"',
      'urn:vercel:loa:sudo',
    ],
    ['Bearer acr_values="urn:vercel:loa:\\"sudo\\""', 'urn:vercel:loa:"sudo"'],
    [
      'Bearer acr_values="urn:first", error="insufficient_user_authentication", acr_values="urn:second"',
      'urn:first',
    ],
    ['Bearer error="insufficient_user_authentication", acr_values=""', ''],
  ])('parses %s as %s', (header, expected) => {
    expect(getAcrValuesFromWWWAuthenticate(header)).toBe(expected);
  });
});

describe('env pull', () => {
  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'env';
      const subcommand = 'pull';

      client.setArgv(command, subcommand, '--help');
      const exitCodePromise = env(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: `${command}:${subcommand}`,
        },
      ]);
    });
  });

  it('pulls variables from the project selected by --project', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-env-pull',
      name: 'vercel-env-pull',
      accountId: 'team_dummy',
    });
    client.cwd = setupTmpDir();
    client.config.currentTeam = 'team_dummy';
    client.setArgv(
      'env',
      'pull',
      '.env.test',
      '--yes',
      '--project',
      'vercel-env-pull'
    );

    await expect(env(client)).resolves.toEqual(0);
  });

  it.each([
    403, 404,
  ])('uses the team ID in deployment lookup errors without an owner lookup (%s)', async status => {
    client.cwd = setupTmpDir();
    client.config.currentTeam = 'team_dummy';
    const requests: string[] = [];
    client.scenario.get('*', (req, _res, next) => {
      requests.push(req.path);
      next?.();
    });
    client.scenario.get('/v9/projects/prj_scoped', (_req, res) => {
      res.json({
        ...defaultProject,
        id: 'prj_scoped',
        accountId: 'team_dummy',
      });
    });
    client.scenario.get('/v13/deployments/dpl_denied', (_req, res) => {
      res.status(status).json({ error: { message: 'Deployment unavailable' } });
    });
    const envPath = path.join(client.cwd, '.env.local');
    await fs.writeFile(envPath, 'EXISTING=value\n');
    client.setArgv(
      'env',
      'pull',
      '--deployment',
      'dpl_denied',
      '--project',
      'prj_scoped',
      '--yes'
    );

    await expect(env(client)).rejects.toThrow(/dpl_denied.*team_dummy/);
    expect(requests).toEqual([
      '/v9/projects/prj_scoped',
      '/v13/deployments/dpl_denied',
    ]);
    expect(await fs.readFile(envPath, 'utf8')).toBe('EXISTING=value\n');
  });

  it('rejects --project when --deployment belongs to another project', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-env-pull',
      name: 'vercel-env-pull',
      accountId: 'team_dummy',
    });
    client.scenario.get('/v13/deployments/dpl_other', (_req, res) => {
      res.json({ id: 'dpl_other', projectId: 'other-project' });
    });
    client.cwd = setupTmpDir();
    client.config.currentTeam = 'team_dummy';
    client.setArgv(
      'env',
      'pull',
      '--deployment',
      'dpl_other',
      '--project',
      'vercel-env-pull',
      '--yes'
    );

    await expect(env(client)).resolves.toEqual(1);
    await expect(client.stderr).toOutput(
      'does not belong to project vercel-env-pull'
    );
  });

  it('accepts --project when --deployment belongs to the selected project', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-env-pull',
      name: 'vercel-env-pull',
      accountId: 'team_dummy',
    });
    client.scenario.get('/v13/deployments/dpl_same', (_req, res) => {
      res.json({ id: 'dpl_same', projectId: 'vercel-env-pull' });
    });
    client.scenario.get('/v3/env/pull/dpl_same', (_req, res) => {
      res.json({ env: {}, buildEnv: { DEPLOYMENT_VAR: 'value' } });
    });
    client.cwd = setupTmpDir();
    client.config.currentTeam = 'team_dummy';
    client.setArgv(
      'env',
      'pull',
      '.env.test',
      '--deployment',
      'dpl_same',
      '--project',
      'vercel-env-pull',
      '--yes'
    );

    await expect(env(client)).resolves.toEqual(0);
  });

  describe('deployment option', () => {
    function useDeploymentEnv() {
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'vercel-env-pull',
        name: 'vercel-env-pull',
        accountId: 'team_dummy',
      });
      client.scenario.get('/v13/deployments/dpl_same', (_req, res) => {
        res.json({ id: 'dpl_same', projectId: 'vercel-env-pull' });
      });
      client.scenario.get('/v3/env/pull/dpl_same', (_req, res) => {
        res.json({ env: {}, buildEnv: { DEPLOYMENT_VAR: 'value' } });
      });
      client.cwd = setupTmpDir();
      client.config.currentTeam = 'team_dummy';
    }

    function optionEvents() {
      return client.telemetryEventStore.readonlyEvents
        .map(event => event.key)
        .filter(key => key === 'option:deployment' || key === 'option:id');
    }

    it('pulls the deployment variables with --deployment', async () => {
      useDeploymentEnv();
      client.setArgv(
        'env',
        'pull',
        '.env.test',
        '--deployment',
        'dpl_same',
        '--project',
        'vercel-env-pull',
        '--yes'
      );

      await expect(env(client)).resolves.toEqual(0);
      const content = await fs.readFile(
        path.join(client.cwd, '.env.test'),
        'utf8'
      );
      expect(content).toContain('DEPLOYMENT_VAR="value"');
      expect(client.stderr.getFullOutput()).not.toContain('deprecated');
      expect(optionEvents()).toEqual(['option:deployment']);
    });

    it('still accepts the deprecated --id with a warning', async () => {
      useDeploymentEnv();
      client.setArgv(
        'env',
        'pull',
        '.env.test',
        '--id',
        'dpl_same',
        '--project',
        'vercel-env-pull',
        '--yes'
      );

      await expect(env(client)).resolves.toEqual(0);
      const content = await fs.readFile(
        path.join(client.cwd, '.env.test'),
        'utf8'
      );
      expect(content).toContain('DEPLOYMENT_VAR="value"');
      expect(client.stderr.getFullOutput()).toContain(
        '! --id is deprecated. Use --deployment.'
      );
      expect(optionEvents()).toEqual(['option:id']);
    });

    it('rejects --deployment with --id before any request', async () => {
      useDeploymentEnv();
      const fetch = vi.spyOn(client, 'fetch');
      client.setArgv(
        'env',
        'pull',
        '.env.test',
        '--deployment',
        'dpl_same',
        '--id',
        'dpl_same',
        '--yes'
      );

      await expect(env(client)).resolves.toEqual(2);
      expect(client.stderr.getFullOutput()).toContain(
        "Can't use --deployment with --id."
      );
      expect(fetch).not.toHaveBeenCalled();
      expect(fs.existsSync(path.join(client.cwd, '.env.test'))).toBe(false);
      fetch.mockRestore();
    });

    it('rejects an empty --deployment before any request', async () => {
      useDeploymentEnv();
      const fetch = vi.spyOn(client, 'fetch');
      client.setArgv('env', 'pull', '.env.test', '--deployment=', '--yes');

      await expect(env(client)).resolves.toEqual(2);
      expect(client.stderr.getFullOutput()).toContain(
        "--deployment can't be empty."
      );
      expect(fetch).not.toHaveBeenCalled();
      fetch.mockRestore();
    });

    it('writes a JSON error for --deployment with --id in non-interactive mode', async () => {
      useDeploymentEnv();
      client.nonInteractive = true;
      client.setArgv(
        'env',
        'pull',
        '--deployment',
        'dpl_same',
        '--id',
        'dpl_same'
      );

      await expect(env(client)).resolves.toEqual(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
        message: "Can't use --deployment with --id.",
      });
    });

    it('suggests --deployment when --id was used in an unlinked directory', async () => {
      useUser();
      client.cwd = setupTmpDir();
      client.nonInteractive = true;
      vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
      client.setArgv('env', 'pull', '--id', 'dpl_same', '--yes');

      await env(client);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.reason).toBe('not_linked');
      const commands: string[] = payload.next.map(
        (next: { command: string }) => next.command
      );
      expect(commands).toContainEqual(
        expect.stringMatching(/^vercel env pull --deployment dpl_same /)
      );
      for (const command of commands) {
        expect(command).not.toMatch(/--id\b/);
      }
      vi.restoreAllMocks();
    });
  });

  it('accepts --project when the deployment response omits projectId', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-env-pull',
      name: 'vercel-env-pull',
      accountId: 'team_dummy',
    });
    client.scenario.get('/v13/deployments/dpl_legacy', (_req, res) => {
      res.json({ id: 'dpl_legacy' });
    });
    client.scenario.get('/v3/env/pull/dpl_legacy', (_req, res) => {
      res.json({ env: {}, buildEnv: { DEPLOYMENT_VAR: 'value' } });
    });
    client.cwd = setupTmpDir();
    client.config.currentTeam = 'team_dummy';
    client.setArgv(
      'env',
      'pull',
      '.env.test',
      '--deployment',
      'dpl_legacy',
      '--project',
      'vercel-env-pull',
      '--yes'
    );

    await expect(env(client)).resolves.toEqual(0);
  });

  it('should handle pulling', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-env-pull',
      name: 'vercel-env-pull',
    });
    const cwd = setupUnitFixture('vercel-env-pull');
    client.cwd = cwd;
    client.setArgv('env', 'pull', '--yes');
    const exitCodePromise = env(client);
    await expect(client.stderr).toOutput(
      'Downloading `development` environment variables for'
    );
    await expect(client.stderr).toOutput(
      'Created         .env.local file and added it to .gitignore'
    );
    expect(client.stderr.getFullOutput()).not.toContain('✅');
    expect(client.stderr.getFullOutput()).not.toMatch(/\[\d+(?:ms|s)\]/);
    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "env"').toEqual(0);

    const rawDevEnv = await fs.readFile(path.join(cwd, '.env.local'));
    const gitignore = await fs.readFile(path.join(cwd, '.gitignore'), 'utf8');

    // check for development env value
    const devFileHasDevEnv = rawDevEnv.toString().includes('SPECIAL_FLAG');
    expect(devFileHasDevEnv).toBeTruthy();
    expect(gitignore.replaceAll('\r\n', '\n')).toBe(
      '.next\nyarn.lock\n!.vercel\n.env*\n'
    );

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: `subcommand:pull`,
        value: 'pull',
      },
      {
        key: `flag:yes`,
        value: 'TRUE',
      },
    ]);
  });

  describe('env file writer', () => {
    // Windows needs a privilege to create a symbolic link, and has no file modes.
    const posixIt = it.skipIf(process.platform === 'win32');
    const refusal = "Can't write .env.local. It's a symbolic link.";

    function setupPull(...argv: string[]) {
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'vercel-env-pull',
        name: 'vercel-env-pull',
      });
      const cwd = setupUnitFixture('vercel-env-pull');
      client.cwd = cwd;
      client.setArgv(...argv);
      return cwd;
    }

    const tempFiles = (cwd: string) =>
      fs.readdirSync(cwd).filter(name => name.includes('.tmp'));

    posixIt(
      'refuses a symbolic link and leaves its target unchanged',
      async () => {
        const cwd = setupPull('env', 'pull', '--yes');
        const target = path.join(cwd, 'target.env');
        await fs.writeFile(target, 'ORIGINAL\n');
        fs.symlinkSync(target, path.join(cwd, '.env.local'));
        takeCliError();

        await expect(env(client)).resolves.toEqual(1);

        expect(peekCliError()).toMatchObject({ code: 'env_file_symlink' });
        const stderr = stripAnsi(client.stderr.getFullOutput());
        expect(stderr).toContain(
          [
            `✗ ${refusal}`,
            `  File            ${humanizePath(path.join(cwd, '.env.local'))}`,
            '',
            '  Replace the symbolic link with a regular file, then run:',
            '    vercel env pull --yes',
            '  Or pull to a different file:',
            '    vercel env pull <FILE>',
            '',
          ].join('\n')
        );
        expect(stderr).not.toContain('Downloading');
        expect(stderr).not.toContain('unexpected error');
        expect(await fs.readFile(target, 'utf8')).toBe('ORIGINAL\n');
        expect(
          fs.lstatSync(path.join(cwd, '.env.local')).isSymbolicLink()
        ).toBe(true);
      }
    );

    posixIt('refuses a symbolic link that has no target', async () => {
      const cwd = setupPull('env', 'pull', '--yes');
      const target = path.join(cwd, 'missing.env');
      fs.symlinkSync(target, path.join(cwd, '.env.local'));

      await expect(env(client)).resolves.toEqual(1);

      expect(stripAnsi(client.stderr.getFullOutput())).toContain(refusal);
      expect(fs.existsSync(target)).toBe(false);
    });

    posixIt(
      'keeps the file and the options in the recovery commands',
      async () => {
        const cwd = setupPull('env', 'pull');
        client.setArgv(
          'env',
          'pull',
          '.env.prev',
          '-e',
          'preview',
          '--git-branch',
          'feat/my branch',
          '-y',
          '--cwd',
          cwd
        );
        fs.symlinkSync(
          path.join(cwd, 'target.env'),
          path.join(cwd, '.env.prev')
        );

        await expect(env(client)).resolves.toEqual(1);

        const stderr = stripAnsi(client.stderr.getFullOutput());
        expect(stderr).toContain(
          "Can't write .env.prev. It's a symbolic link."
        );
        // The same pull: values in quotes, and the global `--cwd` kept.
        expect(stderr).toContain(
          `    vercel env pull .env.prev --environment preview --git-branch 'feat/my branch' --yes --cwd ${cwd}\n`
        );
        // `--yes` is consent for the file that the user named, not for another file.
        expect(stderr).toContain(
          `    vercel env pull <FILE> --environment preview --git-branch 'feat/my branch' --cwd ${cwd}\n`
        );
      }
    );

    posixIt(
      'writes an action_required document in non-interactive mode',
      async () => {
        const cwd = setupPull(
          'env',
          'pull',
          '--environment',
          'preview',
          '--yes'
        );
        client.nonInteractive = true;
        fs.symlinkSync(
          path.join(cwd, 'target.env'),
          path.join(cwd, '.env.local')
        );

        await expect(env(client)).resolves.toEqual(1);

        const payload = JSON.parse(client.stdout.getFullOutput());
        expect(payload).toMatchObject({
          status: 'action_required',
          reason: 'env_file_symlink',
          message: refusal,
          next: [
            {
              command: 'vercel env pull --environment preview --yes',
              argv: [
                'vercel',
                'env',
                'pull',
                '--environment',
                'preview',
                '--yes',
              ],
              when: 'After the symbolic link is replaced with a regular file',
            },
            {
              command: 'vercel env pull <FILE> --environment preview',
              argv: [
                'vercel',
                'env',
                'pull',
                '<FILE>',
                '--environment',
                'preview',
              ],
              when: 'To pull to a different file. Replace <FILE> with its path',
            },
          ],
          data: { path: path.join(cwd, '.env.local') },
        });
        expect(stripAnsi(client.stderr.getFullOutput())).not.toContain(refusal);
      }
    );

    posixIt(
      'throws the refusal to a command that runs the pull after its own work',
      async () => {
        const cwd = setupPull('integration', 'add', 'acme');
        client.nonInteractive = true;
        fs.symlinkSync(
          path.join(cwd, 'target.env'),
          path.join(cwd, '.env.local')
        );

        const error = await pull(
          client,
          ['--yes'],
          'vercel-cli:integration:add'
        ).catch((err: unknown) => err);

        expect(error).toBeInstanceOf(EnvFileSymlinkError);
        expect((error as EnvFileSymlinkError).meta).toEqual({
          file: '.env.local',
          path: path.join(cwd, '.env.local'),
          kind: 'file',
        });
        // The caller prints one warning. This function prints nothing.
        expect(client.stdout.getFullOutput()).toBe('');
        expect(stripAnsi(client.stderr.getFullOutput())).not.toContain(refusal);
      }
    );

    posixIt('creates the env file with owner-only permissions', async () => {
      const cwd = setupPull('env', 'pull', '--yes');

      await expect(env(client)).resolves.toEqual(0);

      const mode = fs.statSync(path.join(cwd, '.env.local')).mode & 0o777;
      expect(mode.toString(8)).toBe('600');
      expect(tempFiles(cwd)).toEqual([]);
    });

    posixIt(
      'replaces an existing env file with an owner-only file',
      async () => {
        const cwd = setupPull('env', 'pull', '--yes');
        const file = path.join(cwd, '.env.local');
        await fs.writeFile(file, '# Created by Vercel CLI\nOLD="1"\n');
        await fs.chmod(file, 0o644);

        await expect(env(client)).resolves.toEqual(0);

        expect((fs.statSync(file).mode & 0o777).toString(8)).toBe('600');
        expect(await fs.readFile(file, 'utf8')).toContain('SPECIAL_FLAG');
        expect(tempFiles(cwd)).toEqual([]);
      }
    );

    it.each([
      ['.env.local', /^\.env\.[0-9a-f]{12}\.tmp\.local$/],
      ['.env', /^\.env\.[0-9a-f]{12}\.tmp$/],
    ])('removes the temporary file of %s when the write fails', async (name, tempName) => {
      const cwd = setupPull('env', 'pull', name, '--yes');
      const actual =
        await vi.importActual<typeof import('fs/promises')>('fs/promises');
      let tempPath: string | undefined;
      vi.mocked(open).mockImplementation(async (file, flags, mode) => {
        const handle = await actual.open(file, flags, mode);
        if (path.basename(String(file)).includes('.tmp')) {
          tempPath = String(file);
          vi.spyOn(handle, 'sync').mockRejectedValueOnce(
            new Error('ENOSPC: no space left on device')
          );
        }
        return handle;
      });

      try {
        await expect(env(client)).rejects.toThrow('ENOSPC');
      } finally {
        vi.mocked(open).mockImplementation(actual.open);
      }

      expect(tempPath).toBeDefined();
      // The name keeps the extension, so `.env*.local` ignore rules match it.
      expect(path.basename(tempPath!)).toMatch(tempName);
      expect(path.dirname(tempPath!)).toBe(cwd);
      expect(fs.existsSync(tempPath!)).toBe(false);
      expect(fs.existsSync(path.join(cwd, name))).toBe(false);
    });
  });

  it.skipIf(process.platform === 'win32')(
    'refuses to write env files through a symlinked directory',
    async () => {
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'vercel-env-pull',
        name: 'vercel-env-pull',
        accountId: 'team_dummy',
      });
      const cwd = setupTmpDir();
      const outside = setupTmpDir();
      await fs.symlink(outside, path.join(cwd, 'conf'));
      client.cwd = cwd;
      client.config.currentTeam = 'team_dummy';
      client.setArgv(
        'env',
        'pull',
        'conf/.env.local',
        '--yes',
        '--project',
        'vercel-env-pull'
      );

      await expect(env(client)).resolves.toEqual(1);

      expect(stripAnsi(client.stderr.getFullOutput())).toContain(
        [
          "✗ Can't write conf/.env.local. A directory in its path is a symbolic link.",
          `  Directory       ${humanizePath(path.join(cwd, 'conf'))}`,
          '',
          '  Replace the symbolic link with a directory, then run:',
          '    vercel env pull conf/.env.local --project vercel-env-pull --yes',
          '  Or pull to a different file:',
          '    vercel env pull <FILE> --project vercel-env-pull',
          '',
        ].join('\n')
      );

      expect(await fs.pathExists(path.join(outside, '.env.local'))).toEqual(
        false
      );
    }
  );

  it.skipIf(process.platform === 'win32')(
    'refuses a destination outside cwd whose parent is a symlink',
    async () => {
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'vercel-env-pull',
        name: 'vercel-env-pull',
        accountId: 'team_dummy',
      });
      const root = setupTmpDir();
      const cwd = path.join(root, 'project');
      const outside = setupTmpDir();
      await fs.mkdir(cwd);
      await fs.symlink(outside, path.join(root, 'link'));
      client.cwd = cwd;
      client.config.currentTeam = 'team_dummy';
      client.setArgv(
        'env',
        'pull',
        '../link/.env.local',
        '--yes',
        '--project',
        'vercel-env-pull'
      );

      await expect(env(client)).resolves.toEqual(1);

      expect(stripAnsi(client.stderr.getFullOutput())).toContain(
        "Can't write ../link/.env.local. A directory in its path is a symbolic link."
      );

      expect(await fs.pathExists(path.join(outside, '.env.local'))).toEqual(
        false
      );
    }
  );

  it.skipIf(process.platform === 'win32')(
    'writes a destination outside cwd through real directories',
    async () => {
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'vercel-env-pull',
        name: 'vercel-env-pull',
        accountId: 'team_dummy',
      });
      const root = setupTmpDir();
      const cwd = path.join(root, 'project');
      await fs.mkdir(cwd);
      client.cwd = cwd;
      client.config.currentTeam = 'team_dummy';
      client.setArgv(
        'env',
        'pull',
        '../shared/nested/.env.local',
        '--yes',
        '--project',
        'vercel-env-pull'
      );

      await expect(env(client)).resolves.toEqual(0);

      expect(
        await fs.pathExists(path.join(root, 'shared/nested/.env.local'))
      ).toEqual(true);
    }
  );

  it.skipIf(process.platform === 'win32')(
    'writes an absolute destination below /tmp from a cwd outside it',
    async () => {
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'vercel-env-pull',
        name: 'vercel-env-pull',
        accountId: 'team_dummy',
      });
      const destination = await fs.mkdtemp('/tmp/vercel-env-pull-');
      try {
        client.cwd = setupTmpDir();
        client.config.currentTeam = 'team_dummy';
        client.setArgv(
          'env',
          'pull',
          path.join(destination, '.env.local'),
          '--yes',
          '--project',
          'vercel-env-pull'
        );

        await expect(env(client)).resolves.toEqual(0);

        expect(
          await fs.pathExists(path.join(destination, '.env.local'))
        ).toEqual(true);
      } finally {
        await fs.remove(destination);
      }
    }
  );

  it.skipIf(process.platform === 'win32')(
    'refuses an absolute destination below /tmp through a symlinked directory',
    async () => {
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'vercel-env-pull',
        name: 'vercel-env-pull',
        accountId: 'team_dummy',
      });
      const destination = await fs.mkdtemp('/tmp/vercel-env-pull-');
      const outside = setupTmpDir();
      try {
        await fs.symlink(outside, path.join(destination, 'link'));
        client.cwd = setupTmpDir();
        client.config.currentTeam = 'team_dummy';
        client.setArgv(
          'env',
          'pull',
          path.join(destination, 'link', '.env.local'),
          '--yes',
          '--project',
          'vercel-env-pull'
        );

        await expect(env(client)).resolves.toEqual(1);

        expect(stripAnsi(client.stderr.getFullOutput())).toContain(
          'A directory in its path is a symbolic link.'
        );
        expect(await fs.pathExists(path.join(outside, '.env.local'))).toEqual(
          false
        );
      } finally {
        await fs.remove(destination);
      }
    }
  );

  it.skipIf(process.platform === 'win32')(
    'writes an action_required document for a symlinked directory in non-interactive mode',
    async () => {
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'vercel-env-pull',
        name: 'vercel-env-pull',
      });
      const cwd = setupUnitFixture('vercel-env-pull');
      const outside = setupTmpDir();
      await fs.symlink(outside, path.join(cwd, 'conf'));
      client.cwd = cwd;
      client.nonInteractive = true;
      client.setArgv('env', 'pull', 'conf/.env.local', '--yes');

      await expect(env(client)).resolves.toEqual(1);

      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'action_required',
        reason: 'env_file_symlink',
        message:
          "Can't write conf/.env.local. A directory in its path is a symbolic link.",
        next: [
          { when: 'After the symbolic link is replaced with a directory' },
          { when: 'To pull to a different file. Replace <FILE> with its path' },
        ],
        // The path of the symbolic link, not of the env file.
        data: { path: path.join(cwd, 'conf'), kind: 'directory' },
      });
      expect(fs.readdirSync(outside)).toEqual([]);
    }
  );

  it('refuses a destination that is not a regular file', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-env-pull',
      name: 'vercel-env-pull',
    });
    const cwd = setupUnitFixture('vercel-env-pull');
    fs.mkdirSync(path.join(cwd, '.env.local'));
    client.cwd = cwd;
    client.setArgv('env', 'pull', '--yes');

    await expect(env(client)).resolves.toEqual(1);

    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toContain(
      [
        // This test also runs on Windows, where the glyph is `x`.
        `${chars.fatal} Can't write ${humanizePath(path.join(cwd, '.env.local'))}. It's not a regular file.`,
        '',
        '  Replace it with a regular file, then run:',
        '    vercel env pull --yes',
        '  Or pull to a different file:',
        '    vercel env pull <FILE>',
        '',
      ].join('\n')
    );
    expect(stderr).not.toContain('Downloading');
    expect(stderr).not.toContain('unexpected error');
    expect(fs.readdirSync(path.join(cwd, '.env.local'))).toEqual([]);
  });

  it('writes an unsafe_write_path document in non-interactive mode', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-env-pull',
      name: 'vercel-env-pull',
    });
    const cwd = setupUnitFixture('vercel-env-pull');
    // A file where the path needs a directory.
    fs.writeFileSync(path.join(cwd, 'conf'), '');
    client.cwd = cwd;
    client.nonInteractive = true;
    client.setArgv('env', 'pull', 'conf/.env.local', '--yes');

    await expect(env(client)).resolves.toEqual(1);

    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'action_required',
      reason: 'unsafe_write_path',
      message: `Can't write ${humanizePath(path.join(cwd, 'conf', '.env.local'))}. ${humanizePath(path.join(cwd, 'conf'))} is not a directory.`,
      next: [
        { when: 'After it is replaced with a directory' },
        { when: 'To pull to a different file. Replace <FILE> with its path' },
      ],
      data: { path: path.join(cwd, 'conf'), problem: 'not_directory' },
    });
  });

  it.skipIf(process.platform === 'win32')(
    'starts the check at the working directory for a directory that the CLI built',
    async () => {
      // `vercel pull` gives this function a directory below the working
      // directory. A symbolic link on the way to it is checkout content.
      const cwd = setupTmpDir();
      const outside = setupTmpDir();
      await fs.symlink(outside, path.join(cwd, 'apps'));
      await fs.mkdirp(path.join(outside, 'web'));
      client.cwd = cwd;

      const error = await envPullCommandLogic(
        client,
        '.env.local',
        true,
        'development',
        {
          status: 'linked',
          org: { id: 'team_dummy', slug: 'dummy', type: 'team' },
          project: { ...defaultProject, id: 'vercel-env-pull' },
        },
        undefined,
        path.join(cwd, 'apps', 'web'),
        'vercel-cli:pull'
      ).catch((err: unknown) => err);

      // The refusal comes before a request: this test has no API mock.
      expect(error).toBeInstanceOf(EnvFileSymlinkError);
      expect((error as EnvFileSymlinkError).meta).toEqual({
        file: '.env.local',
        path: path.join(cwd, 'apps'),
        kind: 'directory',
      });
      expect(fs.readdirSync(path.join(outside, 'web'))).toEqual([]);
    }
  );

  it('writes only OIDC for link-origin pulls', async () => {
    const project = {
      ...defaultProject,
      id: 'vercel-env-pull',
      name: 'vercel-env-pull',
    };
    let pullCount = 0;

    useUser();
    useTeams('team_dummy');
    client.scenario.get(
      `/v3/env/pull/${project.id}/:target?/:gitBranch?`,
      (_req, res) => {
        pullCount += 1;
        res.json({
          env: {
            SPECIAL_FLAG: 'remote-value',
            [VERCEL_OIDC_TOKEN]: `fresh-token-${pullCount}`,
          },
        });
      }
    );
    useProject(project);
    const cwd = setupUnitFixture('vercel-env-pull');
    client.cwd = cwd;

    await expect(
      pull(client, ['--yes'], 'vercel-cli:link', { oidcTokenOnly: true })
    ).resolves.toEqual(0);

    let contents = await fs.readFile(path.join(cwd, '.env.local'), 'utf8');
    expect(contents).toBe(
      '# Created by Vercel CLI\nVERCEL_OIDC_TOKEN="fresh-token-1"\n'
    );
    expect(contents).not.toContain('SPECIAL_FLAG');

    await expect(
      pull(client, ['--yes'], 'vercel-cli:link', { oidcTokenOnly: true })
    ).resolves.toEqual(0);

    contents = await fs.readFile(path.join(cwd, '.env.local'), 'utf8');
    expect(contents).toBe(
      '# Created by Vercel CLI\nVERCEL_OIDC_TOKEN="fresh-token-2"\n'
    );
    expect(contents.match(/^VERCEL_OIDC_TOKEN=/gm)).toHaveLength(1);
  });

  // `vercel link` prints the symbolic link warning from this error. An exit
  // code only gives the "rerun the link command" advice, which fails again.
  it('throws the refusal for a symlinked .env.local in the OIDC refresh', async () => {
    const project = {
      ...defaultProject,
      id: 'vercel-env-pull',
      name: 'vercel-env-pull',
    };
    useUser();
    useTeams('team_dummy');
    useProject(project);

    const cwd = setupUnitFixture('vercel-env-pull');
    const outside = setupTmpDir('outside-env');
    const target = path.join(outside, 'target.env');
    await fs.outputFile(target, 'untouched', 'utf8');
    await fs.symlink(target, path.join(cwd, '.env.local'));
    client.cwd = cwd;

    await expect(
      pull(client, ['--yes'], 'vercel-cli:link', { oidcTokenOnly: true })
    ).rejects.toBeInstanceOf(EnvFileSymlinkError);

    expect(await fs.readFile(target, 'utf8')).toBe('untouched');
  });

  it('leaves the target of a symlinked .gitignore unchanged', async () => {
    const project = {
      ...defaultProject,
      id: 'vercel-env-pull',
      name: 'vercel-env-pull',
    };
    useUser();
    useTeams('team_dummy');
    client.scenario.get(
      `/v3/env/pull/${project.id}/:target?/:gitBranch?`,
      (_req, res) => {
        res.json({ env: { [VERCEL_OIDC_TOKEN]: 'fresh-token' } });
      }
    );
    useProject(project);

    const cwd = setupUnitFixture('vercel-env-pull');
    const outside = setupTmpDir('outside-gitignore');
    const target = path.join(outside, 'target.txt');
    await fs.outputFile(target, 'untouched', 'utf8');
    await fs.remove(path.join(cwd, '.gitignore'));
    await fs.symlink(target, path.join(cwd, '.gitignore'));
    client.cwd = cwd;

    await expect(
      pull(client, ['--yes'], 'vercel-cli:link', { oidcTokenOnly: true })
    ).resolves.toEqual(0);

    expect(await fs.readFile(target, 'utf8')).toBe('untouched');
  });

  it('preserves every other entry while refreshing OIDC for link-origin pulls', async () => {
    const project = {
      ...defaultProject,
      id: 'vercel-env-pull',
      name: 'vercel-env-pull',
    };

    useUser();
    useTeams('team_dummy');
    client.scenario.get(
      `/v3/env/pull/${project.id}/:target?/:gitBranch?`,
      (_req, res) => {
        res.json({
          env: {
            SPECIAL_FLAG: 'remote-value',
            [VERCEL_OIDC_TOKEN]: 'fresh-token',
          },
        });
      }
    );
    useProject(project);

    const cwd = setupUnitFixture('vercel-env-pull');
    await fs.writeFile(
      path.join(cwd, '.env.local'),
      'LOCAL_ONLY=value\nSPECIAL_FLAG=local-value\nexport VERCEL_OIDC_TOKEN=stale-token\nTAIL=keep',
      'utf8'
    );
    client.cwd = cwd;

    await expect(
      pull(client, ['--yes'], 'vercel-cli:link', { oidcTokenOnly: true })
    ).resolves.toEqual(0);

    const contents = await fs.readFile(path.join(cwd, '.env.local'), 'utf8');
    expect(contents).toBe(
      'LOCAL_ONLY=value\nSPECIAL_FLAG=local-value\nVERCEL_OIDC_TOKEN="fresh-token"\nTAIL=keep'
    );
    expect(contents).not.toContain('remote-value');
  });

  it('should retry after fresh authentication when sensitive env vars require a challenge', async () => {
    const project = {
      ...defaultProject,
      id: 'vercel-env-pull',
      name: 'vercel-env-pull',
    };
    let pullRequests = 0;

    useUser();
    useTeams('team_dummy');
    client.scenario.get(
      `/v3/env/pull/${project.id}/:target?/:gitBranch?`,
      (_req, res, next) => {
        pullRequests += 1;
        if (pullRequests === 1) {
          res
            .status(403)
            .set(
              'WWW-Authenticate',
              'Bearer error="insufficient_user_authentication", acr_values="urn:vercel:loa:sudo"'
            )
            .json({
              code: 'challenge_required',
              message: 'Challenge required',
            });
          return;
        }
        next?.();
      }
    );
    useProject(project);

    vi.mocked(performDeviceCodeFlow).mockResolvedValueOnce({
      access_token: 'vca_new',
      expires_in: 3600,
      refresh_token: 'vcr_new',
    });

    client.authConfig.refreshToken = 'vcr_old';
    client.cwd = setupUnitFixture('vercel-env-pull');
    client.setArgv('env', 'pull', '--yes');

    const exitCodePromise = env(client);
    await expect(client.stderr).toOutput(
      'Sensitive Environment Variables require fresh authentication.'
    );
    await expect(client.stderr).toOutput(
      'Created         .env.local file and added it to .gitignore'
    );

    await expect(exitCodePromise).resolves.toEqual(0);
    expect(performDeviceCodeFlow).toHaveBeenCalledWith(client, {
      refreshToken: 'vcr_old',
      acrValues: 'urn:vercel:loa:sudo',
      fallbackToLoginOnStepUpFailure: true,
    });
    expect(pullRequests).toBe(2);
    expect(client.authConfig.token).toBe('vca_new');
    expect(client.authConfig.refreshToken).toBe('vcr_new');
  });

  it('should handle pulling from Preview env vars', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-env-pull',
      name: 'vercel-env-pull',
    });
    const cwd = setupUnitFixture('vercel-env-pull');
    client.cwd = cwd;
    client.setArgv('env', 'pull', '--yes', '--environment', 'preview');
    const exitCodePromise = env(client);
    await expect(client.stderr).toOutput(
      'Downloading `preview` environment variables for'
    );
    await expect(client.stderr).toOutput(
      'Created         .env.local file and added it to .gitignore'
    );
    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "env"').toEqual(0);

    // check for Preview env vars
    const rawDevEnv = await fs.readFile(path.join(cwd, '.env.local'), 'utf8');
    expect(rawDevEnv).toContain(
      'REDIS_CONNECTION_STRING="redis://abc123@redis.example.com:6379"'
    );
    expect(rawDevEnv).not.toContain(
      'BRANCH_ENV_VAR="env var for a specific branch"'
    );
  });

  it.each([
    ['visibility-only Secret', { type: 'encrypted', visibility: 'secret' }],
    ['legacy sensitive Secret', { type: 'sensitive' }],
  ] as const)('writes a placeholder for redacted sensitive env vars using a %s record', async (_recordKind, secretShape) => {
    useUser();
    useTeams('team_dummy');
    useProject(
      {
        ...defaultProject,
        id: 'vercel-env-pull',
        name: 'vercel-env-pull',
      },
      [
        ...envs,
        {
          ...secretShape,
          id: 'sens1234sens5678',
          key: 'SENSITIVE_SECRET',
          value: 'server-only-secret-value',
          target: ['production'],
          gitBranch: undefined,
          configurationId: null,
          updatedAt: 1557241361455,
          createdAt: 1557241361455,
        },
        {
          type: 'encrypted',
          id: 'empt1234empt5678',
          key: 'ACTUALLY_EMPTY',
          value: '',
          target: ['production'],
          gitBranch: undefined,
          configurationId: null,
          updatedAt: 1557241361455,
          createdAt: 1557241361455,
        },
      ]
    );
    const cwd = setupUnitFixture('vercel-env-pull');
    client.cwd = cwd;
    client.setArgv('env', 'pull', '--yes', '--environment', 'production');
    const exitCode = await env(client);
    expect(exitCode, 'exit code for "env"').toEqual(0);

    const rawProdEnv = await fs.readFile(path.join(cwd, '.env.local'), 'utf8');
    expect(rawProdEnv).toContain('SENSITIVE_SECRET="[SENSITIVE]"');
    expect(rawProdEnv).not.toContain('SENSITIVE_SECRET=""');
    expect(rawProdEnv).toContain('ACTUALLY_EMPTY=""');
    await expect(client.stderr).toOutput(
      '1 Secret value cannot be pulled from the `production` Environment'
    );
    expect(stripAnsi(client.stderr.getFullOutput())).toContain(
      '! 1 Secret value cannot be pulled'
    );
  });

  it.each([
    ['visibility-only Secret', { type: 'encrypted', visibility: 'secret' }],
    ['legacy sensitive Secret', { type: 'sensitive' }],
  ] as const)('pulls a returned Development value using a %s record', async (_recordKind, secretShape) => {
    useUser();
    useTeams('team_dummy');
    useProject(
      {
        ...defaultProject,
        id: 'vercel-env-pull',
        name: 'vercel-env-pull',
      },
      [
        {
          ...secretShape,
          id: 'devs1234devs5678',
          key: 'RETURNED_DEV_SECRET',
          value: 'development-secret-value',
          target: ['development'],
          gitBranch: undefined,
          configurationId: null,
          updatedAt: 1557241361455,
          createdAt: 1557241361455,
        },
      ],
      { decryptDevelopmentSecrets: true }
    );
    const cwd = setupUnitFixture('vercel-env-pull');
    client.cwd = cwd;
    client.setArgv('env', 'pull', '--yes');

    await expect(env(client)).resolves.toBe(0);

    const rawDevEnv = await fs.readFile(path.join(cwd, '.env.local'), 'utf8');
    expect(rawDevEnv).toContain(
      'RETURNED_DEV_SECRET="development-secret-value"'
    );
    expect(rawDevEnv).not.toContain('[SENSITIVE]');
    expect(stripAnsi(client.stderr.getFullOutput())).not.toContain(
      'not returned by Vercel'
    );
  });

  it.each([
    ['visibility-only Secret', { type: 'encrypted', visibility: 'secret' }],
    ['legacy sensitive Secret', { type: 'sensitive' }],
  ] as const)('uses neutral guidance when a Development %s is not returned', async (_recordKind, secretShape) => {
    useUser();
    useTeams('team_dummy');
    useProject(
      {
        ...defaultProject,
        id: 'vercel-env-pull',
        name: 'vercel-env-pull',
      },
      [
        {
          ...secretShape,
          id: 'devs-empty-secret',
          key: 'UNAVAILABLE_DEV_SECRET',
          value: 'server-only-development-value',
          target: ['development'],
          gitBranch: undefined,
          configurationId: null,
          updatedAt: 1557241361455,
          createdAt: 1557241361455,
        },
      ]
    );
    const cwd = setupUnitFixture('vercel-env-pull');
    client.cwd = cwd;
    client.setArgv('env', 'pull', '--yes');

    await expect(env(client)).resolves.toBe(0);

    const rawDevEnv = await fs.readFile(path.join(cwd, '.env.local'), 'utf8');
    expect(rawDevEnv).toContain('UNAVAILABLE_DEV_SECRET="[SENSITIVE]"');
    expect(stripAnsi(client.stderr.getFullOutput())).toContain(
      '1 Development Secret value was not returned by Vercel'
    );
    expect(stripAnsi(client.stderr.getFullOutput())).not.toContain(
      'Development Secret value cannot be pulled'
    );
  });

  it.each([
    ['visibility-only Secret', { type: 'encrypted', visibility: 'secret' }],
    ['legacy sensitive Secret', { type: 'sensitive' }],
  ] as const)('preserves an existing local value when a %s is redacted', async (_recordKind, secretShape) => {
    useUser();
    useTeams('team_dummy');
    useProject(
      {
        ...defaultProject,
        id: 'vercel-env-pull',
        name: 'vercel-env-pull',
      },
      [
        {
          ...secretShape,
          id: 'sens1234sens5678',
          key: 'SENSITIVE_SECRET',
          value: '',
          target: ['production'],
          gitBranch: undefined,
          configurationId: null,
          updatedAt: 1557241361455,
          createdAt: 1557241361455,
        },
      ]
    );
    const cwd = setupUnitFixture('vercel-env-pull');
    client.cwd = cwd;
    await fs.writeFile(
      path.join(cwd, '.env.local'),
      'SENSITIVE_SECRET="local-only-value"\n'
    );
    client.setArgv('env', 'pull', '--yes', '--environment', 'production');

    await expect(env(client)).resolves.toBe(0);

    const rawProdEnv = await fs.readFile(path.join(cwd, '.env.local'), 'utf8');
    expect(rawProdEnv).toContain('SENSITIVE_SECRET="local-only-value"');
    expect(rawProdEnv).not.toContain('[SENSITIVE]');
    expect(stripAnsi(client.stderr.getFullOutput())).toContain(
      'Kept 1 existing local value'
    );
  });

  it('should handle pulling from specific Git branch', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-env-pull',
      name: 'vercel-env-pull',
    });
    const cwd = setupUnitFixture('vercel-env-pull');
    client.cwd = cwd;
    client.setArgv(
      'env',
      'pull',
      '--yes',
      '--environment',
      'preview',
      '--git-branch',
      'feat/awesome-thing'
    );
    const exitCodePromise = env(client);
    // Full output: "Downloading `preview` environment variables for jqkgv/vercel-env-pull and any overrides for branch feat/awesome-thing"
    // Note: Can't match the full string due to hyperlink ANSI codes around the org/project slug
    await expect(client.stderr).toOutput(
      'vercel-env-pull and any overrides for branch feat/awesome-thing'
    );
    await expect(client.stderr).toOutput(
      'Created         .env.local file and added it to .gitignore'
    );
    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "env"').toEqual(0);

    // check for Preview env vars
    const rawDevEnv = await fs.readFile(path.join(cwd, '.env.local'), 'utf8');
    expect(rawDevEnv).toContain(
      'REDIS_CONNECTION_STRING="redis://abc123@redis.example.com:6379"'
    );
    expect(rawDevEnv).toContain(
      'BRANCH_ENV_VAR="env var for a specific branch"'
    );

    const parsed = parse(rawDevEnv);
    const keys = Object.keys(parsed);
    expect(keys).toHaveLength(3);
    expect(keys[0]).toEqual('ANOTHER');
    expect(keys[1]).toEqual('BRANCH_ENV_VAR');
    expect(keys[2]).toEqual('REDIS_CONNECTION_STRING');

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: `subcommand:pull`,
        value: 'pull',
      },
      {
        key: `flag:yes`,
        value: 'TRUE',
      },
      {
        key: `option:git-branch`,
        value: '[REDACTED]',
      },
      {
        key: 'option:environment',
        value: 'preview',
      },
    ]);
  });

  it('should handle alternate filename', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-env-pull',
      name: 'vercel-env-pull',
    });
    const cwd = setupUnitFixture('vercel-env-pull');
    client.cwd = cwd;
    client.setArgv('env', 'pull', 'other.env', '--yes');
    const exitCodePromise = env(client);
    await expect(client.stderr).toOutput(
      'Downloading `development` environment variables for'
    );
    await expect(client.stderr).toOutput('Created         other.env file');
    await expect(client.stderr).not.toOutput('and added it to .gitignore');
    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "env"').toEqual(0);

    const rawDevEnv = await fs.readFile(path.join(cwd, 'other.env'));

    // check for development env value
    const devFileHasDevEnv = rawDevEnv.toString().includes('SPECIAL_FLAG');
    expect(devFileHasDevEnv).toBeTruthy();

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: `subcommand:pull`,
        value: 'pull',
      },
      {
        key: `argument:filename`,
        value: '[REDACTED]',
      },
      {
        key: `flag:yes`,
        value: 'TRUE',
      },
    ]);
  });

  it('should use given environment', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-env-pull',
      name: 'vercel-env-pull',
    });
    const cwd = setupUnitFixture('vercel-env-pull');
    client.cwd = cwd;
    client.setArgv('env', 'pull', '--environment', 'production');
    const exitCodePromise = env(client);
    await expect(client.stderr).toOutput(
      `Downloading \`production\` environment variables for`
    );
    await expect(client.stderr).toOutput(
      'Created         .env.local file and added it to .gitignore'
    );
    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "env"').toEqual(0);

    const rawProdEnv = await fs.readFile(path.join(cwd, '.env.local'));

    // check for development env value
    const envFileHasEnv = rawProdEnv
      .toString()
      .includes('REDIS_CONNECTION_STRING');
    expect(envFileHasEnv).toBeTruthy();
  });

  it('should expose production system env variables', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-env-pull',
      name: 'vercel-env-pull',
      autoExposeSystemEnvs: true,
    });
    const cwd = setupUnitFixture('vercel-env-pull');
    client.cwd = cwd;
    client.setArgv(
      'env',
      'pull',
      'other.env',
      '--yes',
      '--environment',
      'production'
    );
    const exitCodePromise = env(client);
    await expect(client.stderr).toOutput(
      'Downloading `production` environment variables for'
    );
    await expect(client.stderr).toOutput('Created         other.env file');
    await expect(client.stderr).not.toOutput('and added it to .gitignore');
    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "env"').toEqual(0);

    const rawDevEnv = await fs.readFile(path.join(cwd, 'other.env'));

    const productionFileHasVercelEnv = rawDevEnv
      .toString()
      .includes('VERCEL_ENV="production"');
    expect(productionFileHasVercelEnv).toBeTruthy();
  });

  it('should not expose system env variables in dev', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-env-pull',
      name: 'vercel-env-pull',
      autoExposeSystemEnvs: true,
    });
    const cwd = setupUnitFixture('vercel-env-pull');
    client.cwd = cwd;
    client.setArgv('env', 'pull', 'other.env', '--yes');
    const exitCodePromise = env(client);
    await expect(client.stderr).toOutput(
      'Downloading `development` environment variables for'
    );
    await expect(client.stderr).toOutput('Created         other.env file');
    await expect(client.stderr).not.toOutput('and added it to .gitignore');
    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "env"').toEqual(0);

    const devEnv = (await fs.readFile(path.join(cwd, 'other.env'))).toString();

    const devFileHasVercelEnv = [
      'VERCEL',
      'VERCEL_ENV',
      'VERCEL_URL',
      'VERCEL_REGION',
      'VERCEL_DEPLOYMENT_ID',
    ].some(envVar => devEnv.includes(envVar));
    expect(devFileHasVercelEnv).toBeFalsy();
  });

  it('should show a delta string', async () => {
    const cwd = setupUnitFixture('vercel-env-pull-delta');
    client.cwd = cwd;
    try {
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'env-pull-delta',
        name: 'env-pull-delta',
      });

      client.setArgv('env', 'add', 'NEW_VAR');
      const addPromise = env(client);

      await expect(client.stderr).toOutput('Environment Variable type?');
      client.stdin.write('\x1B[B\n'); // Select Config
      await expect(client.stderr).toOutput('Value?');
      client.stdin.write('testvalue\n');

      await expect(client.stderr).toOutput('Environments?');
      client.stdin.write('\x1B[B'); // Down arrow
      client.stdin.write('\x1B[B');
      client.stdin.write(' ');
      client.stdin.write('\r');

      await expect(addPromise).resolves.toEqual(0);

      client.setArgv('env', 'pull', '--yes');
      const pullPromise = env(client);
      await expect(client.stderr).toOutput(
        'Downloading `development` environment variables for'
      );
      await expect(client.stderr).toOutput(
        '  Changes:\n  + SPECIAL_FLAG (Updated)\n  + NEW_VAR\n\n> Kept TEST (defined locally, not found in the development Environment)'
      );
      await expect(client.stderr).toOutput(
        'Updated         .env.local file and added it to .gitignore'
      );

      await expect(pullPromise).resolves.toEqual(0);

      const rawDevEnv = await fs.readFile(path.join(cwd, '.env.local'));
      expect(rawDevEnv.toString()).toContain('TEST="hi"');
    } finally {
      client.setArgv('env', 'rm', 'NEW_VAR', '--yes');
      await env(client);
    }
  });

  it('should keep variables that only exist locally', async () => {
    const cwd = setupUnitFixture('vercel-env-pull-delta');
    client.cwd = cwd;
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'env-pull-delta',
      name: 'env-pull-delta',
    });

    client.setArgv('env', 'pull', '--yes');
    const pullPromise = env(client);
    await expect(client.stderr).toOutput(
      'Kept TEST (defined locally, not found in the development Environment)'
    );
    await expect(pullPromise).resolves.toEqual(0);

    const rawDevEnv = (
      await fs.readFile(path.join(cwd, '.env.local'))
    ).toString();
    expect(rawDevEnv).toContain('TEST="hi"');
    expect(rawDevEnv).toContain('SPECIAL_FLAG="1"');
  });

  it('keeps a local value in a file this CLI pulled for the same project', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'env-pull-delta',
      name: 'env-pull-delta',
      accountId: 'team_dummy',
    });
    const cwd = setupUnitFixture('vercel-env-pull-delta');
    client.cwd = cwd;

    client.setArgv('env', 'pull', '--yes');
    await expect(env(client)).resolves.toEqual(0);
    await fs.appendFile(path.join(cwd, '.env.local'), 'LOCAL_ONLY="kept"\n');

    client.setArgv('env', 'pull', '--yes');
    const secondPull = env(client);
    await expect(client.stderr).toOutput('Kept LOCAL_ONLY, TEST');

    await expect(secondPull).resolves.toEqual(0);
    const contents = (
      await fs.readFile(path.join(cwd, '.env.local'))
    ).toString();
    expect(contents).toContain('LOCAL_ONLY="kept"');
  });

  it('keeps local values in a file pulled before the context was recorded', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'env-pull-delta',
      name: 'env-pull-delta',
      accountId: 'team_dummy',
    });
    const cwd = setupUnitFixture('vercel-env-pull-delta');
    client.cwd = cwd;
    const envPath = path.join(cwd, '.env.local');

    client.setArgv('env', 'pull', '--yes');
    await expect(env(client)).resolves.toEqual(0);
    // An earlier CLI version wrote no record line.
    const pulled = await fs.readFile(envPath, 'utf8');
    expect(readPullContext(pulled)).toBeDefined();
    await fs.writeFile(
      envPath,
      `${pulled
        .split('\n')
        .filter(line => !line.startsWith(PULL_CONTEXT_PREFIX))
        .join('\n')}LOCAL_ONLY="kept"\n`
    );

    client.setArgv('env', 'pull', '--yes');
    const secondPull = env(client);
    await expect(client.stderr).toOutput('Kept LOCAL_ONLY');

    await expect(secondPull).resolves.toEqual(0);
    const contents = (
      await fs.readFile(path.join(cwd, '.env.local'))
    ).toString();
    expect(contents).toContain('LOCAL_ONLY="kept"');
    expect(readPullContext(contents)).toMatchObject({
      projectId: 'env-pull-delta',
    });
  });

  it('drops values from a file pulled for another project', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'env-pull-delta',
      name: 'env-pull-delta',
      accountId: 'team_dummy',
    });
    const cwd = setupUnitFixture('vercel-env-pull-delta');
    client.cwd = cwd;

    client.setArgv('env', 'pull', '--yes');
    await expect(env(client)).resolves.toEqual(0);
    await fs.appendFile(
      path.join(cwd, '.env.local'),
      'OLD_PROJECT_SECRET="from-a"\n'
    );

    useProject({
      ...defaultProject,
      id: 'env-pull-other',
      name: 'env-pull-other',
      accountId: 'team_dummy',
    });
    client.setArgv('env', 'pull', '--yes', '--project', 'env-pull-other');
    const secondPull = env(client);
    await expect(client.stderr).toOutput(
      'Removed OLD_PROJECT_SECRET, TEST (the file was pulled for a different project, environment, Git branch, or deployment)'
    );

    await expect(secondPull).resolves.toEqual(0);
    const contents = (
      await fs.readFile(path.join(cwd, '.env.local'))
    ).toString();
    expect(contents).not.toContain('OLD_PROJECT_SECRET');
  });

  it('writes the placeholder for a redacted Secret when the file is from another project', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'env-pull-delta',
      name: 'env-pull-delta',
      accountId: 'team_dummy',
    });
    const cwd = setupUnitFixture('vercel-env-pull-delta');
    client.cwd = cwd;
    const envPath = path.join(cwd, '.env.local');

    client.setArgv('env', 'pull', '--yes', '--environment', 'production');
    await expect(env(client)).resolves.toEqual(0);
    // A value of the first project, for a key that is a redacted Secret of
    // the second project.
    await fs.appendFile(envPath, 'SENSITIVE_SECRET="first-project-value"\n');

    useProject(
      {
        ...defaultProject,
        id: 'env-pull-other',
        name: 'env-pull-other',
        accountId: 'team_dummy',
      },
      [
        {
          type: 'sensitive',
          id: 'sens1234sens5678',
          key: 'SENSITIVE_SECRET',
          value: '',
          target: ['production'],
          gitBranch: undefined,
          configurationId: null,
          updatedAt: 1557241361455,
          createdAt: 1557241361455,
        },
      ]
    );
    client.setArgv(
      'env',
      'pull',
      '--yes',
      '--environment',
      'production',
      '--project',
      'env-pull-other'
    );
    await expect(env(client)).resolves.toEqual(0);

    const contents = await fs.readFile(envPath, 'utf8');
    expect(contents).toContain('SENSITIVE_SECRET="[SENSITIVE]"');
    expect(contents).not.toContain('first-project-value');
  });

  it('replaces the env file of `vercel pull` that has no record', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'env-pull-delta',
      name: 'env-pull-delta',
      accountId: 'team_dummy',
    });
    const cwd = setupUnitFixture('vercel-env-pull-delta');
    client.cwd = cwd;
    const file = path.join('.vercel', '.env.development.local');
    // The file as an earlier CLI version wrote it, for some project.
    await fs.outputFile(
      path.join(cwd, file),
      '# Created by Vercel CLI\nOTHER_PROJECT_SECRET="from-another-project"\n'
    );

    client.setArgv('env', 'pull', file, '--yes');
    const pullPromise = env(client);
    await expect(client.stderr).toOutput(
      'Removed OTHER_PROJECT_SECRET (the file has no record of the project it was pulled for)'
    );

    await expect(pullPromise).resolves.toEqual(0);
    expect(await fs.readFile(path.join(cwd, file), 'utf8')).not.toContain(
      'OTHER_PROJECT_SECRET'
    );
  });

  it('removes the values of a --deployment pull on the next pull of the environment', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'env-pull-delta',
      name: 'env-pull-delta',
      accountId: 'team_dummy',
    });
    // No handler for `/v13/deployments/dpl_production`: without `--project`,
    // the pull does not look up the deployment.
    client.scenario.get('/v3/env/pull/dpl_production', (_req, res) => {
      res.json({
        env: {},
        buildEnv: { PRODUCTION_SECRET: 'from-deployment' },
      });
    });
    const cwd = setupUnitFixture('vercel-env-pull-delta');
    client.cwd = cwd;
    const envPath = path.join(cwd, '.env.test');

    client.setArgv(
      'env',
      'pull',
      '.env.test',
      '--deployment',
      'dpl_production',
      '--yes'
    );
    await expect(env(client)).resolves.toEqual(0);
    const deploymentPull = await fs.readFile(envPath, 'utf8');
    expect(deploymentPull).toContain('PRODUCTION_SECRET="from-deployment"');
    expect(readPullContext(deploymentPull)).toMatchObject({
      projectId: 'env-pull-delta',
      deploymentId: 'dpl_production',
    });

    client.setArgv('env', 'pull', '.env.test', '--yes');
    const secondPull = env(client);
    await expect(client.stderr).toOutput(
      'Removed PRODUCTION_SECRET (the file was pulled for a different project, environment, Git branch, or deployment)'
    );

    await expect(secondPull).resolves.toEqual(0);
    const contents = await fs.readFile(envPath, 'utf8');
    expect(contents).not.toContain('PRODUCTION_SECRET');
    expect(readPullContext(contents)).not.toHaveProperty('deploymentId');
  });

  it('removes local values when the pull is for a different environment', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'env-pull-delta',
      name: 'env-pull-delta',
      accountId: 'team_dummy',
    });
    const cwd = setupUnitFixture('vercel-env-pull-delta');
    client.cwd = cwd;
    const envPath = path.join(cwd, '.env.local');

    client.setArgv('env', 'pull', '--yes');
    await expect(env(client)).resolves.toEqual(0);
    await fs.appendFile(envPath, 'DEVELOPMENT_ONLY="from-development"\n');

    client.setArgv('env', 'pull', '--yes', '--environment', 'preview');
    const secondPull = env(client);
    await expect(client.stderr).toOutput(
      'Removed DEVELOPMENT_ONLY, SPECIAL_FLAG, TEST (the file was pulled for a different project, environment, Git branch, or deployment)'
    );

    await expect(secondPull).resolves.toEqual(0);
    const contents = await fs.readFile(envPath, 'utf8');
    expect(contents).not.toContain('DEVELOPMENT_ONLY');
    // A value that the Development pull downloaded.
    expect(contents).not.toContain('SPECIAL_FLAG');
    expect(readPullContext(contents)).toMatchObject({ environment: 'preview' });
  });

  it('records the Git branch as printable ASCII on one line', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'env-pull-delta',
      name: 'env-pull-delta',
      accountId: 'team_dummy',
    });
    const cwd = setupUnitFixture('vercel-env-pull-delta');
    client.cwd = cwd;
    // Some env file parsers start a new line at U+2028.
    const gitBranch = 'feature\u2028INJECTED=1';

    client.setArgv(
      'env',
      'pull',
      '--yes',
      '--environment',
      'preview',
      '--git-branch',
      gitBranch
    );
    await expect(env(client)).resolves.toEqual(0);

    const contents = await fs.readFile(path.join(cwd, '.env.local'), 'utf8');
    const record = contents
      .split('\n')
      .filter(line => line.startsWith(PULL_CONTEXT_PREFIX));
    expect(record).toHaveLength(1);
    expect(record[0]).toMatch(/^[\x20-\x7e]+$/);
    expect(readPullContext(contents)).toMatchObject({ gitBranch });
  });

  it('detects a context change after the env file is converted to CRLF', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'env-pull-delta',
      name: 'env-pull-delta',
      accountId: 'team_dummy',
    });
    const cwd = setupUnitFixture('vercel-env-pull-delta');
    client.cwd = cwd;
    const envPath = path.join(cwd, '.env.local');

    client.setArgv('env', 'pull', '--yes');
    await expect(env(client)).resolves.toEqual(0);
    const pulled = await fs.readFile(envPath, 'utf8');
    await fs.writeFile(
      envPath,
      `${pulled.replace(/\n/g, '\r\n')}OLD_CRLF_SECRET="from-a"\r\n`
    );

    useProject({
      ...defaultProject,
      id: 'env-pull-other',
      name: 'env-pull-other',
      accountId: 'team_dummy',
    });
    client.setArgv('env', 'pull', '--yes', '--project', 'env-pull-other');
    const secondPull = env(client);
    await expect(client.stderr).toOutput(
      'Removed OLD_CRLF_SECRET, TEST (the file was pulled for a different project, environment, Git branch, or deployment)'
    );

    await expect(secondPull).resolves.toEqual(0);
    expect(await fs.readFile(envPath, 'utf8')).not.toContain('OLD_CRLF_SECRET');
  });

  it('detects a context change after the env file header is edited', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'env-pull-delta',
      name: 'env-pull-delta',
      accountId: 'team_dummy',
    });
    const cwd = setupUnitFixture('vercel-env-pull-delta');
    client.cwd = cwd;
    const envPath = path.join(cwd, '.env.local');

    client.setArgv('env', 'pull', '--yes');
    await expect(env(client)).resolves.toEqual(0);
    const pulled = await fs.readFile(envPath, 'utf8');
    await fs.writeFile(
      envPath,
      `${pulled.replace(
        '# Created by Vercel CLI',
        '# Locally edited header'
      )}OLD_HEADER_SECRET="from-a"\n`
    );

    useProject({
      ...defaultProject,
      id: 'env-pull-other',
      name: 'env-pull-other',
      accountId: 'team_dummy',
    });
    client.setArgv('env', 'pull', '--yes', '--project', 'env-pull-other');
    const secondPull = env(client);
    await expect(client.stderr).toOutput(
      'Removed OLD_HEADER_SECRET, TEST (the file was pulled for a different project, environment, Git branch, or deployment)'
    );

    await expect(secondPull).resolves.toEqual(0);
    expect(await fs.readFile(envPath, 'utf8')).not.toContain(
      'OLD_HEADER_SECRET'
    );
  });

  it('should not show a delta string when it fails to read a file', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'env-pull-delta-corrupt',
      name: 'env-pull-delta-corrupt',
    });
    const cwd = setupUnitFixture('vercel-env-pull-delta-corrupt');
    client.cwd = cwd;
    client.setArgv('env', 'pull', '--yes');
    const pullPromise = env(client);
    await expect(client.stderr).toOutput(
      'Updated         .env.local file and added it to .gitignore'
    );
    await expect(pullPromise).resolves.toEqual(0);
  });

  it('should show that no changes were found', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'env-pull-delta-no-changes',
      name: 'env-pull-delta-no-changes',
    });
    client.cwd = setupUnitFixture('vercel-env-pull-delta-no-changes');
    client.setArgv('env', 'pull', '--yes');
    const pullPromise = env(client);
    await expect(client.stderr).toOutput('> No changes found.');
    await expect(client.stderr).toOutput(
      'Updated         .env.local file and added it to .gitignore'
    );
    await expect(pullPromise).resolves.toEqual(0);
  });

  it('should correctly render delta string when env variable has quotes', async () => {
    const cwd = setupUnitFixture('vercel-env-pull-delta-quotes');
    client.cwd = cwd;
    try {
      useUser();
      useTeams('team_dummy');
      useProject(
        {
          ...defaultProject,
          id: 'env-pull-delta-quotes',
          name: 'env-pull-delta-quotes',
        },
        [
          ...envs,
          {
            type: 'encrypted',
            id: '781dt89g8r2h789g',
            key: 'NEW_VAR',
            value: '"testvalue"',
            target: ['development'],
            configurationId: null,
            updatedAt: 1557241361455,
            createdAt: 1557241361455,
          },
        ]
      );

      client.setArgv('env', 'pull', '--yes');
      const pullPromise = env(client);
      await expect(client.stderr).toOutput(
        'Downloading `development` environment variables for'
      );
      await expect(client.stderr).toOutput('No changes found.\n');
      await expect(client.stderr).toOutput(
        'Updated         .env.local file and added it to .gitignore'
      );

      await expect(pullPromise).resolves.toEqual(0);
    } finally {
      client.setArgv('env', 'rm', 'NEW_VAR', '--yes');
      await env(client);
    }
  });

  it('should correctly render delta string when local env variable has quotes', async () => {
    const cwd = setupUnitFixture('vercel-env-pull-delta-quotes');
    client.cwd = cwd;
    try {
      useUser();
      useTeams('team_dummy');
      useProject(
        {
          ...defaultProject,
          id: 'env-pull-delta-quotes',
          name: 'env-pull-delta-quotes',
        },
        [
          ...envs,
          {
            type: 'encrypted',
            id: '781dt89g8r2h789g',
            key: 'NEW_VAR',
            value: 'testvalue',
            target: ['development'],
            configurationId: null,
            updatedAt: 1557241361455,
            createdAt: 1557241361455,
          },
        ]
      );

      client.setArgv('env', 'pull', '.env.testquotes', '--yes');
      const pullPromise = env(client);
      await expect(client.stderr).toOutput(
        'Downloading `development` environment variables for'
      );
      await expect(client.stderr).toOutput('No changes found.\n');
      await expect(client.stderr).toOutput(
        'Updated         .env.testquotes file'
      );

      await expect(pullPromise).resolves.toEqual(0);
    } finally {
      client.setArgv('env', 'rm', 'NEW_VAR', '--yes');
      await env(client);
    }
  });

  describe('values that end with a backslash', () => {
    // Values that come from Vercel.
    const pulledValues = {
      PULLED_TRAILING_BACKSLASH: 'C:\\path\\',
      PULLED_QUOTES: 'say "hi"',
      PULLED_NEWLINE: 'line1\nline2',
    };
    // Values added by hand to the file, as they are written there.
    const handLines = [
      'HAND_TRAILING_BACKSLASH="C:\\dir\\"',
      'HAND_UNQUOTED_BACKSLASH=abc\\',
      'HAND_QUOTES="say \\"hi\\""',
      'HAND_ESCAPED_NEWLINE="line1\\nline2"',
    ];
    // The same values after dotenv reads them.
    const handValues = {
      HAND_TRAILING_BACKSLASH: 'C:\\dir\\',
      HAND_UNQUOTED_BACKSLASH: 'abc\\',
      HAND_ESCAPED_NEWLINE: 'line1\nline2',
    };

    function setup(values: Record<string, string>) {
      useUser();
      useTeams('team_dummy');
      useProject(
        {
          ...defaultProject,
          id: 'env-pull-delta',
          name: 'env-pull-delta',
          accountId: 'team_dummy',
        },
        [
          ...envs,
          ...Object.entries(values).map(([key, value]) => ({
            type: 'encrypted' as const,
            id: `env_${key}`,
            key,
            value,
            target: ['development' as const],
            configurationId: null,
            updatedAt: 1557241361455,
            createdAt: 1557241361455,
          })),
        ]
      );
      const cwd = setupUnitFixture('vercel-env-pull-delta');
      client.cwd = cwd;
      return path.join(cwd, '.env.local');
    }

    it('lists the changes when a pulled value ends with a backslash', async () => {
      const envPath = setup(pulledValues);

      client.setArgv('env', 'pull', '--yes');
      const pullPromise = env(client);
      await expect(client.stderr).toOutput(
        '  Changes:\n  + SPECIAL_FLAG (Updated)\n  + PULLED_NEWLINE\n  + PULLED_QUOTES\n  + PULLED_TRAILING_BACKSLASH\n'
      );
      await expect(pullPromise).resolves.toEqual(0);
      expect(parse(await fs.readFile(envPath, 'utf8'))).toMatchObject(
        pulledValues
      );

      // The file now holds the values, so the next pull compares against
      // them and lists neither as changed.
      const start = client.stderr.getFullOutput().length;
      client.setArgv('env', 'pull', '--yes');
      await expect(env(client)).resolves.toEqual(0);
      const secondOutput = client.stderr.getFullOutput().slice(start);
      expect(secondOutput).not.toContain('PULLED_TRAILING_BACKSLASH');
      expect(secondOutput).not.toContain('PULLED_QUOTES');
      expect(parse(await fs.readFile(envPath, 'utf8'))).toMatchObject(
        pulledValues
      );
    });

    it('keeps a value added by hand that ends with a backslash', async () => {
      const envPath = setup({});
      await fs.appendFile(envPath, `\n${handLines.join('\n')}\n`);

      client.setArgv('env', 'pull', '--yes');
      const pullPromise = env(client);
      await expect(client.stderr).toOutput(
        '  Changes:\n  + SPECIAL_FLAG (Updated)\n'
      );
      await expect(client.stderr).toOutput(
        'Kept HAND_ESCAPED_NEWLINE, HAND_QUOTES, HAND_TRAILING_BACKSLASH, HAND_UNQUOTED_BACKSLASH, TEST'
      );
      await expect(pullPromise).resolves.toEqual(0);

      const contents = await fs.readFile(envPath, 'utf8');
      expect(parse(contents)).toMatchObject(handValues);
      const lines = contents.split('\n');
      expect(lines).toContain('HAND_TRAILING_BACKSLASH="C:\\dir\\"');
      expect(lines).toContain('HAND_UNQUOTED_BACKSLASH="abc\\"');
      expect(lines).toContain('HAND_ESCAPED_NEWLINE="line1\\nline2"');
    });
  });

  it('should not update .gitignore if it contains a match', async () => {
    const prj = 'vercel-env-pull-with-gitignore';
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: prj,
      name: prj,
    });
    const cwd = setupUnitFixture(prj);
    const gitignoreBefore = await fs.readFile(
      path.join(cwd, '.gitignore'),
      'utf8'
    );
    client.cwd = cwd;
    client.setArgv('env', 'pull', '--yes');
    const exitCodePromise = env(client);
    await expect(client.stderr).toOutput(
      'Downloading `development` environment variables for'
    );
    await expect(client.stderr).toOutput('Created         .env.local file');
    await expect(client.stderr).not.toOutput('and added it to .gitignore');
    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "env"').toEqual(0);

    const rawDevEnv = await fs.readFile(path.join(cwd, '.env.local'));

    // check for development env value
    const devFileHasDevEnv = rawDevEnv.toString().includes('SPECIAL_FLAG');
    expect(devFileHasDevEnv).toBeTruthy();

    const gitignoreAfter = await fs.readFile(
      path.join(cwd, '.gitignore'),
      'utf8'
    );
    expect(gitignoreAfter).toBe(gitignoreBefore);
  });

  it('should work when called programmatically from link command', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-env-pull',
      name: 'vercel-env-pull',
    });
    const cwd = setupUnitFixture('vercel-env-pull');
    client.cwd = cwd;

    // Call env pull programmatically like the link command does
    client.setArgv('env', 'pull', '--yes');
    const exitCode = await env(client);
    expect(exitCode, 'exit code for programmatic env pull').toEqual(0);

    const rawDevEnv = await fs.readFile(path.join(cwd, '.env.local'));
    const devFileHasDevEnv = rawDevEnv.toString().includes('SPECIAL_FLAG');
    expect(devFileHasDevEnv).toBeTruthy();
  });

  it('should not pull VERCEL_ANALYTICS_ID', async () => {
    useUser();
    useTeams('team_dummy');
    useProject(
      {
        ...defaultProject,
        id: 'vercel-env-pull',
        name: 'vercel-env-pull',
        analytics: {
          id: 'VC-ANALYTICS-ID',
          enabledAt: Date.now(),
        },
      },
      [
        {
          type: 'encrypted',
          id: '781dt89g8r2h789g',
          key: 'VERCEL_ANALYTICS_ID',
          value: 'VC-ANALYTICS-ID',
          target: ['development'],
          configurationId: null,
          updatedAt: 1557241361455,
          createdAt: 1557241361455,
        },
      ]
    );
    const cwd = setupUnitFixture('vercel-env-pull');
    client.cwd = cwd;
    client.setArgv('env', 'pull', '--yes');
    const exitCodePromise = env(client);
    await expect(client.stderr).toOutput(
      'Downloading `development` environment variables for'
    );
    await expect(client.stderr).toOutput('Created         .env.local file');
    const exitCode = await exitCodePromise;
    expect(exitCode, 'exit code for "env"').toEqual(0);

    const rawDevEnv = await fs.readFile(path.join(cwd, '.env.local'));

    expect(rawDevEnv.toString().includes('VERCEL_ANALYTICS_ID')).toBeFalsy();
  });

  describe('non-interactive mode', () => {
    it('outputs action_required when file exists and is not Vercel-created', async () => {
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'vercel-env-pull',
        name: 'vercel-env-pull',
      });
      const cwd = setupUnitFixture('vercel-env-pull');
      client.cwd = cwd;
      await fs.writeFile(
        path.join(cwd, '.env.local'),
        'LOCAL_ONLY=value\n',
        'utf8'
      );

      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('exit');
      });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      client.nonInteractive = true;
      client.setArgv('env', 'pull');
      const exitCodePromise = env(client);

      await expect(exitCodePromise).rejects.toThrow('exit');
      expect(logSpy).toHaveBeenCalled();
      const payload = JSON.parse(
        logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
      );
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'env_file_exists',
        message: expect.stringContaining('.env.local'),
        next: expect.any(Array),
      });

      exitSpy.mockRestore();
      logSpy.mockRestore();
    });

    it('outputs JSON with next options when not linked', async () => {
      const linkModule = await import('../../../../src/util/projects/link');
      vi.spyOn(linkModule, 'getLinkedProject').mockResolvedValue({
        status: 'not_linked',
        org: null,
        project: null,
      });

      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('exit');
      });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      const { setupTmpDir } = await import(
        '../../../helpers/setup-unit-fixture'
      );
      const cwd = setupTmpDir();
      client.cwd = cwd;
      client.nonInteractive = true;
      client.setArgv('env', 'pull', '--non-interactive');

      const exitCodePromise = env(client);

      await expect(exitCodePromise).rejects.toThrow('exit');
      expect(logSpy).toHaveBeenCalled();
      const payload = JSON.parse(
        logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
      );
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'not_linked',
        message: expect.stringContaining("isn't linked"),
        next: [
          { command: expect.any(String) },
          { command: expect.any(String) },
        ],
      });
      // First next: link with --scope <scope> (only one of scope or project needed) and preserved args
      expect(payload.next[0].command).toMatch(/link/);
      expect(payload.next[0].command).toContain('--scope');
      expect(payload.next[0].command).toContain('<scope>');
      // Second next: retry same command (env pull) with original args
      expect(payload.next[1].command).toMatch(/env pull/);

      exitSpy.mockRestore();
      logSpy.mockRestore();
      vi.restoreAllMocks();
    });
  });

  describe('non-interactive env_file_exists', () => {
    it('outputs next commands without ANSI (getCommandNamePlain)', async () => {
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'vercel-env-pull',
        name: 'vercel-env-pull',
      });
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('exit');
      });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      const { setupUnitFixture } = await import(
        '../../../helpers/setup-unit-fixture'
      );
      const cwd = setupUnitFixture('vercel-env-pull');
      const otherFile = path.join(cwd, 'other.env');
      await fs.writeFile(otherFile, 'EXISTING=1');
      client.cwd = cwd;
      client.nonInteractive = true;
      client.setArgv('env', 'pull', 'other.env', '--non-interactive');

      const exitCodePromise = env(client);

      await expect(exitCodePromise).rejects.toThrow('exit');
      const payload = JSON.parse(
        logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
      );
      expect(payload.reason).toBe('env_file_exists');
      expect(payload.next).toHaveLength(2);
      payload.next.forEach((n: { command: string }) => {
        expect(n.command).not.toMatch(/\u001b|\[\d+m/);
        expect(n.command).toMatch(/vercel env pull/);
      });

      exitSpy.mockRestore();
      logSpy.mockRestore();
    });
  });

  describe('unlinked project', () => {
    it('links the directory inline and pulls in the same invocation', async () => {
      useUser({ version: 'northstar' });
      const cwd = setupTmpDir();
      const [team] = useTeams('team_dummy') as Team[];
      const { project } = useProject({
        ...defaultProject,
        id: path.basename(cwd),
        name: path.basename(cwd),
      });
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('env', 'pull');
      const exitCodePromise = env(client);

      // Single team auto-selects, so the project picker is the first prompt.
      await expect(client.stderr).toOutput('Which project?');
      client.stdin.write('\n');

      await expect(client.stderr).toOutput(
        `✓ Linked          ${team.slug}/${project.name}`
      );
      await expect(client.stderr).toOutput(
        'Downloading `development` environment variables for'
      );
      await expect(client.stderr).toOutput('Created         .env.local file');
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(
        await fs.readJSON(path.join(cwd, '.vercel', 'project.json'))
      ).toMatchObject({
        orgId: team.id,
        projectId: project.id,
      });

      const rawDevEnv = await fs.readFile(path.join(cwd, '.env.local'), 'utf8');
      expect(parse(rawDevEnv)).toMatchObject({ SPECIAL_FLAG: '1' });

      // `env pull` downloads the variables itself, so linking must not offer to.
      expect(client.stderr.getFullOutput()).not.toContain(
        'Pull development environment variables into .env.local?'
      );
    });

    it('errors without prompting when there is no TTY', async () => {
      useUser();
      useTeams('team_dummy');
      client.cwd = setupTmpDir();
      client.stdin.isTTY = false;
      client.setArgv('env', 'pull');

      await expect(env(client)).resolves.toEqual(1);
      await expect(client.stderr).toOutput(
        'Your codebase isn’t linked to a project on Vercel. Run `vercel link` to begin.'
      );
    });

    it('errors without prompting when `--yes` is passed', async () => {
      useUser();
      useTeams('team_dummy');
      client.cwd = setupTmpDir();
      client.setArgv('env', 'pull', '--yes');

      await expect(env(client)).resolves.toEqual(1);
      await expect(client.stderr).toOutput(
        'Your codebase isn’t linked to a project on Vercel. Run `vercel link` to begin.'
      );
    });
  });

  describe('[filename]', () => {
    it('tracks filename argument', async () => {
      const project = 'vercel-env-pull';
      useUser();
      useTeams('team_dummy');
      useProject({ ...defaultProject, id: project, name: project });
      client.setArgv('env', 'pull', 'testName');
      const cwd = setupUnitFixture(project);
      client.cwd = cwd;
      await env(client);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:pull', value: 'pull' },
        { key: 'argument:filename', value: '[REDACTED]' },
      ]);
    });
  });
});

describe('symlinkCheckPaths', () => {
  it('inspects the first directory below a Windows drive root', () => {
    expect(
      symlinkCheckPaths(
        'C:\\.vercel\\.env.development.local',
        'C:\\',
        path.win32
      )
    ).toEqual(['C:\\.vercel', 'C:\\.vercel\\.env.development.local']);
  });

  it('inspects every directory on another Windows drive', () => {
    expect(
      symlinkCheckPaths('D:\\link\\.env.local', 'C:\\project', path.win32)
    ).toEqual(['D:\\link', 'D:\\link\\.env.local']);
  });

  it('inspects the first directory below the POSIX root', () => {
    expect(
      symlinkCheckPaths('/.vercel/.env.development.local', '/', path.posix)
    ).toEqual(['/.vercel', '/.vercel/.env.development.local']);
  });

  it('skips only a top-level system alias', () => {
    expect(
      symlinkCheckPaths('/tmp/shared/.env.local', '/home/user/app', path.posix)
    ).toEqual(['/tmp/shared', '/tmp/shared/.env.local']);
    expect(
      symlinkCheckPaths('/opt/link/.env.local', '/home/user/app', path.posix)
    ).toEqual(['/opt', '/opt/link', '/opt/link/.env.local']);
  });
});
