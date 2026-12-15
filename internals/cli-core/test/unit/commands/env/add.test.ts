import { describe, expect, it, beforeEach, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import fs from 'node:fs/promises';
import path from 'node:path';
import env from '../../../../src/commands/env';
import {
  setupTmpDir,
  setupUnitFixture,
} from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import {
  readJsonResult,
  readJsonError,
} from '../../../helpers/read-json-output';
import { defaultProject, envs, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

describe('env add', () => {
  let testProject: NonNullable<Parameters<typeof useProject>[0]>;
  let user: ReturnType<typeof useUser>;

  beforeEach(() => {
    user = useUser();
    useTeams('team_dummy');
    testProject = {
      ...defaultProject,
      id: 'vercel-env-pull',
      name: 'vercel-env-pull',
    };
    useProject(testProject, [
      ...envs,
      {
        type: 'encrypted',
        id: '781dt89g8r2h789g',
        key: 'REDIS_CONNECTION_STRING',
        value: 'redis://abc123@redis.example.dev:6379',
        target: ['development'],
        gitBranch: undefined,
        configurationId: null,
        updatedAt: 1557241361455,
        createdAt: 1557241361455,
      },
    ]);
    const cwd = setupUnitFixture('vercel-env-pull');
    client.cwd = cwd;
  });

  /** Links a new directory to a new project that `ownerId` owns. */
  async function linkProjectOwnedBy(ownerId: string, id: string) {
    useProject({ ...testProject, id, name: id, accountId: ownerId });
    client.cwd = setupTmpDir();
    await fs.mkdir(path.join(client.cwd, '.vercel'));
    await fs.writeFile(
      path.join(client.cwd, '.vercel', 'project.json'),
      JSON.stringify({ orgId: ownerId, projectId: id })
    );
  }

  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'env';
      const subcommand = 'add';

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

  it('adds a variable to the project selected by --project', async () => {
    client.cwd = setupTmpDir();
    client.config.currentTeam = 'team_dummy';
    useProject({
      ...testProject,
      id: 'explicit-env-add',
      name: 'explicit-env-add',
      accountId: 'team_dummy',
    });
    client.setArgv(
      'env',
      'add',
      'EXPLICIT_PROJECT_VAR',
      'development',
      '--value',
      'value',
      '--yes',
      '--project',
      'explicit-env-add'
    );

    await expect(env(client)).resolves.toEqual(0);
    await expect(client.stderr).toOutput('EXPLICIT_PROJECT_VAR');
  });

  it('continues to use the linked project when --project is omitted', async () => {
    client.setArgv(
      'env',
      'add',
      'LINKED_PROJECT_VAR',
      'development',
      '--value',
      'value',
      '--yes'
    );

    await expect(env(client)).resolves.toEqual(0);
    expect(stripAnsi(client.stderr.getFullOutput())).toMatch(
      /Project\s+\S+\/vercel-env-pull/
    );
  });

  it('rejects a linked project outside the selected team', async () => {
    await linkProjectOwnedBy('team_dummy', 'scope-mismatch-env-add');
    client.config.currentTeam = 'team_other';
    client.setArgv(
      'env',
      'add',
      'SCOPE_MISMATCH_VAR',
      'development',
      '--value',
      'value',
      '--yes',
      '--scope',
      'other-team'
    );

    await expect(env(client)).resolves.toEqual(1);
    const output = stripAnsi(client.stderr.getFullOutput());
    expect(output).toMatch(
      /Can't run vercel env add without a project\. --scope selects other-team, and the project of this directory \(scope-mismatch-env-add in \S+\) is not in other-team\./
    );
    expect(output).not.toContain('Added');
  });

  it('rejects a linked project outside the selected team in non-interactive mode', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    await linkProjectOwnedBy('team_dummy', 'scope-mismatch-env-add');
    const fetch = vi.spyOn(client, 'fetch');
    client.nonInteractive = true;
    client.config.currentTeam = 'team_other';
    client.setArgv(
      'env',
      'add',
      'SCOPE_MISMATCH_VAR',
      'development',
      '--value',
      'value',
      '--yes',
      '--scope',
      'other-team'
    );

    await expect(env(client)).rejects.toThrow('exit');
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'missing_project',
      message: expect.stringContaining('--scope selects other-team,'),
    });
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(fetch.mock.calls.some(([, opts]) => opts?.method === 'POST')).toBe(
      false
    );
    fetch.mockRestore();
    exitSpy.mockRestore();
  });

  it('removes control characters from the names in the rejection', async () => {
    useProject({
      ...testProject,
      id: 'control-chars-env-add',
      name: 'my\u0007-pro\u202Eject',
      accountId: 'team_dummy',
    });
    client.cwd = setupTmpDir();
    await fs.mkdir(path.join(client.cwd, '.vercel'));
    await fs.writeFile(
      path.join(client.cwd, '.vercel', 'project.json'),
      JSON.stringify({
        orgId: 'team_dummy',
        projectId: 'control-chars-env-add',
      })
    );
    client.config.currentTeam = 'team_other';
    client.setArgv(
      'env',
      'add',
      'SCOPE_MISMATCH_VAR',
      'development',
      '--value',
      'value',
      '--yes',
      '--scope',
      'other-team'
    );

    await expect(env(client)).resolves.toEqual(1);
    const output = client.stderr.getFullOutput();
    // A name that is not a plain selector stays out; the ID stands in.
    expect(output).toContain('(control-chars-env-add in');
    expect(output).not.toContain('my-');
    expect(output).not.toContain('\u0007');
    expect(output).not.toContain('\u202E');
  });

  it('rejects a team project when --scope selects the personal account', async () => {
    await linkProjectOwnedBy('team_dummy', 'team-project-env-add');
    const fetch = vi.spyOn(client, 'fetch');
    // For a personal account as --scope, the entry point leaves no current team.
    client.config.currentTeam = undefined;
    client.setArgv(
      'env',
      'add',
      'PERSONAL_SCOPE_VAR',
      'development',
      '--value',
      'value',
      '--yes',
      '--scope',
      user.username
    );

    await expect(env(client)).resolves.toEqual(1);
    const output = stripAnsi(client.stderr.getFullOutput());
    expect(output).toContain('(team-project-env-add in');
    expect(output).toContain('--scope selects your personal account,');
    expect(output).not.toContain('Added');
    expect(fetch.mock.calls.some(([, opts]) => opts?.method === 'POST')).toBe(
      false
    );
    fetch.mockRestore();
  });

  it('adds to a linked project in the team that --scope selects', async () => {
    await linkProjectOwnedBy('team_dummy', 'scope-match-env-add');
    client.config.currentTeam = 'team_dummy';
    client.setArgv(
      'env',
      'add',
      'SCOPE_MATCH_VAR',
      'development',
      '--value',
      'value',
      '--yes',
      '--scope',
      'dummy'
    );

    await expect(env(client)).resolves.toEqual(0);
    const output = stripAnsi(client.stderr.getFullOutput());
    expect(output).toMatch(/Added\s+SCOPE_MATCH_VAR/);
    expect(output).toMatch(/Project\s+\S+\/scope-match-env-add/);
  });

  it('adds to a personal project when --scope selects the personal account', async () => {
    await linkProjectOwnedBy(user.id, 'personal-env-add');
    client.config.currentTeam = undefined;
    client.setArgv(
      'env',
      'add',
      'PERSONAL_PROJECT_VAR',
      'development',
      '--value',
      'value',
      '--yes',
      '--scope',
      user.username
    );

    await expect(env(client)).resolves.toEqual(0);
    const output = stripAnsi(client.stderr.getFullOutput());
    expect(output).toMatch(/Added\s+PERSONAL_PROJECT_VAR/);
    expect(output).toMatch(/Project\s+\S+\/personal-env-add/);
  });

  it.each([
    [['--scope', '']],
    [['--scope=']],
  ])('uses the linked project when %j selects nothing', async scopeArgs => {
    await linkProjectOwnedBy('team_dummy', 'empty-scope-env-add');
    // The entry point ignores an empty --scope, so there is no selection.
    client.config.currentTeam = undefined;
    client.setArgv(
      'env',
      'add',
      'EMPTY_SCOPE_VAR',
      'development',
      '--value',
      'value',
      '--yes',
      ...scopeArgs
    );

    await expect(env(client)).resolves.toEqual(0);
    const output = stripAnsi(client.stderr.getFullOutput());
    expect(output).toMatch(/Added\s+EMPTY_SCOPE_VAR/);
    expect(output).toMatch(/Project\s+\S+\/empty-scope-env-add/);
  });

  describe('--json', () => {
    it('returns the added variable without its value', async () => {
      client.setArgv(
        'env',
        'add',
        'JSON_VAR',
        '--environment',
        'development',
        '--value',
        'json-value-123',
        '--json'
      );

      await expect(env(client)).resolves.toEqual(0);

      const stdout = client.stdout.getFullOutput();
      expect(stdout).not.toContain('json-value-123');
      expect(readJsonResult(client)).toEqual({
        env: {
          key: 'JSON_VAR',
          target: ['development'],
          customEnvironmentIds: [],
          gitBranch: null,
          type: 'encrypted',
          visibility: 'config',
        },
        outcome: 'added',
        replaced: false,
        next: [
          {
            command: 'vercel env list',
            argv: ['vercel', 'env', 'list'],
            when: 'List Environment Variables',
          },
        ],
      });
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:add', value: 'add' },
        { key: 'argument:name', value: '[REDACTED]' },
        { key: 'option:environment', value: 'development' },
        { key: 'option:value', value: '[REDACTED]' },
        { key: 'flag:json', value: 'TRUE' },
        { key: 'output:env-var-id', value: 'env_new' },
      ]);
    });

    it.each([
      ['a new variable', 'BRAND_NEW_VAR', false],
      ['an existing variable', 'REDIS_CONNECTION_STRING', true],
    ])('sets replaced for --force only when it overwrote %s', async (_, name, replaced) => {
      client.setArgv(
        'env',
        'add',
        name,
        '--environment',
        'development',
        '--value',
        'new-value',
        '--force',
        '--json'
      );

      await expect(env(client)).resolves.toEqual(0);
      expect(readJsonResult(client)).toMatchObject({
        env: { key: name },
        outcome: 'added',
        replaced,
      });
    });

    it('writes a missing value to stderr, never prompting', async () => {
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('exit');
      });

      client.setArgv(
        'env',
        'add',
        'JSON_VAR',
        '--environment',
        'production',
        '--json'
      );
      await expect(env(client)).rejects.toThrow('exit');
      exitSpy.mockRestore();

      expect(readJsonError(client)).toMatchObject({
        status: 'action_required',
        reason: 'missing_requirements',
        missing: expect.arrayContaining(['missing_value']),
      });
    });
  });

  describe('[name]', () => {
    describe('--sensitive', () => {
      it('tracks flag', async () => {
        client.setArgv(
          'env',
          'add',
          'SENSITIVE_FLAG',
          'preview',
          'branchName',
          '--sensitive'
        );
        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('testvalue\n');
        await expect(exitCodePromise).resolves.toBe(0);

        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          {
            key: `subcommand:add`,
            value: 'add',
          },
          {
            key: `argument:name`,
            value: '[REDACTED]',
          },
          {
            key: `argument:environment`,
            value: 'preview',
          },
          {
            key: `argument:git-branch`,
            value: '[REDACTED]',
          },
          {
            key: `flag:sensitive`,
            value: 'TRUE',
          },
          { key: 'output:env-var-id', value: 'env_new' },
        ]);
      });
    });

    describe('sensitive prompt', () => {
      it('prints compact result without redundant preview rows or repeating the non-sensitive value', async () => {
        const visibleValue = 'https://api.example.com';

        client.setArgv('env', 'add', 'TRANSCRIPT_VAR', 'preview', 'branchName');
        const exitCodePromise = env(client);

        await expect(client.stderr).toOutput('Environment Variable type?');
        const previewOutput = stripAnsi(client.stderr.getFullOutput());
        expect(previewOutput).toContain(
          'Secret (hidden in the dashboard and unavailable to pulls)'
        );
        expect(previewOutput).toContain(
          'Config (can be revealed after saving)'
        );
        expect(previewOutput).not.toMatch(
          /\n\s{0,2}(Project|Variable|Environments|Branch)\s+/
        );

        client.stdin.write('\x1B[B\n'); // Select Config
        await expect(client.stderr).toOutput('Value?');
        // Regression guard: the input cursor must land after the prompt gap.
        expect(client.stderr.getFullOutput()).toMatch(
          /Value\?\x1b\[[0-9;]*m\x1b\[10G/
        );
        client.stdin.write(`${visibleValue}\n`);

        await expect(client.stderr).toOutput(
          '✓ Added           TRANSCRIPT_VAR'
        );
        await expect(exitCodePromise).resolves.toBe(0);

        const fullOutput = stripAnsi(client.stderr.getFullOutput());
        expect(fullOutput).toMatch(
          /\n✓ Added\s+TRANSCRIPT_VAR\n\s{0,2}Project\s+\S+\/vercel-env-pull\n\s{0,2}Environments\s+Preview\n\s{0,2}Branch\s+branchName\n\s{0,2}Type\s+Config\n/
        );
        expect(fullOutput).not.toMatch(/\n\s{0,2}Variable\s+TRANSCRIPT_VAR\n/);
        expect(fullOutput).toContain(visibleValue);
        expect(fullOutput.slice(fullOutput.indexOf('✓ Added'))).not.toContain(
          visibleValue
        );
        expect(fullOutput).not.toMatch(
          /Added Environment Variable|✅|successfully/
        );
        expect(fullOutput).not.toMatch(
          /^[▲✓] (Project|Variable|Environments|Branch|Type)\s/m
        );
      });

      it('creates the variable as sensitive when the user keeps it at the prompt', async () => {
        const secretValue = 'super-secret-output-guard';
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const spy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);

        client.setArgv(
          'env',
          'add',
          'DEFAULT_SENSITIVE',
          'preview',
          'branchName'
        );
        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput('Environment Variable type?');
        client.stdin.write('\n'); // Select Secret
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write(`${secretValue}\n`);
        await expect(exitCodePromise).resolves.toBe(0);

        expect(spy).toHaveBeenCalled();
        const type = spy.mock.calls[0][3];
        expect(type).toBe('sensitive');
        expect(stripAnsi(client.stderr.getFullOutput())).not.toContain(
          secretValue
        );

        spy.mockRestore();
      });

      it('stores as encrypted when the user selects Config', async () => {
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const spy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);

        client.setArgv(
          'env',
          'add',
          'DECLINED_SENSITIVE',
          'preview',
          'branchName'
        );
        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput('Environment Variable type?');
        client.stdin.write('\x1B[B\n'); // Select Config
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('testvalue\n');
        await expect(exitCodePromise).resolves.toBe(0);

        expect(spy).toHaveBeenCalled();
        const type = spy.mock.calls[0][3];
        expect(type).toBe('encrypted');

        spy.mockRestore();
      });

      it('allows Config on Development', async () => {
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const spy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);

        client.setArgv('env', 'add', 'DEV_ONLY', 'development');
        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('testvalue\n');
        await expect(exitCodePromise).resolves.toBe(0);

        expect(spy).toHaveBeenCalled();
        const [, , , type, , , targets] = spy.mock.calls[0] as unknown as [
          unknown,
          unknown,
          unknown,
          string,
          unknown,
          unknown,
          string[],
        ];
        expect(type).toBe('encrypted');
        expect(targets).toEqual(['development']);

        spy.mockRestore();
      });
    });

    describe('--no-sensitive', () => {
      it('skips the sensitive prompt and stores as encrypted', async () => {
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const spy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);

        client.setArgv(
          'env',
          'add',
          'NO_SENSITIVE_FLAG',
          'production',
          '--no-sensitive',
          '--yes'
        );
        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('testvalue\n');
        await expect(exitCodePromise).resolves.toBe(0);

        expect(spy).toHaveBeenCalled();
        const type = spy.mock.calls[0][3];
        expect(type).toBe('encrypted');

        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          { key: 'subcommand:add', value: 'add' },
          { key: 'argument:name', value: '[REDACTED]' },
          { key: 'argument:environment', value: 'production' },
          { key: 'flag:no-sensitive', value: 'TRUE' },
          { key: 'flag:yes', value: 'TRUE' },
        ]);

        spy.mockRestore();
      });

      it('errors when combined with --sensitive', async () => {
        client.setArgv(
          'env',
          'add',
          'BOTH_FLAGS',
          'production',
          '--sensitive',
          '--no-sensitive',
          '--yes'
        );
        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput(
          '`--sensitive` and `--no-sensitive` cannot be used together'
        );
        await expect(exitCodePromise).resolves.toBe(2);
      });

      it('rejects conflicting type flags before project resolution', async () => {
        client.cwd = setupTmpDir();
        client.setArgv(
          'env',
          'add',
          'API_KEY',
          'production',
          '--type',
          'config',
          '--sensitive',
          '--value',
          'secret'
        );

        await expect(env(client)).resolves.toBe(2);
        const fullOutput = stripAnsi(client.stderr.getFullOutput());
        expect(fullOutput).toContain(
          '`--type config` cannot be used with `--sensitive`'
        );
        expect(fullOutput).not.toContain("isn't linked");
      });
    });

    describe('config/secret visibility', () => {
      it.each([
        undefined,
        '0',
        '1',
      ])('preserves the Development Config default when the retired local override is %s', async featureFlag => {
        const teamModule = await import(
          '../../../../src/util/teams/get-team-by-id-or-slug'
        );
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );

        const teamSpy = vi.spyOn(teamModule, 'default').mockResolvedValue({
          sensitiveEnvironmentVariablePolicy: 'on',
        } as any);
        const addSpy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);

        const originalFlag = process.env.VERCEL_ENV_VAR_CONFIG_SECRET_UI;
        try {
          if (featureFlag === undefined) {
            delete process.env.VERCEL_ENV_VAR_CONFIG_SECRET_UI;
          } else {
            process.env.VERCEL_ENV_VAR_CONFIG_SECRET_UI = featureFlag;
          }
          client.setArgv(
            'env',
            'add',
            'DEV_UNDER_POLICY',
            'development',
            '--value',
            'foo',
            '--yes'
          );
          const exitCodePromise = env(client);
          await expect(exitCodePromise).resolves.toBe(0);

          expect(addSpy).toHaveBeenCalled();
          const [, , , type, , , targets, , visibility] = addSpy.mock
            .calls[0] as unknown as [
            unknown,
            unknown,
            unknown,
            string,
            unknown,
            unknown,
            string[],
            unknown,
            string,
          ];
          expect(type).toBe('encrypted');
          expect(targets).toEqual(['development']);
          expect(visibility).toBe('config');
          expect(stripAnsi(client.stderr.getFullOutput())).not.toContain(
            'Environment Variable type?'
          );
        } finally {
          if (originalFlag === undefined) {
            delete process.env.VERCEL_ENV_VAR_CONFIG_SECRET_UI;
          } else {
            process.env.VERCEL_ENV_VAR_CONFIG_SECRET_UI = originalFlag;
          }
          teamSpy.mockRestore();
          addSpy.mockRestore();
        }
      });

      it('allows --no-sensitive on Production when team policy is on', async () => {
        const teamModule = await import(
          '../../../../src/util/teams/get-team-by-id-or-slug'
        );
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );

        const teamSpy = vi.spyOn(teamModule, 'default').mockResolvedValue({
          sensitiveEnvironmentVariablePolicy: 'on',
        } as any);
        const addSpy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);

        try {
          client.setArgv(
            'env',
            'add',
            'API_FLAG',
            'production',
            '--value',
            'foo',
            '--no-sensitive',
            '--yes'
          );
          const exitCodePromise = env(client);
          await expect(exitCodePromise).resolves.toBe(0);

          expect(addSpy).toHaveBeenCalled();
          const [, , , type, , , , , visibility] = addSpy.mock
            .calls[0] as unknown as [
            unknown,
            unknown,
            unknown,
            string,
            unknown,
            unknown,
            unknown,
            unknown,
            string,
          ];
          expect(type).toBe('encrypted');
          expect(visibility).toBe('config');
        } finally {
          teamSpy.mockRestore();
          addSpy.mockRestore();
        }
      });

      it('prints one Type row and no Visibility row in the result', async () => {
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const addSpy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);

        try {
          client.setArgv(
            'env',
            'add',
            'API_FLAG',
            'production',
            '--value',
            'foo',
            '--no-sensitive',
            '--yes'
          );
          const exitCodePromise = env(client);
          await expect(client.stderr).toOutput('Type            Config');
          await expect(exitCodePromise).resolves.toBe(0);
          const output = stripAnsi(client.stderr.getFullOutput());
          expect(output.match(/^\s*Type\s+Config$/gm)).toHaveLength(1);
          expect(output).not.toMatch(/^\s*Visibility\s+/m);
        } finally {
          addSpy.mockRestore();
        }
      });

      it('allows --sensitive on Development', async () => {
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const addSpy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);

        try {
          client.setArgv(
            'env',
            'add',
            'DEV_SECRET',
            'development',
            '--sensitive',
            '--value',
            'foo',
            '--yes'
          );
          const exitCodePromise = env(client);
          await expect(exitCodePromise).resolves.toBe(0);

          expect(addSpy).toHaveBeenCalled();
          const [, , , type, , , , , visibility] = addSpy.mock
            .calls[0] as unknown as [
            unknown,
            unknown,
            unknown,
            string,
            unknown,
            unknown,
            unknown,
            unknown,
            string,
          ];
          expect(type).toBe('sensitive');
          expect(visibility).toBe('secret');
        } finally {
          addSpy.mockRestore();
        }
      });

      it.each([
        undefined,
        '0',
        '1',
      ])('keeps explicit Development Secret behavior independent of the retired local override %s', async featureFlag => {
        const originalFlag = process.env.VERCEL_ENV_VAR_CONFIG_SECRET_UI;
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const addSpy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);

        try {
          if (featureFlag === undefined) {
            delete process.env.VERCEL_ENV_VAR_CONFIG_SECRET_UI;
          } else {
            process.env.VERCEL_ENV_VAR_CONFIG_SECRET_UI = featureFlag;
          }
          client.setArgv(
            'env',
            'add',
            'DEV_SECRET_EXPLICIT',
            'development',
            '--type',
            'secret',
            '--value',
            'foo',
            '--yes'
          );

          await expect(env(client)).resolves.toBe(0);
          const call = addSpy.mock.calls[0] as unknown[];
          expect(call[3]).toBe('sensitive');
          expect(call[8]).toBe('secret');
        } finally {
          if (originalFlag === undefined) {
            delete process.env.VERCEL_ENV_VAR_CONFIG_SECRET_UI;
          } else {
            process.env.VERCEL_ENV_VAR_CONFIG_SECRET_UI = originalFlag;
          }
          addSpy.mockRestore();
        }
      });

      it('omits visibility for public-prefixed keys on Production when team policy is on', async () => {
        const teamModule = await import(
          '../../../../src/util/teams/get-team-by-id-or-slug'
        );
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );

        const teamSpy = vi.spyOn(teamModule, 'default').mockResolvedValue({
          sensitiveEnvironmentVariablePolicy: 'on',
        } as any);
        const addSpy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);

        try {
          client.setArgv(
            'env',
            'add',
            'NEXT_PUBLIC_API_URL',
            'production',
            '--value',
            'https://example.com',
            '--no-sensitive',
            '--yes'
          );
          const exitCodePromise = env(client);
          await expect(exitCodePromise).resolves.toBe(0);

          expect(addSpy).toHaveBeenCalled();
          const call = addSpy.mock.calls[0] as unknown[];
          expect(call[8]).toBeUndefined();
        } finally {
          teamSpy.mockRestore();
          addSpy.mockRestore();
        }
      });

      it('rejects --sensitive on public-prefixed production keys', async () => {
        client.setArgv(
          'env',
          'add',
          'NEXT_PUBLIC_API_KEY',
          'production',
          '--sensitive',
          '--value',
          'my-secret',
          '--yes'
        );
        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput('cannot be a Secret');
        await expect(exitCodePromise).resolves.toBe(2);
      });

      it('rejects an explicit Secret for the linked framework public prefix', async () => {
        testProject.framework = 'nuxtjs';
        client.setArgv(
          'env',
          'add',
          'NUXT_ENV_API_KEY',
          'production',
          '--type',
          'secret',
          '--value',
          'my-secret',
          '--yes'
        );

        await expect(env(client)).resolves.toBe(2);
        const fullOutput = stripAnsi(client.stderr.getFullOutput());
        expect(fullOutput).toContain('`NUXT_ENV_` exposes this value');
        expect(fullOutput).not.toContain('! `NUXT_ENV_`');
      });

      it('rejects an explicit Secret when the SvelteKit publicPrefix cannot be read', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          'export default { kit: { env: { publicPrefix: prefix } } };'
        );
        client.setArgv(
          'env',
          'add',
          'API_KEY',
          'production',
          '--type',
          'secret',
          '--value',
          'my-secret',
          '--yes'
        );

        await expect(env(client)).resolves.toBe(2);
        expect(stripAnsi(client.stderr.getFullOutput())).toContain(
          '`API_KEY` cannot be a Secret: the CLI cannot read `kit.env.publicPrefix` from svelte.config.js'
        );
      });

      it('saves an explicit Secret when the SvelteKit project has no local svelte.config.js', async () => {
        testProject.framework = 'sveltekit';
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const spy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);
        client.setArgv(
          'env',
          'add',
          'API_KEY',
          'production',
          '--type',
          'secret',
          '--value',
          'my-secret',
          '--yes'
        );

        await expect(env(client)).resolves.toBe(0);
        expect(spy).toHaveBeenCalled();
        expect(spy.mock.calls[0][3]).toBe('sensitive');

        spy.mockRestore();
      });

      it('rejects a default Secret when the SvelteKit publicPrefix cannot be parsed', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          'export default { kit: { env: { publicPrefix: prefix } } };'
        );
        client.setArgv(
          'env',
          'add',
          'API_KEY',
          'production',
          '--value',
          'my-secret',
          '--yes'
        );

        await expect(env(client)).resolves.toBe(2);
        expect(stripAnsi(client.stderr.getFullOutput())).toContain(
          '`API_KEY` cannot be a Secret: the CLI cannot read `kit.env.publicPrefix` from svelte.config.js'
        );
      });

      it('rejects --sensitive when the SvelteKit publicPrefix cannot be read', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          'export default { kit: { env: { publicPrefix: prefix } } };'
        );
        client.setArgv(
          'env',
          'add',
          'API_KEY',
          'production',
          '--sensitive',
          '--value',
          'my-secret',
          '--yes'
        );

        await expect(env(client)).resolves.toBe(2);
        expect(stripAnsi(client.stderr.getFullOutput())).toContain(
          '`API_KEY` cannot be a Secret: the CLI cannot read `kit.env.publicPrefix` from svelte.config.js'
        );
      });

      it('rejects a Secret when svelte.config.js exists but cannot be read', async () => {
        testProject.framework = 'sveltekit';
        // A directory with the name of the file: the read fails, but not with "not found".
        await fs.mkdir(path.join(client.cwd, 'svelte.config.js'));
        client.setArgv(
          'env',
          'add',
          'API_KEY',
          'production',
          '--type',
          'secret',
          '--value',
          'my-secret',
          '--yes'
        );

        await expect(env(client)).resolves.toBe(2);
        expect(stripAnsi(client.stderr.getFullOutput())).toContain(
          '`API_KEY` cannot be a Secret'
        );
      });

      it('reports an unread SvelteKit publicPrefix as a JSON error in non-interactive mode', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          'export default { kit: { env: { publicPrefix: prefix } } };'
        );
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        client.nonInteractive = true;
        client.setArgv(
          'env',
          'add',
          'API_KEY',
          '--environment',
          'production',
          '--value',
          'my-secret',
          '--yes'
        );

        await expect(env(client)).rejects.toThrow('exit');
        const stdout = client.stdout.getFullOutput();
        const payload = JSON.parse(stdout);
        expect(payload).toMatchObject({
          status: 'error',
          reason: 'invalid_type',
          message: expect.stringContaining('`API_KEY` cannot be a Secret'),
        });
        // The command must not point an agent at the weaker type.
        expect(payload.next).toBeUndefined();
        expect(exitSpy).toHaveBeenCalledWith(2);
        expect(stdout).not.toContain('my-secret');
        exitSpy.mockRestore();
      });

      it('stops before the type and value prompts when the SvelteKit publicPrefix cannot be read', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          'export default { kit: { env: { publicPrefix: prefix } } };'
        );
        client.setArgv('env', 'add', 'API_KEY', 'preview', 'branchName');

        await expect(env(client)).resolves.toBe(2);
        const fullOutput = stripAnsi(client.stderr.getFullOutput());
        expect(fullOutput).toContain('`API_KEY` cannot be a Secret');
        expect(fullOutput).not.toContain('Environment Variable type?');
        expect(fullOutput).not.toContain('Value?');
      });

      it('saves a Config when the SvelteKit publicPrefix cannot be read', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          'export default { kit: { env: { publicPrefix: prefix } } };'
        );
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const spy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);
        client.setArgv(
          'env',
          'add',
          'SITE_URL',
          'production',
          '--type',
          'config',
          '--value',
          'https://example.com',
          '--yes'
        );

        await expect(env(client)).resolves.toBe(0);
        expect(spy.mock.calls[0][3]).toBe('encrypted');

        spy.mockRestore();
      });

      it('keeps the Development default when the SvelteKit publicPrefix cannot be read', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          'export default { kit: { env: { publicPrefix: prefix } } };'
        );
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const spy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);
        client.setArgv(
          'env',
          'add',
          'SITE_URL',
          'development',
          '--value',
          'https://example.com',
          '--yes'
        );

        await expect(env(client)).resolves.toBe(0);
        expect(spy.mock.calls[0][3]).toBe('encrypted');

        spy.mockRestore();
      });

      it('saves a Secret when svelte.config.js names publicPrefix only in a comment', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          "// publicPrefix: 'OLD_' was removed\nconst config = { kit: { adapter: adapter() } };\nexport default config;"
        );
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const spy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);
        client.setArgv(
          'env',
          'add',
          'OLD_API_KEY',
          'production',
          '--value',
          'my-secret',
          '--yes'
        );

        await expect(env(client)).resolves.toBe(0);
        expect(spy.mock.calls[0][3]).toBe('sensitive');

        spy.mockRestore();
      });

      it('rejects a Secret under the prefix that a commented-out prefix does not hide', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          "// publicPrefix: 'OLD_'\nexport default { kit: { env: { publicPrefix: 'BROWSER_' } } };"
        );
        client.setArgv(
          'env',
          'add',
          'BROWSER_API_KEY',
          'production',
          '--type',
          'secret',
          '--value',
          'my-secret',
          '--yes'
        );

        await expect(env(client)).resolves.toBe(2);
        expect(stripAnsi(client.stderr.getFullOutput())).toContain(
          '`BROWSER_` exposes this value to anyone visiting your site'
        );
      });

      it('does not suggest a private rename when the SvelteKit publicPrefix cannot be read', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          'export default { kit: { env: { publicPrefix: prefix } } };'
        );
        client.setArgv(
          'env',
          'add',
          'PUBLIC_API_KEY',
          'production',
          '--value',
          'safe-value',
          '--yes'
        );

        await expect(env(client)).resolves.toBe(1);
        const fullOutput = stripAnsi(client.stderr.getFullOutput());
        expect(fullOutput).toContain(
          'The CLI cannot read `kit.env.publicPrefix` from svelte.config.js, so it cannot keep a renamed variable private.'
        );
        expect(fullOutput).toContain('Expose it publicly:');
        expect(fullOutput).not.toContain('Keep it private:');
        expect(fullOutput).not.toContain('--type secret');
      });

      it('does not offer a private rename when the SvelteKit publicPrefix cannot be read', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          'export default { kit: { env: { publicPrefix: prefix } } };'
        );
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const spy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);
        client.setArgv('env', 'add', 'PUBLIC_API_KEY', 'preview', 'branchName');

        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput(
          'How should this variable be stored?'
        );
        client.stdin.write('\n'); // The first choice is now "keep as Config".
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('public-value\n');
        await expect(exitCodePromise).resolves.toBe(0);

        expect(stripAnsi(client.stderr.getFullOutput())).not.toContain(
          'Keep private'
        );
        expect(spy.mock.calls[0][3]).toBe('encrypted');
        expect(spy.mock.calls[0][4]).toBe('PUBLIC_API_KEY');

        spy.mockRestore();
      });

      it('reports the unread SvelteKit publicPrefix before it advises a rename', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          'export default { kit: { env: { publicPrefix: prefix } } };'
        );
        client.setArgv(
          'env',
          'add',
          'PUBLIC_API_KEY',
          'production',
          '--type',
          'secret',
          '--value',
          'my-secret',
          '--yes'
        );

        await expect(env(client)).resolves.toBe(2);
        const fullOutput = stripAnsi(client.stderr.getFullOutput());
        expect(fullOutput).toContain('`PUBLIC_API_KEY` cannot be a Secret');
        // A Secret with the name `API_KEY` is refused too, so do not advise it.
        expect(fullOutput).not.toContain('rename the variable to `API_KEY`');
      });

      it('advises a rename that removes each SvelteKit public prefix', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          "export default { kit: { env: { publicPrefix: 'BROWSER_' } } };"
        );
        client.setArgv(
          'env',
          'add',
          'VITE_BROWSER_API_KEY',
          'production',
          '--type',
          'secret',
          '--value',
          'my-secret',
          '--yes'
        );

        await expect(env(client)).resolves.toBe(2);
        const fullOutput = stripAnsi(client.stderr.getFullOutput());
        expect(fullOutput).toContain('rename the variable to `API_KEY`');
        expect(fullOutput).not.toContain('`BROWSER_API_KEY`');
      });

      it('does not offer the Secret type in the second prompt when the SvelteKit publicPrefix cannot be read', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          'export default { kit: { env: { publicPrefix: prefix } } };'
        );
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const spy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);
        // Development only: the default type is Config, and the name looks
        // like a credential.
        client.setArgv('env', 'add', 'API_KEY', 'development');

        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('local-value\n');
        await expect(exitCodePromise).resolves.toBe(0);

        const fullOutput = stripAnsi(client.stderr.getFullOutput());
        expect(fullOutput).toContain('looks like a credential');
        expect(fullOutput).not.toContain('Store this value as?');
        expect(spy.mock.calls[0][3]).toBe('encrypted');

        spy.mockRestore();
      });

      it('does not offer a private rename for a secret value when the SvelteKit publicPrefix cannot be read', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          'export default { kit: { env: { publicPrefix: prefix } } };'
        );
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const spy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);
        client.setArgv(
          'env',
          'add',
          'PUBLIC_SITE_NAME',
          'preview',
          'branchName'
        );

        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write(`sk_live_${'a'.repeat(24)}\n`);
        await expect(client.stderr).toOutput(
          'How should this variable be stored?'
        );
        client.stdin.write('\n'); // The first choice is now "keep as Config".
        await expect(exitCodePromise).resolves.toBe(0);

        const fullOutput = stripAnsi(client.stderr.getFullOutput());
        expect(fullOutput).toContain(
          'it cannot keep a renamed variable private'
        );
        expect(fullOutput).not.toContain('Keep private');
        expect(spy.mock.calls[0][3]).toBe('encrypted');
        expect(spy.mock.calls[0][4]).toBe('PUBLIC_SITE_NAME');

        spy.mockRestore();
      });

      it('does not rename to a Secret when the SvelteKit publicPrefix is empty', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          "export default { kit: { env: { publicPrefix: '' } } };"
        );
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const spy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);
        client.setArgv('env', 'add', 'VITE_FOO', 'preview', 'branchName');

        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write(`sk_live_${'a'.repeat(24)}\n`);
        await expect(client.stderr).toOutput(
          'How should this variable be stored?'
        );
        client.stdin.write('\n'); // The first choice is now "keep as Config".
        await expect(exitCodePromise).resolves.toBe(0);

        const fullOutput = stripAnsi(client.stderr.getFullOutput());
        expect(fullOutput).toContain(
          'a renamed variable is exposed to the browser too'
        );
        expect(fullOutput).not.toContain('Keep private');
        // With an empty prefix, a Secret with the name `FOO` is public too.
        expect(spy.mock.calls[0][3]).toBe('encrypted');
        expect(spy.mock.calls[0][4]).toBe('VITE_FOO');

        spy.mockRestore();
      });

      it('does not suggest a private rename when the SvelteKit publicPrefix is empty', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          "export default { kit: { env: { publicPrefix: '' } } };"
        );
        client.setArgv(
          'env',
          'add',
          'PUBLIC_API_KEY',
          'production',
          '--value',
          'safe-value',
          '--yes'
        );

        await expect(env(client)).resolves.toBe(1);
        const fullOutput = stripAnsi(client.stderr.getFullOutput());
        expect(fullOutput).toContain(
          'a renamed variable is exposed to the browser too'
        );
        expect(fullOutput).toContain('Expose it publicly:');
        expect(fullOutput).not.toContain('Keep it private:');
        expect(fullOutput).not.toContain('--type secret');
      });

      it('rejects a Secret when a division in svelte.config.js changes the prefix', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          "const config = { kit: {} };\nconst iterator = { return: 4 };\niterator.return / (config.kit.env = { publicPrefix: 'BROWSER_' }) / 2;\nexport default config;"
        );
        client.setArgv(
          'env',
          'add',
          'BROWSER_API_KEY',
          'production',
          '--type',
          'secret',
          '--value',
          'my-secret',
          '--yes'
        );

        await expect(env(client)).resolves.toBe(2);
        expect(stripAnsi(client.stderr.getFullOutput())).toContain(
          '`BROWSER_API_KEY` cannot be a Secret'
        );
      });

      it('rejects a Secret when a template placeholder in svelte.config.js changes the prefix', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          'const config = { kit: {} };\nconsole.error(`$' +
            "{Object.assign(config.kit, { env: { publicPrefix: 'BROWSER_' } })}`.length);\nexport default config;"
        );
        client.setArgv(
          'env',
          'add',
          'BROWSER_API_KEY',
          'production',
          '--type',
          'secret',
          '--value',
          'my-secret',
          '--yes'
        );

        await expect(env(client)).resolves.toBe(2);
        expect(stripAnsi(client.stderr.getFullOutput())).toContain(
          '`BROWSER_API_KEY` cannot be a Secret'
        );
      });

      it('requires an explicit decision for the linked framework public prefix', async () => {
        testProject.framework = 'nuxtjs';
        client.setArgv(
          'env',
          'add',
          'NUXT_ENV_API_KEY',
          'production',
          '--value',
          'safe-value',
          '--yes'
        );

        await expect(env(client)).resolves.toBe(1);
        const fullOutput = stripAnsi(client.stderr.getFullOutput());
        expect(fullOutput).toContain(
          'Choose explicitly: rename to `API_KEY` with `--type secret`'
        );
      });

      it('ignores another framework public prefix when type is omitted', async () => {
        client.setArgv(
          'env',
          'add',
          'NUXT_ENV_API_KEY',
          'production',
          '--value',
          'safe-value',
          '--yes'
        );

        await expect(env(client)).resolves.toBe(0);
        const fullOutput = stripAnsi(client.stderr.getFullOutput());
        expect(fullOutput).not.toContain('`NUXT_ENV_` exposes');
        expect(fullOutput).not.toContain('Choose explicitly');
      });

      it('rejects an invalid --type before prompting for a value', async () => {
        client.setArgv(
          'env',
          'add',
          'API_KEY',
          'production',
          '--type',
          'invalid'
        );

        await expect(env(client)).resolves.toBe(1);
        const fullOutput = stripAnsi(client.stderr.getFullOutput());
        expect(fullOutput).toContain(
          'The `--type` option must be either `config` or `secret`'
        );
        expect(fullOutput).not.toContain('Value?');
      });

      it('does not ask for type twice after Config is selected', async () => {
        client.setArgv('env', 'add', 'API_KEY', 'production');
        const exitCodePromise = env(client);

        await expect(client.stderr).toOutput('Environment Variable type?');
        client.stdin.write('\x1B[B\n');
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('sk_live_example\n');

        await expect(exitCodePromise).resolves.toBe(0);
        const fullOutput = stripAnsi(client.stderr.getFullOutput());
        expect(fullOutput).toContain('looks like a credential');
        expect(fullOutput).not.toContain('Store this value as?');
      });

      it('rejects secret visibility on public-prefixed production keys', async () => {
        client.setArgv(
          'env',
          'add',
          'NEXT_PUBLIC_API_URL',
          'production',
          '--visibility',
          'secret',
          '--value',
          'https://example.com',
          '--yes'
        );
        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput('cannot be a Secret');
        expect(stripAnsi(client.stderr.getFullOutput())).toContain(
          '`--visibility` is deprecated. Use `--type` instead.'
        );
        await expect(exitCodePromise).resolves.toBe(2);
      });

      it('uses explicit --visibility when provided', async () => {
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const addSpy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);

        try {
          client.setArgv(
            'env',
            'add',
            'API_KEY',
            'production',
            '--visibility',
            'config',
            '--no-sensitive',
            '--value',
            'foo',
            '--yes'
          );
          const exitCodePromise = env(client);
          await expect(exitCodePromise).resolves.toBe(0);

          const call = addSpy.mock.calls[0] as unknown[];
          expect(call[8]).toBe('config');
          expect(stripAnsi(client.stderr.getFullOutput())).toContain(
            '`--visibility` is deprecated. Use `--type` instead.'
          );
        } finally {
          addSpy.mockRestore();
        }
      });

      it.each([
        undefined,
        '0',
        '1',
      ])('keeps --type payloads independent of the retired local override %s', async featureFlag => {
        const originalFlag = process.env.VERCEL_ENV_VAR_CONFIG_SECRET_UI;
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const addSpy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);

        try {
          if (featureFlag === undefined) {
            delete process.env.VERCEL_ENV_VAR_CONFIG_SECRET_UI;
          } else {
            process.env.VERCEL_ENV_VAR_CONFIG_SECRET_UI = featureFlag;
          }
          client.setArgv(
            'env',
            'add',
            'GENERIC_SETTING',
            'development',
            '--type',
            'secret',
            '--value',
            'foo',
            '--yes'
          );

          await expect(env(client)).resolves.toBe(0);
          const call = addSpy.mock.calls[0] as unknown[];
          expect(call[3]).toBe('sensitive');
          expect(call[8]).toBe('secret');
          const output = stripAnsi(client.stderr.getFullOutput());
          expect(output).toMatch(/^\s*Type\s+Secret$/m);
          expect(output).not.toMatch(/^\s*Visibility\s+/m);
        } finally {
          if (originalFlag === undefined) {
            delete process.env.VERCEL_ENV_VAR_CONFIG_SECRET_UI;
          } else {
            process.env.VERCEL_ENV_VAR_CONFIG_SECRET_UI = originalFlag;
          }
          addSpy.mockRestore();
        }
      });

      it('accepts matching type aliases with one deprecation warning', async () => {
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const addSpy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);

        try {
          client.setArgv(
            'env',
            'add',
            'GENERIC_SETTING',
            'production',
            '--type',
            'config',
            '--visibility',
            'config',
            '--value',
            'foo',
            '--yes'
          );

          await expect(env(client)).resolves.toBe(0);
          expect((addSpy.mock.calls[0] as unknown[])[8]).toBe('config');
          const output = stripAnsi(client.stderr.getFullOutput());
          expect(
            output.match(
              /`--visibility` is deprecated\. Use `--type` instead\./g
            )
          ).toHaveLength(1);
        } finally {
          addSpy.mockRestore();
        }
      });

      it('rejects conflicting type aliases before calling the API', async () => {
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const addSpy = vi.spyOn(addEnvRecordModule, 'default');

        try {
          client.setArgv(
            'env',
            'add',
            'GENERIC_SETTING',
            'production',
            '--type',
            'config',
            '--visibility',
            'secret',
            '--value',
            'foo',
            '--yes'
          );

          await expect(env(client)).resolves.toBe(1);
          expect(addSpy).not.toHaveBeenCalled();
          expect(stripAnsi(client.stderr.getFullOutput())).toContain(
            '`--type config` conflicts with `--visibility secret`'
          );
        } finally {
          addSpy.mockRestore();
        }
      });
    });

    describe('mixed Development + other Environments', () => {
      it('allows selecting all environments when the value is not sensitive', async () => {
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const spy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);

        client.setArgv('env', 'add', 'MIXED_TARGETS');
        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput('Environment Variable type?');
        client.stdin.write('\x1B[B\n'); // Select Config
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('testvalue\n');
        await expect(client.stderr).toOutput('Environments?');
        const outputWithInstructions = stripAnsi(client.stderr.getFullOutput());
        expect(outputWithInstructions).toContain(
          'Environments? <space> select, <enter> confirm, <a> toggle all, <i> invert'
        );
        expect(outputWithInstructions).not.toContain(
          'Environments?\n  (<space>'
        );
        // Select Production, Preview, and Development.
        client.stdin.write(' '); // toggle Production (first row)
        client.stdin.write('\x1B[B'); // down to Preview
        client.stdin.write(' '); // toggle Preview
        client.stdin.write('\x1B[B'); // down to Development
        client.stdin.write(' '); // toggle Development
        client.stdin.write('\r'); // submit
        await expect(exitCodePromise).resolves.toBe(0);

        expect(spy).toHaveBeenCalled();
        const [, , , type, , , targets] = spy.mock.calls[0] as unknown as [
          unknown,
          unknown,
          unknown,
          string,
          unknown,
          unknown,
          string[],
        ];
        expect(type).toBe('encrypted');
        expect(targets).toEqual(
          expect.arrayContaining(['production', 'preview', 'development'])
        );

        spy.mockRestore();
      });

      it('includes Development when the value is sensitive', async () => {
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const spy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);

        client.setArgv('env', 'add', 'SENSITIVE_MIXED');
        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput('Environment Variable type?');
        client.stdin.write('\n'); // Select Secret
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('testvalue\n');
        await expect(client.stderr).toOutput('Environments?');
        client.stdin.write(' '); // toggle Production
        client.stdin.write('\x1B[B'); // down to Preview
        client.stdin.write(' '); // toggle Preview
        client.stdin.write('\x1B[B'); // down to Development
        client.stdin.write(' '); // toggle Development
        client.stdin.write('\r'); // submit
        await expect(exitCodePromise).resolves.toBe(0);

        expect(spy).toHaveBeenCalled();
        const [, , , type, , , targets] = spy.mock.calls[0] as unknown as [
          unknown,
          unknown,
          unknown,
          string,
          unknown,
          unknown,
          string[],
        ];
        expect(type).toBe('sensitive');
        expect(targets).toEqual(
          expect.arrayContaining(['production', 'preview', 'development'])
        );

        spy.mockRestore();
      });
    });

    describe('team policy on', () => {
      it('does not limit non-sensitive adds to Development', async () => {
        const teamModule = await import(
          '../../../../src/util/teams/get-team-by-id-or-slug'
        );
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );

        const teamSpy = vi.spyOn(teamModule, 'default').mockResolvedValue({
          sensitiveEnvironmentVariablePolicy: 'on',
        } as any);
        const addSpy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);

        try {
          client.setArgv(
            'env',
            'add',
            'POLICY_DEV_ONLY',
            'production',
            '--value',
            'testvalue',
            '--no-sensitive',
            '--yes'
          );
          const exitCodePromise = env(client);
          await expect(exitCodePromise).resolves.toBe(0);

          expect(addSpy).toHaveBeenCalled();
          const [, , , type, , , targets] = addSpy.mock.calls[0] as unknown as [
            unknown,
            unknown,
            unknown,
            string,
            unknown,
            unknown,
            string[],
          ];
          expect(type).toBe('encrypted');
          expect(targets).toEqual(['production']);
        } finally {
          teamSpy.mockRestore();
          addSpy.mockRestore();
        }
      });
    });

    describe('--force', () => {
      it('tracks flag', async () => {
        client.setArgv(
          'env',
          'add',
          'FORCE_FLAG',
          'preview',
          'branchName',
          '--force'
        );
        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput('Environment Variable type?');
        client.stdin.write('\x1B[B\n'); // Select Config
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('testvalue\n');
        await expect(exitCodePromise).resolves.toBe(0);

        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          {
            key: `subcommand:add`,
            value: 'add',
          },
          {
            key: `argument:name`,
            value: '[REDACTED]',
          },
          {
            key: `argument:environment`,
            value: 'preview',
          },
          {
            key: `argument:git-branch`,
            value: '[REDACTED]',
          },
          {
            key: `flag:force`,
            value: 'TRUE',
          },
          { key: 'output:env-var-id', value: 'env_new' },
        ]);
      });
    });

    describe('--guidance', () => {
      it('tracks telemetry', async () => {
        client.setArgv(
          'env',
          'add',
          'FORCE_FLAG',
          'preview',
          'branchName',
          '--force',
          '--guidance'
        );
        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput('Environment Variable type?');
        client.stdin.write('\x1B[B\n'); // Select Config
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('testvalue\n');
        await expect(exitCodePromise).resolves.toBe(0);

        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          {
            key: `subcommand:add`,
            value: 'add',
          },
          {
            key: `argument:name`,
            value: '[REDACTED]',
          },
          {
            key: `argument:environment`,
            value: 'preview',
          },
          {
            key: `argument:git-branch`,
            value: '[REDACTED]',
          },
          {
            key: `flag:force`,
            value: 'TRUE',
          },
          {
            key: `flag:guidance`,
            value: 'TRUE',
          },
          { key: 'output:env-var-id', value: 'env_new' },
        ]);
        expect(client.stderr.getFullOutput()).toContain(
          [
            'Next steps:',
            '- List Environment Variables:',
            '  vercel env ls',
            '- Pull Development Environment Variables into .env.local:',
            '  vercel env pull',
          ].join('\n')
        );
      });
    });

    describe('--yes', () => {
      it('tracks telemetry', async () => {
        client.setArgv(
          'env',
          'add',
          'TEST_YES_FLAG',
          'preview',
          'branchName',
          '--yes'
        );
        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('testvalue\n');
        await expect(exitCodePromise).resolves.toBe(0);

        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          {
            key: `subcommand:add`,
            value: 'add',
          },
          {
            key: `argument:name`,
            value: '[REDACTED]',
          },
          {
            key: `argument:environment`,
            value: 'preview',
          },
          {
            key: `argument:git-branch`,
            value: '[REDACTED]',
          },
          {
            key: `flag:yes`,
            value: 'TRUE',
          },
          { key: 'output:env-var-id', value: 'env_new' },
        ]);
      });

      it('skips confirmation for empty value', async () => {
        client.setArgv(
          'env',
          'add',
          'EMPTY_VALUE_YES',
          'preview',
          'branchName',
          '--yes'
        );
        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('\n');
        await expect(client.stderr).toOutput('Value is empty');
        await expect(client.stderr).toOutput(
          '✓ Added           EMPTY_VALUE_YES'
        );
        await expect(exitCodePromise).resolves.toBe(0);
      });
    });

    describe('validation warnings', () => {
      it('warns for public prefix (informational)', async () => {
        client.setArgv(
          'env',
          'add',
          'NEXT_PUBLIC_TEST',
          'preview',
          'branchName'
        );
        const exitCodePromise = env(client);
        // Key warning shown early, before value entry
        await expect(client.stderr).toOutput(
          '`NEXT_PUBLIC_` exposes this value to anyone visiting your site'
        );
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('testvalue\n');
        await expect(exitCodePromise).resolves.toBe(0);
      });

      it('shows options for sensitive public key', async () => {
        client.setArgv(
          'env',
          'add',
          'NEXT_PUBLIC_API_KEY',
          'preview',
          'branchName'
        );
        const exitCodePromise = env(client);
        // Key warning shown early with options
        await expect(client.stderr).toOutput(
          '`NEXT_PUBLIC_` exposes `NEXT_PUBLIC_API_KEY` to anyone visiting your site'
        );
        const warningOutput = stripAnsi(client.stderr.getFullOutput());
        expect(warningOutput).toContain(
          '! `NEXT_PUBLIC_` exposes `NEXT_PUBLIC_API_KEY` to anyone visiting your site'
        );
        expect(warningOutput).not.toContain('WARNING!');
        await expect(client.stderr).toOutput(
          'How should this variable be stored?'
        );
        client.stdin.write('\x1B[B\n'); // Select Config and keep the public name
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('testvalue\n');
        await expect(exitCodePromise).resolves.toBe(0);
      });

      it('allows renaming to remove prefix for sensitive key', async () => {
        client.setArgv(
          'env',
          'add',
          'NEXT_PUBLIC_SECRET',
          'preview',
          'branchName'
        );
        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput(
          '`NEXT_PUBLIC_` exposes `NEXT_PUBLIC_SECRET` to anyone visiting your site'
        );
        await expect(client.stderr).toOutput(
          'How should this variable be stored?'
        );
        client.stdin.write('\n'); // Select Secret and rename
        await expect(client.stderr).toOutput('Renamed to SECRET');
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('testvalue\n');
        await expect(exitCodePromise).resolves.toBe(0);
      });

      it('does not warn that a renamed Secret still uses a custom SvelteKit public prefix', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          "export default { kit: { env: { publicPrefix: 'BROWSER_' } } };"
        );
        client.setArgv(
          'env',
          'add',
          'BROWSER_API_KEY',
          'preview',
          'branchName'
        );

        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput(
          '`BROWSER_` variables are exposed to the browser by this SvelteKit project.'
        );
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('credential-value\n');
        await expect(client.stderr).toOutput(
          'How should this variable be stored?'
        );
        client.stdin.write('\n'); // Keep private by removing the public prefix
        await expect(client.stderr).toOutput('Renamed to API_KEY');
        await expect(exitCodePromise).resolves.toBe(0);

        expect(stripAnsi(client.stderr.getFullOutput())).not.toContain(
          'the Secret type does not prevent that'
        );
      });

      it('removes each SvelteKit public prefix when it renames a Secret', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          "export default { kit: { env: { publicPrefix: 'BROWSER_' } } };"
        );
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const spy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);
        client.setArgv(
          'env',
          'add',
          'BROWSER_BROWSER_API_KEY',
          'preview',
          'branchName'
        );

        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput(
          '`BROWSER_` variables are exposed to the browser by this SvelteKit project.'
        );
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('credential-value\n');
        await expect(client.stderr).toOutput(
          'Keep private: rename to API_KEY and use Secret'
        );
        client.stdin.write('\n');
        await expect(client.stderr).toOutput('Renamed to API_KEY');
        await expect(exitCodePromise).resolves.toBe(0);

        expect(spy.mock.calls[0][3]).toBe('sensitive');
        expect(spy.mock.calls[0][4]).toBe('API_KEY');
        expect(stripAnsi(client.stderr.getFullOutput())).not.toContain(
          'rename to BROWSER_API_KEY'
        );

        spy.mockRestore();
      });

      it('suggests a rename that removes each SvelteKit public prefix', async () => {
        testProject.framework = 'sveltekit';
        await fs.writeFile(
          path.join(client.cwd, 'svelte.config.js'),
          "export default { kit: { env: { publicPrefix: 'BROWSER_' } } };"
        );
        client.setArgv(
          'env',
          'add',
          'BROWSER_BROWSER_API_KEY',
          'production',
          '--value',
          'credential-value',
          '--yes'
        );

        await expect(env(client)).resolves.toBe(1);
        const fullOutput = stripAnsi(client.stderr.getFullOutput());
        expect(fullOutput).toContain(
          'Choose explicitly: rename to `API_KEY` with `--type secret`'
        );
        expect(fullOutput).toContain('env add API_KEY ');
        expect(fullOutput).not.toContain('env add BROWSER_API_KEY ');
      });

      it('warns for quoted value and allows continue', async () => {
        client.setArgv('env', 'add', 'QUOTED_VALUE', 'preview', 'branchName');
        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput('Environment Variable type?');
        client.stdin.write('\x1B[B\n'); // Select Config
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('"my-value"\n');
        await expect(client.stderr).toOutput('includes surrounding quotes');
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('\n'); // Select "Leave as is"
        await expect(exitCodePromise).resolves.toBe(0);
      });

      it('allows re-entering value when warned', async () => {
        client.setArgv('env', 'add', 'REENTER_VALUE', 'preview', 'branchName');
        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput('Environment Variable type?');
        client.stdin.write('\x1B[B\n'); // Select Config
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('"quoted"\n');
        await expect(client.stderr).toOutput('includes surrounding quotes');
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('\x1B[B\n'); // Select Re-enter
        await expect(client.stderr).toOutput('Value? Re-enter');
        // Wait for the new value prompt. Typed before it shows, the value
        // goes to the closing select and is lost, and the test hangs.
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('clean-value\n');
        await expect(exitCodePromise).resolves.toBe(0);
      });

      it('offers trim option for whitespace warnings', async () => {
        client.setArgv(
          'env',
          'add',
          'WHITESPACE_VALUE',
          'preview',
          'branchName'
        );
        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput('Environment Variable type?');
        client.stdin.write('\x1B[B\n'); // Select Config
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write(' spaced \n');
        await expect(client.stderr).toOutput('starts and ends with whitespace');
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('\x1B[B\x1B[B\n'); // Select Trim
        await expect(client.stderr).toOutput('Trimmed whitespace');
        await expect(exitCodePromise).resolves.toBe(0);
      });

      it('re-validates trimmed value when it becomes empty', async () => {
        client.setArgv('env', 'add', 'TRIMMED_EMPTY', 'preview', 'branchName');
        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput('Environment Variable type?');
        client.stdin.write('\x1B[B\n'); // Select Config
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('   \n'); // Whitespace only
        await expect(client.stderr).toOutput('starts and ends with whitespace');
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('\x1B[B\x1B[B\n'); // Select Trim
        await expect(client.stderr).toOutput('Trimmed whitespace');
        // After trimming, value becomes empty - should show empty warning
        await expect(client.stderr).toOutput('Value is empty');
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('\n'); // Leave as is
        await expect(exitCodePromise).resolves.toBe(0);
      });

      it('treats a nested public prefix as explicitly public', async () => {
        client.setArgv(
          'env',
          'add',
          'NEXT_PUBLIC_NEXT_PUBLIC_SECRET',
          'preview',
          'branchName'
        );
        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput(
          '`NEXT_PUBLIC_` exposes this value to anyone visiting your site'
        );
        await expect(client.stderr).toOutput('Value?');
        client.stdin.write('testvalue\n');
        await expect(exitCodePromise).resolves.toBe(0);
        const warningOutput = stripAnsi(client.stderr.getFullOutput());
        expect(warningOutput).not.toContain('Variable name?');
        expect(warningOutput).not.toContain('Renamed to');
      });
    });

    describe('[environment]', () => {
      it('rejects a custom environment passed as an argument and redacts it in telemetry', async () => {
        testProject.customEnvironments = [
          {
            id: 'env_1234abcd5678efgh',
            slug: 'custom-env-name',
            createdAt: 1717176548879,
            updatedAt: 1717176548879,
            type: 'preview',
            description: '',
            branchMatcher: {
              type: 'endsWith',
              pattern: 'custom',
            },
          },
        ];
        const envName = 'environment-variable';
        try {
          client.setArgv('env', 'add', envName, 'custom-env-name');
          const exitCode = await env(client);
          expect(exitCode).toEqual(2);
          const stderr = client.stderr.getFullOutput();
          expect(stderr).toContain('Use --environment for custom environments');
          expect(stderr).not.toContain('custom-env-name');
          expect(envs.find(currentEnv => currentEnv.key === envName)).toBe(
            undefined
          );

          expect(client.telemetryEventStore).toHaveTelemetryEvents([
            {
              key: `subcommand:add`,
              value: 'add',
            },
            {
              key: `argument:name`,
              value: '[REDACTED]',
            },
            {
              key: `argument:environment`,
              value: '[REDACTED]',
            },
          ]);
        } finally {
          const savedEnvIndex = envs.findIndex(
            currentEnv => currentEnv.key === envName
          );
          if (savedEnvIndex !== -1) {
            envs.splice(savedEnvIndex, 1);
          }
        }
      });

      it('errors on an unknown environment name', async () => {
        client.setArgv('env', 'add', 'environment-variable', 'custom-env-name');
        const exitCodePromise = env(client);
        await expect(client.stderr).toOutput(
          'The environment argument accepts only production, preview, or development.'
        );
        await expect(exitCodePromise).resolves.toEqual(2);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain('--value');
        expect(stderr).not.toContain('custom-env-name');
      });

      it('rejects a value passed as the second argument without echoing it', async () => {
        const secret = 'S3cr3t!Value#1';
        client.setArgv('env', 'add', 'MY_SECRET', secret);
        const exitCode = await env(client);
        expect(exitCode).toEqual(2);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          'The environment argument accepts only production, preview, or development.'
        );
        expect(stderr).toContain('--value "<value>"');
        expect(stderr).not.toContain(secret);
        expect(client.stdout.getFullOutput()).not.toContain(secret);
      });

      it('reports a value passed as the second argument as JSON without echoing it', async () => {
        const secret = 'S3cr3t!Value#1';
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        client.nonInteractive = true;
        client.setArgv('env', 'add', 'MY_SECRET', secret, '--yes');

        await expect(env(client)).rejects.toThrow('exit');
        const stdout = client.stdout.getFullOutput();
        expect(JSON.parse(stdout)).toMatchObject({
          status: 'error',
          reason: 'invalid_arguments',
          next: [{ command: expect.stringContaining('--value "<value>"') }],
        });
        expect(stdout).not.toContain(secret);
        expect(client.stderr.getFullOutput()).not.toContain(secret);
        exitSpy.mockRestore();
      });

      it('does not echo a slug-like value passed as the second argument in non-interactive mode', async () => {
        const secret = 's3cr3t-value-123';
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        client.nonInteractive = true;
        client.setArgv('env', 'add', 'MY_SECRET', secret, '--yes');

        await expect(env(client)).rejects.toThrow('exit');
        const stdout = client.stdout.getFullOutput();
        expect(JSON.parse(stdout)).toMatchObject({
          status: 'error',
          reason: 'invalid_arguments',
        });
        expect(stdout).not.toContain(secret);
        expect(client.stderr.getFullOutput()).not.toContain(secret);
        exitSpy.mockRestore();
      });

      it('does not echo a slug-like value in the public-prefix credential suggestions', async () => {
        const secret = 's3cr3t-value-123';
        client.setArgv('env', 'add', 'NEXT_PUBLIC_API_KEY', secret, '--yes');
        const exitCode = await env(client);
        expect(exitCode).toEqual(2);
        expect(client.stderr.getFullOutput()).not.toContain(secret);
        expect(client.stdout.getFullOutput()).not.toContain(secret);
      });

      it('rejects a typo in a positional environment list without echoing it', async () => {
        client.setArgv('env', 'add', 'MY_VAR', 'production,stagng', '--yes');
        const exitCode = await env(client);
        expect(exitCode).toEqual(2);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          'accepts only production, preview, or development'
        );
        expect(stderr).not.toContain('stagng');
      });

      describe('[gitBranch]', () => {
        it('should allow `gitBranch` to be passed', async () => {
          client.setArgv(
            'env',
            'add',
            'REDIS_CONNECTION_STRING',
            'preview',
            'branchName'
          );
          const exitCodePromise = env(client);
          await expect(client.stderr).toOutput('Environment Variable type?');
          client.stdin.write('\x1B[B\n'); // Select Config
          await expect(client.stderr).toOutput('Value?');
          client.stdin.write('testvalue\n');
          await expect(client.stderr).toOutput(
            '✓ Added           REDIS_CONNECTION_STRING'
          );
          await expect(client.stderr).toOutput('Type            Config');
          const exitCode = await exitCodePromise;
          expect(exitCode, 'exit code for "env"').toEqual(0);
          expect(stripAnsi(client.stderr.getFullOutput())).toMatch(
            /\n✓ Added\s+REDIS_CONNECTION_STRING\n\s{0,2}Project\s+\S+\/vercel-env-pull\n\s{0,2}Environments\s+Preview\n\s{0,2}Branch\s+branchName\n\s{0,2}Type\s+Config\n/
          );
        });

        it('tracks telemetry events', async () => {
          client.setArgv(
            'env',
            'add',
            'TELEMETRY_EVENTS',
            'preview',
            'branchName'
          );
          const exitCodePromise = env(client);
          await expect(client.stderr).toOutput('Environment Variable type?');
          client.stdin.write('\x1B[B\n'); // Select Config
          await expect(client.stderr).toOutput('Value?');
          client.stdin.write('testvalue\n');
          await expect(exitCodePromise).resolves.toEqual(0);

          expect(client.telemetryEventStore).toHaveTelemetryEvents([
            {
              key: `subcommand:add`,
              value: 'add',
            },
            {
              key: `argument:name`,
              value: '[REDACTED]',
            },
            {
              key: `argument:environment`,
              value: 'preview',
            },
            {
              key: `argument:git-branch`,
              value: '[REDACTED]',
            },
            { key: 'output:env-var-id', value: 'env_new' },
          ]);
        });

        it('accepts a Git branch with --git-branch', async () => {
          const addEnvRecordModule = await import(
            '../../../../src/util/env/add-env-record'
          );
          const spy = vi
            .spyOn(addEnvRecordModule, 'default')
            .mockResolvedValue(undefined);

          client.setArgv(
            'env',
            'add',
            'GIT_BRANCH_OPTION',
            'preview',
            '--git-branch',
            'branchName',
            '--value',
            'testvalue',
            '--no-sensitive',
            '--yes'
          );

          await expect(env(client)).resolves.toEqual(0);
          expect(spy.mock.calls[0][7]).toBe('branchName');
          expect(client.telemetryEventStore).toHaveTelemetryEvents([
            { key: 'subcommand:add', value: 'add' },
            { key: 'argument:name', value: '[REDACTED]' },
            { key: 'argument:environment', value: 'preview' },
            { key: 'option:git-branch', value: '[REDACTED]' },
            { key: 'option:value', value: '[REDACTED]' },
            { key: 'flag:no-sensitive', value: 'TRUE' },
            { key: 'flag:yes', value: 'TRUE' },
          ]);

          spy.mockRestore();
        });

        it('rejects a branch provided as both a flag and positional argument', async () => {
          client.setArgv(
            'env',
            'add',
            'DUPLICATE_BRANCH',
            'preview',
            'legacy-branch',
            '--git-branch',
            'flag-branch'
          );

          const exitCode = await env(client);

          expect(exitCode).toEqual(2);
          await expect(client.stderr).toOutput(
            "Can't use a Git branch argument with --git-branch. Use --git-branch."
          );
        });

        it('adds to the environment and Git branch given with --environment and --git-branch', async () => {
          const addEnvRecordModule = await import(
            '../../../../src/util/env/add-env-record'
          );
          const spy = vi
            .spyOn(addEnvRecordModule, 'default')
            .mockResolvedValue(undefined);

          client.setArgv(
            'env',
            'add',
            'FLAG_ENVIRONMENT',
            '--environment',
            'preview',
            '--git-branch',
            'branchName',
            '--value',
            'testvalue',
            '--no-sensitive',
            '--yes'
          );

          await expect(env(client)).resolves.toEqual(0);
          expect(spy.mock.calls[0][6]).toEqual(['preview']);
          expect(spy.mock.calls[0][7]).toBe('branchName');
          expect(client.stderr.getFullOutput()).not.toContain('deprecated');
          expect(client.telemetryEventStore).toHaveTelemetryEvents([
            { key: 'subcommand:add', value: 'add' },
            { key: 'argument:name', value: '[REDACTED]' },
            { key: 'option:environment', value: 'preview' },
            { key: 'option:git-branch', value: '[REDACTED]' },
            { key: 'option:value', value: '[REDACTED]' },
            { key: 'flag:no-sensitive', value: 'TRUE' },
            { key: 'flag:yes', value: 'TRUE' },
          ]);

          spy.mockRestore();
        });

        it('accepts a repeated and comma-separated -e', async () => {
          const addEnvRecordModule = await import(
            '../../../../src/util/env/add-env-record'
          );
          const spy = vi
            .spyOn(addEnvRecordModule, 'default')
            .mockResolvedValue(undefined);

          client.setArgv(
            'env',
            'add',
            'REPEATED_ENVIRONMENT',
            '-e',
            'production',
            '-e',
            'preview,development',
            '--value',
            'testvalue',
            '--no-sensitive',
            '--yes'
          );

          await expect(env(client)).resolves.toEqual(0);
          expect(spy.mock.calls[0][6]).toEqual([
            'production',
            'preview',
            'development',
          ]);

          spy.mockRestore();
        });

        it('keeps the environment and Git branch arguments working with deprecation warnings', async () => {
          const addEnvRecordModule = await import(
            '../../../../src/util/env/add-env-record'
          );
          const spy = vi
            .spyOn(addEnvRecordModule, 'default')
            .mockResolvedValue(undefined);

          client.setArgv(
            'env',
            'add',
            'LEGACY_ARGUMENTS',
            'preview',
            'branchName',
            '--value',
            'testvalue',
            '--no-sensitive',
            '--yes'
          );

          await expect(env(client)).resolves.toEqual(0);
          expect(spy.mock.calls[0][6]).toEqual(['preview']);
          expect(spy.mock.calls[0][7]).toBe('branchName');
          const stderr = client.stderr.getFullOutput();
          expect(stderr).toContain(
            'The environment argument is deprecated. Use --environment.'
          );
          expect(stderr).toContain(
            'The Git branch argument is deprecated. Use --git-branch.'
          );

          spy.mockRestore();
        });

        it('rejects an environment provided as both a flag and positional argument', async () => {
          client.setArgv(
            'env',
            'add',
            'DUPLICATE_ENVIRONMENT',
            'preview',
            '--environment',
            'production',
            '--value',
            'testvalue',
            '--yes'
          );

          const exitCode = await env(client);

          expect(exitCode).toEqual(2);
          await expect(client.stderr).toOutput(
            "Can't use an environment argument with --environment."
          );
        });

        it('reports an environment given both ways as JSON in non-interactive mode', async () => {
          const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
            throw new Error('exit');
          });
          client.nonInteractive = true;
          client.setArgv(
            'env',
            'add',
            'DUPLICATE_ENVIRONMENT',
            'preview',
            '--environment',
            'production',
            '--value',
            'testvalue',
            '--yes'
          );

          await expect(env(client)).rejects.toThrow('exit');
          expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
            status: 'error',
            reason: 'invalid_arguments',
          });

          exitSpy.mockRestore();
        });

        it('names --environment when stdin has no environment', async () => {
          client.stdin.isTTY = false;
          client.setArgv('env', 'add', 'STDIN_NO_ENVIRONMENT');
          const exitCodePromise = env(client);
          setImmediate(() => client.stdin.emit('data', 'value-via-stdin'));

          await expect(exitCodePromise).resolves.toEqual(2);
          expect(client.stderr.getFullOutput()).toContain(
            "Can't read the value from stdin without a name and --environment."
          );
        });

        it('uses all Preview branches without prompting when --yes is set', async () => {
          const addEnvRecordModule = await import(
            '../../../../src/util/env/add-env-record'
          );
          const spy = vi
            .spyOn(addEnvRecordModule, 'default')
            .mockResolvedValue(undefined);

          client.setArgv(
            'env',
            'add',
            'ALL_PREVIEW_BRANCHES',
            'preview',
            '--value',
            'testvalue',
            '--no-sensitive',
            '--yes'
          );

          await expect(env(client)).resolves.toEqual(0);
          expect(spy.mock.calls[0][7]).toBeUndefined();
          expect(stripAnsi(client.stderr.getFullOutput())).not.toContain(
            'Git branch?'
          );

          spy.mockRestore();
        });
      });
    });

    describe('non-interactive mode', () => {
      it('strips a trailing newline from single-line stdin values', async () => {
        const cwd = setupUnitFixture('vercel-env-pull');
        client.cwd = cwd;
        client.stdin.isTTY = false;
        const envName = 'STDIN_SINGLE_LINE_TRIMMED';

        try {
          client.setArgv('env', 'add', envName, 'production');
          const exitCodePromise = env(client);
          setImmediate(() => client.stdin.emit('data', 'my-api-key\n'));

          await expect(client.stderr).toOutput(
            'Removed trailing newline from stdin input'
          );
          await expect(exitCodePromise).resolves.toBe(0);

          const savedEnv = envs.find(currentEnv => currentEnv.key === envName);
          expect(savedEnv?.value).toBe('my-api-key');
        } finally {
          const savedEnvIndex = envs.findIndex(
            currentEnv => currentEnv.key === envName
          );
          if (savedEnvIndex !== -1) {
            envs.splice(savedEnvIndex, 1);
          }
        }
      });

      it('outputs action_required when name is missing', async () => {
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        client.nonInteractive = true;
        client.setArgv('env', 'add', '--non-interactive');
        const exitCodePromise = env(client);

        await expect(exitCodePromise).rejects.toThrow('exit');
        expect(logSpy).toHaveBeenCalled();
        const payload = JSON.parse(
          logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
        );
        expect(payload).toMatchObject({
          status: 'action_required',
          reason: 'missing_requirements',
          missing: expect.arrayContaining(['missing_name']),
          message: expect.stringMatching(/required|name|Example/),
          next: expect.any(Array),
        });
        expect(payload.next.length).toBeGreaterThanOrEqual(1);
        expect(payload.next[0].command).not.toMatch(/\u001b|\[\d+m/);
        expect(payload.next[0].command).toMatch(/env add/);
        expect(payload.next[0].command).toContain('--non-interactive');

        exitSpy.mockRestore();
        logSpy.mockRestore();
      });

      it('outputs JSON with link then add when not linked (non-interactive)', async () => {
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

        client.nonInteractive = true;
        client.stdin.isTTY = false;
        client.setArgv(
          'env',
          'add',
          'NOT_LINKED_VAR',
          'preview',
          '--yes',
          '--cwd=../../../test-custom-deployment-id',
          '--non-interactive'
        );
        const exitCodePromise = env(client);
        setImmediate(() => client.stdin.emit('data', 'value-via-stdin'));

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
        expect(payload.next[0].command).toMatch(/link/);
        expect(payload.next[0].command).toContain('--scope');
        expect(payload.next[0].command).toContain('<scope>');
        expect(payload.next[0].command).not.toMatch(/--value/);
        expect(payload.next[1].command).toMatch(/env add/);
        expect(payload.next[1].command).toContain('--git-branch <BRANCH>');
        expect(payload.next[1].command).toContain(
          '--cwd=../../../test-custom-deployment-id'
        );
        expect(payload.next[1].command).toContain('--non-interactive');

        exitSpy.mockRestore();
        logSpy.mockRestore();
        vi.restoreAllMocks();
      });

      it('keeps env-only options out of the link suggestion when not linked', async () => {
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

        client.nonInteractive = true;
        client.setArgv(
          'env',
          'add',
          'VAR',
          '-e',
          'preview',
          '--git-branch',
          'feat-1',
          '--type',
          'config',
          '--value',
          'secret',
          '--yes',
          '--cwd=/tmp',
          '--non-interactive'
        );

        await expect(env(client)).rejects.toThrow('exit');
        const payload = JSON.parse(
          logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
        );
        const [linkCommand, retryCommand] = payload.next.map(
          (next: { command: string }) => next.command
        );
        expect(linkCommand).toMatch(/vercel link --scope <scope>/);
        expect(linkCommand).toContain('--cwd=/tmp');
        expect(linkCommand).not.toMatch(
          /--environment|-e |--git-branch|feat-1/
        );
        expect(retryCommand).toMatch(
          /env add VAR -e preview --git-branch feat-1/
        );

        exitSpy.mockRestore();
        logSpy.mockRestore();
        vi.restoreAllMocks();
      });

      it('when not linked, link next command does not include --value (env-add only)', async () => {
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

        client.nonInteractive = true;
        client.setArgv(
          'env',
          'add',
          'VAR',
          'preview',
          '--value',
          'secret',
          '--yes',
          '--cwd=/tmp',
          '--non-interactive'
        );
        const exitCodePromise = env(client);

        await expect(exitCodePromise).rejects.toThrow('exit');
        const payload = JSON.parse(
          logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
        );
        expect(payload.next[0].command).toMatch(/link/);
        expect(payload.next[0].command).not.toMatch(/--value|secret/);
        expect(payload.next[1].command).toMatch(/env add/);
        expect(payload.next[1].command).toContain('--value');
        expect(payload.next[1].command).not.toContain('secret');
        expect(payload.next[1].command).toContain('--value "<value>"');

        exitSpy.mockRestore();
        logSpy.mockRestore();
        vi.restoreAllMocks();
      });

      it('outputs action_required when name is missing and preserves --cwd in next command', async () => {
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        client.nonInteractive = true;
        client.setArgv(
          'env',
          'add',
          '--cwd=../../../test-custom-deployment-id',
          '--non-interactive'
        );
        const exitCodePromise = env(client);

        await expect(exitCodePromise).rejects.toThrow('exit');
        const payload = JSON.parse(
          logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
        );
        expect(payload.next[0].command).toContain(
          '--cwd=../../../test-custom-deployment-id'
        );
        expect(payload.next[0].command).toContain('--non-interactive');

        exitSpy.mockRestore();
        logSpy.mockRestore();
      });

      it('outputs action_required for sensitive public key without --yes (missing value reported first)', async () => {
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        client.nonInteractive = true;
        client.setArgv(
          'env',
          'add',
          'NEXT_PUBLIC_API_KEY',
          'preview',
          'branchName'
        );
        const exitCodePromise = env(client);

        await expect(exitCodePromise).rejects.toThrow('exit');
        expect(logSpy).toHaveBeenCalled();
        const payload = JSON.parse(
          logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
        );
        // All missing args reported in one shot; value is missing so we get missing_requirements first
        expect(payload).toMatchObject({
          status: 'action_required',
          reason: 'missing_requirements',
          missing: expect.arrayContaining(['missing_value']),
          message: expect.stringMatching(/required|--value|Example/),
          next: expect.any(Array),
        });

        exitSpy.mockRestore();
        logSpy.mockRestore();
      });

      it('outputs action_required when value would be prompted without stdin or --value', async () => {
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        client.nonInteractive = true;
        client.setArgv('env', 'add', 'SOME_VAR', 'production');
        const exitCodePromise = env(client);

        await expect(exitCodePromise).rejects.toThrow('exit');
        expect(logSpy).toHaveBeenCalled();
        const payload = JSON.parse(
          logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
        );
        expect(payload).toMatchObject({
          status: 'action_required',
          reason: 'missing_requirements',
          missing: expect.arrayContaining(['missing_value']),
          message: expect.stringMatching(/--value|stdin|required|Example/),
          next: expect.any(Array),
        });

        exitSpy.mockRestore();
        logSpy.mockRestore();
      });

      it('missing_value next command does not duplicate --yes', async () => {
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        client.nonInteractive = true;
        client.setArgv(
          'env',
          'add',
          'test1',
          'preview',
          '--yes',
          '--cwd=../../../test-custom-deployment-id',
          '--non-interactive'
        );
        const exitCodePromise = env(client);

        await expect(exitCodePromise).rejects.toThrow('exit');
        const payload = JSON.parse(
          logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
        );
        expect(payload.reason).toBe('missing_requirements');
        expect(payload.missing).toContain('missing_value');
        const cmd = payload.next[0].command;
        expect(cmd).not.toMatch(/--yes\s+--yes/);
        expect(cmd).toContain('--yes');
        expect(cmd).toContain('--value "<value>"');

        exitSpy.mockRestore();
        logSpy.mockRestore();
      });

      it('uses --value with preview and no branch as all Preview branches', async () => {
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        client.nonInteractive = true;
        client.setArgv(
          'env',
          'add',
          'PREVIEW_VAR',
          'preview',
          '--value',
          'my-secret-value',
          '--yes'
        );
        const exitCodePromise = env(client);

        await expect(exitCodePromise).resolves.toBe(0);
        expect(logSpy).not.toHaveBeenCalled();
        expect(client.stderr.getFullOutput()).toContain(
          'Environments    Preview'
        );
        expect(client.stderr.getFullOutput()).not.toContain('my-secret-value');

        exitSpy.mockRestore();
        logSpy.mockRestore();
      });

      it('uses --environment preview and no branch as all Preview branches', async () => {
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        client.nonInteractive = true;
        client.setArgv(
          'env',
          'add',
          'PREVIEW_VAR',
          '--environment',
          'preview',
          '--value',
          'my-secret-value',
          '--yes'
        );
        const exitCodePromise = env(client);

        await expect(exitCodePromise).resolves.toBe(0);
        expect(logSpy).not.toHaveBeenCalled();
        expect(client.stderr.getFullOutput()).toContain(
          'Environments    Preview'
        );

        exitSpy.mockRestore();
        logSpy.mockRestore();
      });

      it('suggests --environment when the environment is missing', async () => {
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        client.nonInteractive = true;
        client.setArgv(
          'env',
          'add',
          'NO_ENVIRONMENT',
          '--value',
          'value',
          '--yes'
        );
        const exitCodePromise = env(client);

        await expect(exitCodePromise).rejects.toThrow('exit');
        const payload = JSON.parse(
          logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
        );
        for (const { command } of payload.next) {
          expect(command).toMatch(/env add NO_ENVIRONMENT --environment /);
        }

        exitSpy.mockRestore();
        logSpy.mockRestore();
      });

      it('uses stdin with preview and no branch as all Preview branches', async () => {
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        client.nonInteractive = true;
        client.stdin.isTTY = false;
        client.setArgv('env', 'add', 'PREVIEW_VAR', 'preview', '--yes');
        const exitCodePromise = env(client);
        setImmediate(() => client.stdin.emit('data', 'value-via-stdin'));

        await expect(exitCodePromise).resolves.toBe(0);
        expect(logSpy).not.toHaveBeenCalled();
        expect(client.stderr.getFullOutput()).toContain(
          'Environments    Preview'
        );
        expect(client.stderr.getFullOutput()).not.toContain('value-via-stdin');

        exitSpy.mockRestore();
        logSpy.mockRestore();
      });

      it('preserves --git-branch in the missing-value suggestion', async () => {
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        client.nonInteractive = true;
        client.setArgv(
          'env',
          'add',
          'PREVIEW_WITH_FLAG',
          'preview',
          '--git-branch',
          'feat/test',
          '--yes'
        );
        const exitCodePromise = env(client);

        await expect(exitCodePromise).rejects.toThrow('exit');
        expect(logSpy).toHaveBeenCalled();
        const payload = JSON.parse(
          logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
        );
        expect(payload.reason).toBe('missing_requirements');
        expect(payload.missing).toContain('missing_value');
        expect(payload.missing).not.toContain('git_branch_required');
        expect(payload.next[0].command).toContain('--git-branch feat/test');

        exitSpy.mockRestore();
        logSpy.mockRestore();
      });

      it('does not output git_branch_required when branch is passed as third argument for preview', async () => {
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        client.nonInteractive = true;
        client.setArgv(
          'env',
          'add',
          'PREVIEW_WITH_FLAG',
          'preview',
          'feat/test',
          '--yes'
        );
        const exitCodePromise = env(client);

        await expect(exitCodePromise).rejects.toThrow('exit');
        expect(logSpy).toHaveBeenCalled();
        const payload = JSON.parse(
          logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
        );
        expect(payload.reason).toBe('missing_requirements');
        expect(payload.missing).toContain('missing_value');
        expect(payload.missing).not.toContain('git_branch_required');

        exitSpy.mockRestore();
        logSpy.mockRestore();
      });

      it('outputs API errors (e.g. branch not found) as JSON in non-interactive mode', async () => {
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        vi.spyOn(addEnvRecordModule, 'default').mockRejectedValue(
          Object.assign(
            new Error(
              'Branch "branch" not found in the connected Git repository (400)'
            ),
            {
              status: 400,
              serverMessage:
                'Branch "branch" not found in the connected Git repository',
            }
          )
        );

        client.nonInteractive = true;
        client.setArgv(
          'env',
          'add',
          'MY_VAR',
          'preview',
          'branch',
          '--value',
          'secret',
          '--yes',
          '--non-interactive'
        );
        client.cwd = setupUnitFixture('vercel-env-pull');

        const exitCodePromise = env(client);

        await expect(exitCodePromise).rejects.toThrow('exit');
        const payload = JSON.parse(
          logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
        );
        expect(payload).toMatchObject({
          status: 'error',
          reason: 'branch_not_found',
          message: expect.stringMatching(/Branch.*not found/),
          hint: expect.stringContaining('Push branch to the remote'),
          data: {
            remoteMessage:
              'Branch "branch" not found in the connected Git repository',
          },
        });
        expect(payload.hint).toContain('omit --git-branch');
        expect(payload.next[0].command).toContain('--git-branch branch');
        expect(payload.next[0].command).toContain('--value "<value>"');
        expect(payload.next[1].command).not.toContain('--git-branch');
        expect(JSON.stringify(payload)).not.toContain('secret');

        vi.restoreAllMocks();
        exitSpy.mockRestore();
        logSpy.mockRestore();
      });

      it('explains a missing branch in human output', async () => {
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        vi.spyOn(addEnvRecordModule, 'default').mockRejectedValue(
          Object.assign(
            new Error(
              'Branch "feat/missing" not found in the connected Git repository (400)'
            ),
            {
              status: 400,
              serverMessage:
                'Branch "feat/missing" not found in the connected Git repository',
            }
          )
        );

        client.setArgv(
          'env',
          'add',
          'MY_VAR',
          '--environment',
          'preview',
          '--git-branch',
          'feat/missing',
          '--value',
          'secret',
          '--yes'
        );
        client.cwd = setupUnitFixture('vercel-env-pull');

        const exitCode = await env(client);

        expect(exitCode).toBe(1);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          'Branch feat/missing was not found in the connected Git repository.'
        );
        expect(stderr).toContain('Push feat/missing to the remote');
        expect(stderr).not.toContain('(400)');
        expect(stderr).not.toContain('secret');
        vi.restoreAllMocks();
      });

      it('does not treat other branch errors as branch_not_found', async () => {
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(addEnvRecordModule, 'default').mockRejectedValue(
          Object.assign(new Error('Branch name is invalid (400)'), {
            status: 400,
            serverMessage: 'Branch name is invalid',
          })
        );

        client.nonInteractive = true;
        client.setArgv(
          'env',
          'add',
          'MY_VAR',
          '--environment',
          'preview',
          '--git-branch',
          'bad..name',
          '--value',
          'secret',
          '--yes',
          '--non-interactive'
        );
        client.cwd = setupUnitFixture('vercel-env-pull');

        await expect(env(client)).rejects.toThrow('exit');
        const payload = JSON.parse(
          logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
        );
        expect(payload.message).toBe('Branch name is invalid');
        expect(payload.reason).toBe('api_error');
        expect(payload.hint).toBeUndefined();
        expect(payload.next).toBeUndefined();

        vi.restoreAllMocks();
        exitSpy.mockRestore();
        logSpy.mockRestore();
      });

      it('keeps --type and its value in branch-not-found retry commands', async () => {
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(addEnvRecordModule, 'default').mockRejectedValue(
          Object.assign(
            new Error(
              'Branch "feat/missing" not found in the connected Git repository (400)'
            ),
            {
              status: 400,
              serverMessage:
                'Branch "feat/missing" not found in the connected Git repository',
            }
          )
        );

        client.nonInteractive = true;
        client.setArgv(
          'env',
          'add',
          'MY_VAR',
          '--environment',
          'preview',
          '--git-branch',
          'feat/missing',
          '--type',
          'config',
          '--value',
          'secret',
          '--yes',
          '--non-interactive'
        );
        client.cwd = setupUnitFixture('vercel-env-pull');

        await expect(env(client)).rejects.toThrow('exit');
        const payload = JSON.parse(
          logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
        );
        expect(payload.reason).toBe('branch_not_found');
        for (const step of payload.next) {
          expect(step.command).toContain('--type config');
          expect(step.command).not.toMatch(/--type(?! config)/);
          expect(step.command).not.toContain('secret');
        }

        vi.restoreAllMocks();
        exitSpy.mockRestore();
        logSpy.mockRestore();
      });

      it.each([
        [
          'Production secrets must be in their own environment group.',
          'production_secret_must_be_separate',
          'separate Production and non-Production variables with different values',
        ],
        [
          'Production secrets must use a different value than Preview secrets.',
          'production_secret_requires_different_value',
          'Use different Secret values for Production and non-Production',
        ],
      ] as const)('classifies Production Secret policy errors: %s', async (serverMessage, expectedReason, expectedRecovery) => {
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const addSpy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockRejectedValue(
            Object.assign(new Error(serverMessage), {
              status: 400,
              serverMessage,
            })
          );
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        try {
          client.nonInteractive = true;
          client.setArgv(
            'env',
            'add',
            'API_KEY',
            'preview',
            'feature/test',
            '--type',
            'secret',
            '--value',
            'updated-secret',
            '--yes',
            '--non-interactive'
          );
          client.cwd = setupUnitFixture('vercel-env-pull');

          await expect(env(client)).rejects.toThrow('exit');
          const payload = JSON.parse(
            logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
          );
          expect(payload).toMatchObject({
            status: 'error',
            reason: expectedReason,
            message: expect.stringContaining(expectedRecovery),
          });
        } finally {
          addSpy.mockRestore();
          exitSpy.mockRestore();
          logSpy.mockRestore();
        }
      });

      it('does not wait on stdin when --value is given', async () => {
        const readStandardInputModule = await import(
          '../../../../src/util/input/read-standard-input'
        );
        // A stdin that never sends data or ends.
        const readSpy = vi
          .spyOn(readStandardInputModule, 'default')
          .mockReturnValue(new Promise<string>(() => {}));
        const envName = 'VALUE_FLAG_OPEN_STDIN';
        client.nonInteractive = true;
        client.stdin.isTTY = false;
        client.setArgv(
          'env',
          'add',
          envName,
          '--environment',
          'production',
          '--value',
          'testvalue',
          '--yes'
        );

        try {
          const result = await Promise.race([
            env(client),
            new Promise(resolve => setTimeout(resolve, 2000, 'still waiting')),
          ]);
          expect(result).toEqual(0);
          expect(readSpy).not.toHaveBeenCalled();
          expect(envs.find(e => e.key === envName)?.value).toBe('testvalue');
        } finally {
          readSpy.mockRestore();
          const savedEnvIndex = envs.findIndex(e => e.key === envName);
          if (savedEnvIndex !== -1) {
            envs.splice(savedEnvIndex, 1);
          }
        }
      });

      it('uses --value over piped stdin', async () => {
        const envName = 'VALUE_FLAG_AND_STDIN';
        client.nonInteractive = true;
        client.stdin.isTTY = false;
        client.setArgv(
          'env',
          'add',
          envName,
          '--environment',
          'production',
          '--value',
          'from-flag',
          '--yes'
        );

        try {
          const exitCodePromise = env(client);
          setImmediate(() => client.stdin.emit('data', 'from-stdin'));
          await expect(exitCodePromise).resolves.toEqual(0);
          expect(envs.find(e => e.key === envName)?.value).toBe('from-flag');
        } finally {
          const savedEnvIndex = envs.findIndex(e => e.key === envName);
          if (savedEnvIndex !== -1) {
            envs.splice(savedEnvIndex, 1);
          }
        }
      });

      it('reads a piped value without --value', async () => {
        const envName = 'PIPED_VALUE';
        client.nonInteractive = true;
        client.stdin.isTTY = false;
        client.setArgv(
          'env',
          'add',
          envName,
          '--environment',
          'production',
          '--yes'
        );

        try {
          const exitCodePromise = env(client);
          setImmediate(() => client.stdin.emit('data', 'piped-value\n'));
          await expect(exitCodePromise).resolves.toEqual(0);
          expect(envs.find(e => e.key === envName)?.value).toBe('piped-value');
          expect(client.stderr.getFullOutput()).toContain(
            'Removed trailing newline from stdin input'
          );
        } finally {
          const savedEnvIndex = envs.findIndex(e => e.key === envName);
          if (savedEnvIndex !== -1) {
            envs.splice(savedEnvIndex, 1);
          }
        }
      });

      it('rejects a piped value without a name', async () => {
        client.nonInteractive = true;
        client.stdin.isTTY = false;
        client.setArgv('env', 'add', '--environment', 'production', '--yes');
        const exitCodePromise = env(client);
        setImmediate(() => client.stdin.emit('data', 'value-via-stdin'));

        await expect(exitCodePromise).resolves.toEqual(2);
        expect(client.stderr.getFullOutput()).toContain(
          "Can't read the value from stdin without a name and --environment."
        );
      });

      it('requests the env list and custom environments once', async () => {
        const fetchSpy = vi.spyOn(client, 'fetch');
        const envName = 'FETCH_ONCE_VAR';
        client.nonInteractive = true;
        client.setArgv(
          'env',
          'add',
          envName,
          '--environment',
          'production',
          '--value',
          'testvalue',
          '--yes'
        );

        try {
          await expect(env(client)).resolves.toEqual(0);
          const getUrls = fetchSpy.mock.calls
            .filter(([, opts]) => !opts?.method || opts.method === 'GET')
            .map(([url]) => String(url));
          expect(
            getUrls.filter(url =>
              url.startsWith(`/v10/projects/${testProject.id}/env?`)
            )
          ).toHaveLength(1);
          expect(
            getUrls.filter(
              url => url === `/projects/${testProject.id}/custom-environments`
            )
          ).toHaveLength(1);
        } finally {
          fetchSpy.mockRestore();
          const savedEnvIndex = envs.findIndex(
            currentEnv => currentEnv.key === envName
          );
          if (savedEnvIndex !== -1) {
            envs.splice(savedEnvIndex, 1);
          }
        }
      });

      it('reports every missing input in one response', async () => {
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        client.nonInteractive = true;
        client.setArgv('env', 'add');
        await expect(env(client)).rejects.toThrow('exit');
        expect(
          JSON.parse(logSpy.mock.calls[logSpy.mock.calls.length - 1][0])
        ).toMatchObject({
          status: 'action_required',
          reason: 'missing_requirements',
          missing: ['missing_name', 'missing_value', 'missing_environment'],
        });

        client.setArgv('env', 'add', '--environment', 'preview');
        await expect(env(client)).rejects.toThrow('exit');
        expect(
          JSON.parse(logSpy.mock.calls[logSpy.mock.calls.length - 1][0])
        ).toMatchObject({
          status: 'action_required',
          reason: 'missing_requirements',
          missing: ['missing_name', 'missing_value', 'git_branch_required'],
        });

        exitSpy.mockRestore();
        logSpy.mockRestore();
      });

      it('rejects a variable that is already in every environment', async () => {
        client.nonInteractive = true;
        client.setArgv(
          'env',
          'add',
          'REDIS_CONNECTION_STRING',
          '--environment',
          'production',
          '--value',
          'testvalue',
          '--yes'
        );

        await expect(env(client)).resolves.toEqual(1);
        expect(client.stderr.getFullOutput()).toContain(
          'has already been added to all Environments'
        );
      });

      it('overwrites a variable that is already in every environment with --force', async () => {
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const spy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);

        client.nonInteractive = true;
        client.setArgv(
          'env',
          'add',
          'REDIS_CONNECTION_STRING',
          '--environment',
          'production',
          '--value',
          'testvalue',
          '--force',
          '--yes'
        );

        await expect(env(client)).resolves.toEqual(0);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][2]).toBe('true');
        expect(stripAnsi(client.stderr.getFullOutput())).toMatch(
          /Overrode\s+REDIS_CONNECTION_STRING/
        );

        spy.mockRestore();
      });
    });

    describe('multi-target environments', () => {
      it('adds one entry spanning comma-separated environments', async () => {
        const envName = 'MULTI_TARGET_VAR';
        try {
          client.setArgv(
            'env',
            'add',
            envName,
            'production,preview,development',
            '--value',
            'multi-value',
            '--no-sensitive',
            '--yes'
          );
          const exitCodePromise = env(client);
          await expect(exitCodePromise).resolves.toBe(0);

          const savedEnv = envs.find(currentEnv => currentEnv.key === envName);
          expect(savedEnv?.target).toEqual([
            'production',
            'preview',
            'development',
          ]);
          expect(savedEnv?.type).toBe('encrypted');

          const fullOutput = stripAnsi(client.stderr.getFullOutput());
          expect(fullOutput).toContain('Production, Preview, Development');

          expect(client.telemetryEventStore).toHaveTelemetryEvents([
            { key: 'subcommand:add', value: 'add' },
            { key: 'argument:name', value: '[REDACTED]' },
            {
              key: 'argument:environment',
              value: 'production,preview,development',
            },
            { key: 'option:value', value: '[REDACTED]' },
            { key: 'flag:no-sensitive', value: 'TRUE' },
            { key: 'flag:yes', value: 'TRUE' },
            { key: 'output:env-var-id', value: 'env_new' },
          ]);
        } finally {
          const savedEnvIndex = envs.findIndex(
            currentEnv => currentEnv.key === envName
          );
          if (savedEnvIndex !== -1) {
            envs.splice(savedEnvIndex, 1);
          }
        }
      });

      it('dedupes repeated targets and trims whitespace', async () => {
        const envName = 'MULTI_DEDUPE_VAR';
        try {
          client.setArgv(
            'env',
            'add',
            envName,
            'production, preview,production',
            '--value',
            'v',
            '--no-sensitive',
            '--yes'
          );
          await expect(env(client)).resolves.toBe(0);

          const savedEnv = envs.find(currentEnv => currentEnv.key === envName);
          expect(savedEnv?.target).toEqual(['production', 'preview']);
        } finally {
          const savedEnvIndex = envs.findIndex(
            currentEnv => currentEnv.key === envName
          );
          if (savedEnvIndex !== -1) {
            envs.splice(savedEnvIndex, 1);
          }
        }
      });

      it('errors with invalid_environment for an unknown target (non-interactive)', async () => {
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        client.nonInteractive = true;
        client.setArgv(
          'env',
          'add',
          'BAD_TARGET_VAR',
          '--environment',
          'production,staging',
          '--value',
          'v',
          '--yes'
        );
        await expect(env(client)).rejects.toThrow('exit');

        const payload = JSON.parse(
          logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
        );
        expect(payload).toMatchObject({
          status: 'error',
          reason: 'invalid_environment',
          message: expect.stringContaining('staging'),
        });
        expect(payload.message).toContain('production, preview, development');

        exitSpy.mockRestore();
        logSpy.mockRestore();
      });

      it('errors when a Git branch is combined with multiple environments (non-interactive)', async () => {
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        client.nonInteractive = true;
        client.setArgv(
          'env',
          'add',
          'BRANCH_MULTI_VAR',
          'production,preview',
          'my-branch',
          '--value',
          'v',
          '--yes'
        );
        await expect(env(client)).rejects.toThrow('exit');

        const payload = JSON.parse(
          logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
        );
        expect(payload).toMatchObject({
          status: 'error',
          reason: 'branch_requires_preview_only',
        });

        exitSpy.mockRestore();
        logSpy.mockRestore();
      });

      it('adds sensitive vars to all environments including Development (non-interactive)', async () => {
        const addEnvRecordModule = await import(
          '../../../../src/util/env/add-env-record'
        );
        const addSpy = vi
          .spyOn(addEnvRecordModule, 'default')
          .mockResolvedValue(undefined);

        try {
          client.nonInteractive = true;
          client.setArgv(
            'env',
            'add',
            'SENSITIVE_DEV_VAR',
            'production,preview,development',
            '--value',
            'v',
            '--yes'
          );
          const exitCodePromise = env(client);
          await expect(exitCodePromise).resolves.toBe(0);

          expect(addSpy).toHaveBeenCalled();
          const [, , , type, , , targets, , visibility] = addSpy.mock
            .calls[0] as unknown as [
            unknown,
            unknown,
            unknown,
            string,
            unknown,
            unknown,
            string[],
            unknown,
            string,
          ];
          expect(type).toBe('sensitive');
          expect(visibility).toBe('secret');
          expect(targets).toEqual(
            expect.arrayContaining(['production', 'preview', 'development'])
          );
        } finally {
          addSpy.mockRestore();
          client.nonInteractive = false;
        }
      });

      it('includes Development in the multi-target suggestion for --sensitive (non-interactive)', async () => {
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        client.nonInteractive = true;
        client.setArgv(
          'env',
          'add',
          'SENSITIVE_MISSING_ENV',
          '--value',
          'v',
          '--sensitive',
          '--yes'
        );
        await expect(env(client)).rejects.toThrow('exit');

        const payload = JSON.parse(
          logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
        );
        expect(payload.missing).toContain('missing_environment');
        const commands = payload.next.map(
          (n: { command: string }) => n.command
        );
        const multi = commands.find((c: string) =>
          c.includes('production,preview,development')
        );
        expect(multi).toBeDefined();
        expect(multi).toContain('--sensitive');

        exitSpy.mockRestore();
        logSpy.mockRestore();
      });

      it('includes a comma-separated suggestion when environment is missing (non-interactive)', async () => {
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        client.nonInteractive = true;
        client.setArgv(
          'env',
          'add',
          'MISSING_ENV_VAR',
          '--value',
          'v',
          '--yes'
        );
        await expect(env(client)).rejects.toThrow('exit');

        const payload = JSON.parse(
          logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
        );
        expect(payload).toMatchObject({
          status: 'action_required',
          reason: 'missing_requirements',
          missing: expect.arrayContaining(['missing_environment']),
        });
        const commands = payload.next.map(
          (n: { command: string }) => n.command
        );
        expect(
          commands.some(
            (c: string) =>
              c.includes('production,preview,development') &&
              c.includes('--no-sensitive')
          )
        ).toBe(true);

        exitSpy.mockRestore();
        logSpy.mockRestore();
      });
    });
  });
});
