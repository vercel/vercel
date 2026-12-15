import { describe, expect, it, beforeEach, vi } from 'vitest';
import flags from '../../../../src/commands/flags';
import { connectionsCommand } from '../../../../src/commands/flags/connections-common';
import {
  removeProjectLink,
  setupUnitFixture,
} from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import {
  defaultProject,
  useProject,
  useUnknownProject,
} from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { useFlags, useFlagsConnections } from '../../../mocks/flags';

describe('flags connections', () => {
  beforeEach(() => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-flags-test',
      name: 'vercel-flags-test',
      accountId: 'team_dummy',
    });
    useProject({
      ...defaultProject,
      id: 'storefront',
      name: 'storefront',
      accountId: 'team_dummy',
    });
    useProject({
      ...defaultProject,
      id: 'checkout',
      name: 'checkout',
      accountId: 'team_dummy',
    });
    useUnknownProject();
    useFlags();
    useFlagsConnections();
    const cwd = setupUnitFixture('commands/flags/vercel-flags-test');
    client.cwd = cwd;
    client.stdin.isTTY = false;
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      client.setArgv('flags', 'connections', '--help');
      const exitCodePromise = flags(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:connections', value: 'connections' },
        { key: 'flag:help', value: 'flags connections' },
      ]);
    });
  });

  it('errors when invoked without subcommand', async () => {
    client.setArgv('flags', 'connections');
    await expect(flags(client)).resolves.toBe(2);
  });

  describe('ls', () => {
    it('lists the consumers of the linked project', async () => {
      client.setArgv('flags', 'connections', 'ls');
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);

      const combined = `${client.stderr.getFullOutput()}\n${client.stdout.getFullOutput()}`;
      expect(combined).toContain('Consumer Project');
      expect(combined).toContain('storefront');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:connections', value: 'connections' },
        { key: 'subcommand:ls', value: 'ls' },
      ]);
    });

    it('lists the sources of a consumer project with --role consumer', async () => {
      client.setArgv(
        'flags',
        'connections',
        'ls',
        '--role',
        'consumer',
        '--project',
        'storefront',
        '--json'
      );
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);

      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.role).toEqual('consumer');
      expect(json.connections).toEqual([
        expect.objectContaining({
          sourceProjectId: 'vercel-flags-test',
          consumerProjectId: 'storefront',
        }),
      ]);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:connections', value: 'connections' },
        { key: 'subcommand:ls', value: 'ls' },
        { key: 'option:project', value: '[REDACTED]' },
        { key: 'option:role', value: 'consumer' },
        { key: 'flag:json', value: 'TRUE' },
      ]);
    });

    it('tells a consumer without sources how to get connected', async () => {
      client.setArgv(
        'flags',
        'connections',
        'ls',
        '--role',
        'consumer',
        '--project',
        'checkout'
      );
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('may not read the flags of any project');
      expect(stderr).toContain(
        'flags connections add checkout --source-project <source-project>'
      );
      expect(stderr).not.toContain('--project <source-project>');
    });

    it('tells a source without consumers to connect using --source-project', async () => {
      client.setArgv('flags', 'connections', 'ls', '--project', 'checkout');
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('No project may read the flags of');
      expect(stderr).toContain(
        'flags connections add <consumer-project> --source-project checkout'
      );
      expect(stderr).not.toContain('--project checkout');
    });

    it('emits structured JSON when an unknown option is passed to ls in non-interactive mode', async () => {
      client.nonInteractive = true;
      client.setArgv(
        'flags',
        'connections',
        'ls',
        '--source-project',
        'checkout',
        '--non-interactive'
      );

      const exitCode = await flags(client);

      expect(exitCode).toEqual(2);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.status).toBe('error');
      expect(parsed.allowedOptions).toContain('--project');
      client.nonInteractive = false;
    });

    it('keeps --role consumer on not_linked retry suggestion in non-interactive mode', async () => {
      const exitSpy = vi
        .spyOn(process, 'exit')
        .mockImplementation((() => {}) as () => never);
      removeProjectLink(client.cwd);
      client.nonInteractive = true;
      client.setArgv(
        'flags',
        'connections',
        'ls',
        '--role',
        'consumer',
        '--non-interactive'
      );

      const exitCode = await flags(client);

      expect(exitCode).toEqual(1);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.reason).toBe('not_linked');
      expect(parsed.next).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            command: expect.stringContaining(
              'flags connections list --role consumer --project <name>'
            ),
          }),
        ])
      );
      exitSpy.mockRestore();
      client.nonInteractive = false;
    });

    it('rejects an unknown role', async () => {
      client.setArgv('flags', 'connections', 'ls', '--role', 'owner');
      const exitCode = await flags(client);
      expect(exitCode).toEqual(2);
      expect(client.stderr.getFullOutput()).toContain('Invalid role: owner');
    });
  });

  describe('extra consumer projects', () => {
    const invocations = [
      ['add'],
      ['add', '--project', 'checkout'],
      ['remove'],
      ['remove', '--yes'],
      ['remove', '--project', 'vercel-flags-test'],
      ['remove', '--yes', '--project', 'vercel-flags-test'],
      ['rm'],
      ['rm', '--yes'],
      ['rm', '--project', 'vercel-flags-test'],
      ['rm', '--yes', '--project', 'vercel-flags-test'],
    ].map(([command, ...options]) => ({ command, options }));

    describe.each([false, true])('nonInteractive=%s', nonInteractive => {
      it.each(
        invocations
      )('rejects extra projects for $command $options', async ({
        command,
        options,
      }) => {
        const fetchSpy = vi.spyOn(client, 'fetch');
        const confirmSpy = vi
          .spyOn(client.input, 'confirm')
          .mockResolvedValue(false);
        const exitSpy = vi
          .spyOn(process, 'exit')
          .mockImplementation((() => {}) as () => never);
        client.nonInteractive = nonInteractive;
        client.stdin.isTTY = true;
        client.setArgv(
          'flags',
          'connections',
          command,
          'storefront',
          'checkout',
          ...options,
          ...(nonInteractive ? ['--non-interactive'] : [])
        );

        try {
          expect(await flags(client)).toBe(2);
          expect(fetchSpy).not.toHaveBeenCalled();
          expect(confirmSpy).not.toHaveBeenCalled();
          const stdout = client.stdout.getFullOutput();
          const stderr = client.stderr.getFullOutput();
          const message = `flags connections ${command === 'add' ? 'add' : 'remove'} accepts only one consumer project.`;
          expect(`${stdout}${stderr}`).not.toMatch(
            /may now read|may no longer read|already may read|Stop storefront|Connecting project|Removing connection/
          );
          if (nonInteractive) {
            const payload = JSON.parse(stdout);
            expect(payload.status).toBe('error');
            expect(payload.reason).toBe('invalid_arguments');
            expect(payload.message).toContain(message);
            expect(payload.message).toContain('Pass one project per command');
            expect(payload.next[0].command).toContain(
              `flags connections ${command === 'add' ? 'add' : 'remove'} --help`
            );
            if (options.includes('--project')) {
              expect(payload.next[0].command).toContain('--project');
            }
            expect(payload.next[0].command).not.toContain('--yes');
            expect(stderr).toBe('');
            expect(exitSpy).toHaveBeenCalledWith(2);
          } else {
            expect(stdout).toBe('');
            expect(stderr).toContain(message);
            expect(stderr).toContain('Pass one project per command');
            expect(stderr).toContain('--help');
            expect(exitSpy).not.toHaveBeenCalled();
          }
        } finally {
          fetchSpy.mockRestore();
          confirmSpy.mockRestore();
          exitSpy.mockRestore();
          client.nonInteractive = false;
        }
      });
    });
  });

  describe('add', () => {
    it('connects a consumer project by name', async () => {
      client.setArgv('flags', 'connections', 'add', 'checkout');
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);

      expect(client.stderr.getFullOutput()).toContain(
        'checkout may now read the flags of vercel-flags-test'
      );
      expect(client.stderr.getFullOutput()).toContain(
        'Read these flags in the consumer project with @flags-sdk/vercel:'
      );
      expect(client.stderr.getFullOutput()).toContain(
        'createVercelAdapter({ projectId: "vercel-flags-test" })'
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:connections', value: 'connections' },
        { key: 'subcommand:add', value: 'add' },
        { key: 'argument:consumer-project', value: '[REDACTED]' },
      ]);
    });

    it('requires a consumer project', async () => {
      client.setArgv('flags', 'connections', 'add');
      const exitCode = await flags(client);
      expect(exitCode).toEqual(2);
      expect(client.stderr.getFullOutput()).toContain(
        'name or ID of the consumer project'
      );
    });

    it('errors when the consumer project does not exist', async () => {
      client.setArgv('flags', 'connections', 'add', 'missing-project');
      const exitCode = await flags(client);
      expect(exitCode).toEqual(1);
      expect(client.stderr.getFullOutput()).toContain(
        'Project "missing-project" was not found'
      );
    });

    it('refuses to connect a project to itself', async () => {
      client.setArgv('flags', 'connections', 'add', 'vercel-flags-test');
      const exitCode = await flags(client);
      expect(exitCode).toEqual(2);
      expect(client.stderr.getFullOutput()).toContain(
        'cannot be connected to its own flags'
      );
    });

    it('treats an existing connection as done', async () => {
      client.setArgv('flags', 'connections', 'add', 'storefront');
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(
        'storefront already may read the flags of vercel-flags-test'
      );
    });

    it('shows --source-project in add help and hides --project', async () => {
      client.setArgv('flags', 'connections', 'add', '--help');
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('--source-project');
      expect(stderr).toContain(
        'flags connections add storefront --source-project checkout'
      );
      expect(stderr).not.toContain('--project <NAME_OR_ID>');
    });

    it.each([
      {
        label: '--source-project',
        option: '--source-project',
        telemetryOption: 'option:source-project',
        warning: undefined,
      },
      {
        label: '--project (deprecated)',
        option: '--project',
        telemetryOption: 'option:project',
        warning: '--project is deprecated. Use --source-project.',
      },
      {
        label: '-p (deprecated)',
        option: '-p',
        telemetryOption: 'option:project',
        warning: '-p is deprecated. Use --source-project.',
      },
    ])('uses $label as the source project', async ({
      option,
      telemetryOption,
      warning,
    }) => {
      client.setArgv(
        'flags',
        'connections',
        'add',
        'storefront',
        option,
        'checkout'
      );
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('storefront may now read the flags of checkout');
      expect(stderr).toContain(
        'createVercelAdapter({ projectId: "checkout" })'
      );
      if (warning) {
        expect(stderr).toContain(warning);
      } else {
        expect(stderr).not.toContain('deprecated');
      }
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:connections', value: 'connections' },
        { key: 'subcommand:add', value: 'add' },
        { key: 'argument:consumer-project', value: '[REDACTED]' },
        { key: telemetryOption, value: '[REDACTED]' },
      ]);
    });

    it.each([
      {
        subcommand: 'add',
        oldOption: '--project',
        expectedMessage: "Can't use --source-project with --project.",
        extraArgs: [] as string[],
      },
      {
        subcommand: 'add',
        oldOption: '-p',
        expectedMessage: "Can't use --source-project with -p.",
        extraArgs: [] as string[],
      },
      {
        subcommand: 'remove',
        oldOption: '--project',
        expectedMessage: "Can't use --source-project with --project.",
        extraArgs: ['--confirm-name', 'storefront'],
      },
    ])('rejects passing both --source-project and $oldOption on $subcommand', async ({
      subcommand,
      oldOption,
      expectedMessage,
      extraArgs,
    }) => {
      client.setArgv(
        'flags',
        'connections',
        subcommand,
        'storefront',
        '--source-project',
        'checkout',
        oldOption,
        'checkout',
        ...extraArgs
      );
      const exitCode = await flags(client);
      expect(exitCode).toEqual(2);
      expect(client.stderr.getFullOutput()).toContain(expectedMessage);
    });

    it('rejects an empty --source-project value', async () => {
      client.setArgv(
        'flags',
        'connections',
        'add',
        'storefront',
        '--source-project',
        '   '
      );
      const exitCode = await flags(client);
      expect(exitCode).toEqual(2);
      expect(client.stderr.getFullOutput()).toContain(
        "--source-project can't be empty."
      );
    });

    it('keeps empty --project falling back to the linked project for backwards compatibility', async () => {
      client.setArgv(
        'flags',
        'connections',
        'add',
        'checkout',
        '--project',
        ''
      );
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        '--project is deprecated. Use --source-project.'
      );
      expect(stderr).toContain(
        'checkout may now read the flags of vercel-flags-test'
      );
    });

    it('quotes --source-project values with spaces in suggested commands', () => {
      client.setArgv('flags', 'connections', 'add', '--non-interactive');
      expect(
        connectionsCommand(client, 'flags connections add <consumer-project>', {
          value: 'checkout; echo x',
          optionName: '--source-project',
        })
      ).toContain("--source-project 'checkout; echo x'");
    });

    it('uses --source-project=<value> equals syntax on add', async () => {
      client.setArgv(
        'flags',
        'connections',
        'add',
        'storefront',
        '--source-project=checkout'
      );
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(
        'storefront may now read the flags of checkout'
      );
    });

    it('emits invalid_arguments JSON for conflicting source project flags in non-interactive mode', async () => {
      client.nonInteractive = true;
      client.setArgv(
        'flags',
        'connections',
        'add',
        'storefront',
        '--source-project',
        'checkout',
        '--project',
        'checkout',
        '--non-interactive'
      );

      const exitCode = await flags(client);

      expect(exitCode).toBe(2);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
        message: "Can't use --source-project with --project.",
      });
      client.nonInteractive = false;
    });

    it('uses the last --source-project value when repeated in suggested commands', async () => {
      const exitSpy = vi
        .spyOn(process, 'exit')
        .mockImplementation((() => {}) as () => never);
      client.nonInteractive = true;
      client.setArgv(
        'flags',
        'connections',
        'add',
        '--source-project',
        'storefront',
        '--source-project',
        'checkout',
        '--non-interactive'
      );

      const exitCode = await flags(client);

      expect(exitCode).toBe(2);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.reason).toBe('missing_arguments');
      expect(parsed.next[0].command).toContain('--source-project checkout');
      expect(parsed.next[0].command).not.toContain(
        '--source-project storefront'
      );
      exitSpy.mockRestore();
      client.nonInteractive = false;
    });

    it.each([
      { typedOption: '--source-project' },
      { typedOption: '--project' },
    ])('uses --source-project on project_not_found retries when $typedOption was passed', async ({
      typedOption,
    }) => {
      const exitSpy = vi
        .spyOn(process, 'exit')
        .mockImplementation((() => {}) as () => never);
      client.nonInteractive = true;
      client.setArgv(
        'flags',
        'connections',
        'add',
        typedOption,
        'missing-source',
        'storefront',
        '--non-interactive'
      );

      const exitCode = await flags(client);

      expect(exitCode).toBe(1);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.reason).toBe('project_not_found');
      const retry = parsed.next.find(
        (entry: { when?: string }) =>
          entry.when === 'retry with a specific team'
      );
      expect(retry.command).toContain(
        'vercel flags connections add storefront --source-project missing-source --scope <team-slug>'
      );
      expect(retry.argv).toContain('--source-project');
      expect(retry.argv).not.toContain('--project');
      exitSpy.mockRestore();
      client.nonInteractive = false;
    });

    it('emits structured JSON with typo correction for unknown flags in non-interactive mode', async () => {
      client.nonInteractive = true;
      client.setArgv(
        'flags',
        'connections',
        'add',
        'storefront',
        '--source-projects',
        'checkout',
        '--non-interactive'
      );

      const exitCode = await flags(client);

      expect(exitCode).toBe(2);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.status).toBe('error');
      expect(parsed.suggestedOption).toBe('--source-project');
      expect(parsed.next[0].command).toContain('--source-project checkout');
      client.nonInteractive = false;
    });

    it.each([
      { typedOption: '--source-project' },
      { typedOption: '--project' },
    ])('suggests --source-project in non-interactive missing-argument errors when $typedOption was passed', async ({
      typedOption,
    }) => {
      const exitSpy = vi
        .spyOn(process, 'exit')
        .mockImplementation((() => {}) as () => never);
      client.nonInteractive = true;
      client.setArgv(
        'flags',
        'connections',
        'add',
        typedOption,
        'checkout',
        '--non-interactive'
      );

      const exitCode = await flags(client);

      expect(exitCode).toBe(2);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.reason).toBe('missing_arguments');
      expect(parsed.next[0].command).toContain('flags connections add');
      expect(parsed.next[0].command).toContain('--source-project checkout');
      exitSpy.mockRestore();
      client.nonInteractive = false;
    });

    describe('--json', () => {
      it('prints the created connection', async () => {
        client.setArgv('flags', 'connections', 'add', 'checkout', '--json');
        expect(await flags(client)).toEqual(0);

        const parsed = JSON.parse(client.stdout.getFullOutput());
        expect(parsed).toMatchObject({
          outcome: 'connected',
          connection: {
            sourceProjectId: 'vercel-flags-test',
            consumerProjectId: 'checkout',
            createdBy: 'user_123',
          },
        });
        expect(typeof parsed.connection.createdAt).toBe('number');
        expect(client.stderr.getFullOutput()).not.toContain(
          'may now read the flags'
        );
        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          { key: 'subcommand:connections', value: 'connections' },
          { key: 'subcommand:add', value: 'add' },
          { key: 'argument:consumer-project', value: '[REDACTED]' },
          { key: 'flag:json', value: 'TRUE' },
        ]);
      });

      it('reports an existing connection as unchanged', async () => {
        client.setArgv('flags', 'connections', 'add', 'storefront', '--json');
        expect(await flags(client)).toEqual(0);

        expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
          outcome: 'unchanged',
          connection: {
            sourceProjectId: 'vercel-flags-test',
            consumerProjectId: 'storefront',
          },
        });
      });

      it('includes the --project deprecation warning in JSON output', async () => {
        client.setArgv(
          'flags',
          'connections',
          'add',
          'storefront',
          '--project',
          'checkout',
          '--json'
        );
        expect(await flags(client)).toEqual(0);

        const parsed = JSON.parse(client.stdout.getFullOutput());
        expect(parsed.outcome).toBe('connected');
        expect(parsed.warnings).toEqual([
          {
            reason: 'deprecated',
            message: '--project is deprecated. Use --source-project.',
          },
        ]);
        expect(client.stderr.getFullOutput()).not.toContain('deprecated');
      });

      it('prints a structured error when the consumer project does not exist', async () => {
        const exitSpy = vi
          .spyOn(process, 'exit')
          .mockImplementation((() => {}) as () => never);
        client.setArgv(
          'flags',
          'connections',
          'add',
          'missing-project',
          '--json'
        );
        await flags(client);

        expect(exitSpy).toHaveBeenCalledWith(1);
        expect(client.stdout.getFullOutput()).toBe('');
        expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
          status: 'error',
          reason: 'not_found',
        });
        exitSpy.mockRestore();
        client.nonInteractive = false;
      });
    });
  });

  describe('rm', () => {
    it('removes a connection with --yes', async () => {
      client.setArgv('flags', 'connections', 'rm', 'storefront', '--yes');
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);

      expect(client.stderr.getFullOutput()).toContain(
        'storefront may no longer read the flags of vercel-flags-test'
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:connections', value: 'connections' },
        { key: 'subcommand:rm', value: 'rm' },
        { key: 'argument:consumer-project', value: '[REDACTED]' },
        { key: 'flag:yes', value: 'TRUE' },
        { key: 'approval', value: 'destructive:yes' },
      ]);
    });

    it('removes a connection with the remove alias and --project', async () => {
      client.setArgv(
        'flags',
        'connections',
        'remove',
        'storefront',
        '--project',
        'vercel-flags-test',
        '--yes'
      );
      expect(await flags(client)).toBe(0);
      expect(client.stderr.getFullOutput()).toContain(
        'storefront may no longer read the flags of vercel-flags-test'
      );
    });

    it('errors when the connection does not exist', async () => {
      client.setArgv('flags', 'connections', 'rm', 'checkout', '--yes');
      const exitCode = await flags(client);
      expect(exitCode).toEqual(1);
      expect(client.stderr.getFullOutput()).toContain('was not found');
    });

    it('shows --source-project in remove help and hides --project', async () => {
      client.setArgv('flags', 'connections', 'remove', '--help');
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('--source-project');
      expect(stderr).not.toContain('--project <NAME_OR_ID>');
    });

    it('removes a connection using --source-project', async () => {
      client.setArgv(
        'flags',
        'connections',
        'remove',
        'storefront',
        '--source-project',
        'vercel-flags-test',
        '--confirm-name',
        'storefront'
      );
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(
        'storefront may no longer read the flags of vercel-flags-test'
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:connections', value: 'connections' },
        { key: 'subcommand:rm', value: 'remove' },
        { key: 'argument:consumer-project', value: '[REDACTED]' },
        { key: 'option:source-project', value: '[REDACTED]' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });

    it('needs approval in non-interactive mode and keeps --source-project on the suggestion', async () => {
      const exitSpy = vi
        .spyOn(process, 'exit')
        .mockImplementation((() => {}) as () => never);
      client.nonInteractive = true;
      client.setArgv(
        'flags',
        'connections',
        'rm',
        'storefront',
        '--source-project',
        'vercel-flags-test',
        '--non-interactive'
      );

      const exitCode = await flags(client);

      expect(exitCode).toBe(1);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.status).toBe('error');
      expect(parsed.reason).toBe('confirmation_required');
      expect(parsed.next[0].command).toBe(
        'vercel flags connections rm storefront --source-project vercel-flags-test --non-interactive --confirm-name storefront'
      );
      exitSpy.mockRestore();
      client.nonInteractive = false;
    });

    it('needs approval in non-interactive mode and keeps --project on the suggestion', async () => {
      const exitSpy = vi
        .spyOn(process, 'exit')
        .mockImplementation((() => {}) as () => never);
      client.nonInteractive = true;
      client.setArgv(
        'flags',
        'connections',
        'rm',
        'storefront',
        '--project',
        'vercel-flags-test',
        '--non-interactive'
      );

      const exitCode = await flags(client);

      expect(exitCode).toBe(1);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.status).toBe('error');
      expect(parsed.reason).toBe('confirmation_required');
      // The same `error` document and exit 1 as before, now with the approval.
      expect(parsed.next[0].command).toBe(
        'vercel flags connections rm storefront --project vercel-flags-test --non-interactive --confirm-name storefront'
      );
      exitSpy.mockRestore();
      client.nonInteractive = false;
    });

    it('asks for confirmation and aborts on no', async () => {
      client.stdin.isTTY = true;
      client.setArgv('flags', 'connections', 'rm', 'storefront');
      const exitCodePromise = flags(client);

      await expect(client.stderr).toOutput(
        'Remove the flags connection for project storefront?'
      );
      expect(client.stderr.getFullOutput()).toContain(
        'Stops storefront from reading the flags of vercel-flags-test. Its deployments lose access right away.'
      );
      client.stdin.write('n\n');

      await expect(exitCodePromise).resolves.toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(
        'Canceled. Nothing was changed.'
      );
    });

    describe('--json', () => {
      it('prints the removed connection', async () => {
        client.setArgv(
          'flags',
          'connections',
          'rm',
          'storefront',
          '--confirm-name',
          'storefront',
          '--json'
        );
        expect(await flags(client)).toEqual(0);

        expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
          outcome: 'removed',
          connection: {
            sourceProjectId: 'vercel-flags-test',
            consumerProjectId: 'storefront',
          },
        });
        expect(client.stderr.getFullOutput()).not.toContain(
          'may no longer read the flags'
        );
        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          { key: 'subcommand:connections', value: 'connections' },
          { key: 'subcommand:rm', value: 'rm' },
          { key: 'argument:consumer-project', value: '[REDACTED]' },
          { key: 'option:confirm-name', value: '[REDACTED]' },
          { key: 'flag:json', value: 'TRUE' },
          { key: 'approval', value: 'destructive:approved' },
        ]);
      });

      it('includes the --yes deprecation warning in the result', async () => {
        client.setArgv(
          'flags',
          'connections',
          'rm',
          'storefront',
          '--yes',
          '--json'
        );
        expect(await flags(client)).toEqual(0);

        const parsed = JSON.parse(client.stdout.getFullOutput());
        expect(parsed.outcome).toBe('removed');
        expect(parsed.warnings).toHaveLength(1);
      });

      it('prints a structured error when the connection does not exist', async () => {
        client.setArgv(
          'flags',
          'connections',
          'rm',
          'checkout',
          '--confirm-name',
          'checkout',
          '--json'
        );
        expect(await flags(client)).toEqual(1);

        expect(client.stdout.getFullOutput()).toBe('');
        expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
          status: 'error',
          reason: 'api_error',
          message: 'The requested flags project connection was not found.',
        });
        client.nonInteractive = false;
      });
    });

    it('prints a structured API error in non-interactive mode', async () => {
      const exitSpy = vi
        .spyOn(process, 'exit')
        .mockImplementation((() => {}) as () => never);
      client.nonInteractive = true;
      client.setArgv(
        'flags',
        'connections',
        'rm',
        'checkout',
        '--confirm-name',
        'checkout',
        '--non-interactive'
      );

      expect(await flags(client)).toBe(1);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'api_error',
        message: 'The requested flags project connection was not found.',
      });
      exitSpy.mockRestore();
      client.nonInteractive = false;
    });

    describe('approval', () => {
      const removed =
        'storefront may no longer read the flags of vercel-flags-test';

      it('keeps --yes working for scripts, with a deprecation warning', async () => {
        client.setArgv('flags', 'connections', 'remove', 'storefront', '--yes');

        expect(await flags(client)).toEqual(0);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(removed);
        expect(stderr).toContain(
          '--yes is deprecated for this command. Use --confirm-name storefront.'
        );
      });

      it.each([
        ['y', true],
        ['n', false],
      ])('keeps reading a piped %s', async (answer, gone) => {
        client.setArgv('flags', 'connections', 'remove', 'storefront');
        const exitCode = flags(client);

        await expect(client.stderr).toOutput(
          'Remove the flags connection for project storefront? (y/N)'
        );
        client.stdin.write(`${answer}\n`);

        expect(await exitCode).toEqual(0);
        expect(client.stderr.getFullOutput().includes(removed)).toBe(gone);
      });

      it.each([
        [[]],
        [['--yes']],
      ])('stops an agent passing %j, naming the command to run', async extra => {
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'flags',
          'connections',
          'remove',
          'storefront',
          ...extra
        );

        expect(await flags(client)).toEqual(2);
        expect(client.stderr.getFullOutput()).not.toContain(removed);
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          status: 'action_required',
          reason: 'confirmation_required',
          userActionRequired: true,
          data: {
            consequence: 'destructive',
            kind: 'change',
            noun: 'project',
            target: 'storefront',
            effects: [
              'Stops storefront from reading the flags of vercel-flags-test. Its deployments lose access right away.',
            ],
          },
          next: [
            {
              command:
                'vercel flags connections remove storefront --confirm-name storefront',
            },
          ],
        });
      });

      it('removes the connection for an agent with --confirm-name', async () => {
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'flags',
          'connections',
          'remove',
          'storefront',
          '--confirm-name',
          'storefront'
        );

        expect(await flags(client)).toEqual(0);
        expect(client.stderr.getFullOutput()).toContain(removed);
      });

      it('removes nothing when --confirm-name names another project', async () => {
        client.setArgv(
          'flags',
          'connections',
          'remove',
          'storefront',
          '--confirm-name',
          'checkout'
        );

        expect(await flags(client)).toEqual(2);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).not.toContain(removed);
        expect(stderr).toContain(
          '--confirm-name is "checkout", not the project name "storefront". Nothing was changed.'
        );
      });
    });
  });
});
