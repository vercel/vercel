import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest';
import { client } from '../../../mocks/client';
import webhooks from '../../../../src/commands/webhooks';
import { useUser } from '../../../mocks/user';
import {
  useWebhook,
  useWebhookNotFound,
  useDeleteWebhook,
} from '../../../mocks/webhooks';

describe('webhooks rm', () => {
  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'webhooks';
      const subcommand = 'rm';

      client.setArgv(command, subcommand, '--help');
      const exitCodePromise = webhooks(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: `${command}:${subcommand}`,
        },
      ]);
    });
  });

  it('should show error when no id provided', async () => {
    client.setArgv('webhooks', 'rm');
    const exitCode = await webhooks(client);
    expect(exitCode).toEqual(2);
    await expect(client.stderr).toOutput('expects one argument');
  });

  describe('non-interactive mode', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('outputs error JSON when id is missing', async () => {
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error('exit');
      }) as () => never);
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      client.nonInteractive = true;
      client.setArgv('webhooks', 'rm');
      const exitCodePromise = webhooks(client);

      await expect(exitCodePromise).rejects.toThrow('exit');
      expect(logSpy).toHaveBeenCalled();
      const payload = JSON.parse(
        logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
      );
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'missing_id',
        message: expect.stringMatching(/ID|required/),
        next: expect.any(Array),
      });
    });

    it('includes global flags in suggested commands when id is missing', async () => {
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error('exit');
      }) as () => never);
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      client.nonInteractive = true;
      client.setArgv('webhooks', 'rm', '--cwd', '/tmp', '--non-interactive');
      const exitCodePromise = webhooks(client);

      await expect(exitCodePromise).rejects.toThrow('exit');
      const payload = JSON.parse(
        logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
      );
      expect(payload.next).toHaveLength(2);
      expect(payload.next[0].command).toBe(
        'vercel webhooks ls --cwd /tmp --non-interactive'
      );
      expect(payload.next[1].command).toBe(
        'vercel webhooks delete <id> --cwd /tmp --non-interactive'
      );
    });

    it('outputs success JSON when id and --confirm-name provided', async () => {
      useUser();
      useWebhook('hook_test123', { url: 'https://example.com/webhook' });
      useDeleteWebhook('hook_test123');
      client.nonInteractive = true;
      client.setArgv(
        'webhooks',
        'rm',
        'hook_test123',
        '--confirm-name',
        'hook_test123'
      );
      const exitCode = await webhooks(client);
      expect(exitCode).toEqual(0);
      const stdout = client.stdout.getFullOutput();
      const payload = JSON.parse(stdout);
      expect(payload).toMatchObject({
        status: 'ok',
        webhook: { id: 'hook_test123', url: 'https://example.com/webhook' },
        message: expect.stringMatching(/deleted/),
      });
    });
  });

  it('should show error for non-existent webhook', async () => {
    useUser();
    useWebhookNotFound('hook_notfound');
    client.setArgv('webhooks', 'rm', 'hook_notfound');
    const exitCode = await webhooks(client);
    expect(exitCode).toEqual(1);
    await expect(client.stderr).toOutput('Webhook not found');
  });

  it('tracks subcommand invocation', async () => {
    client.setArgv('webhooks', 'rm');
    const exitCode = await webhooks(client);
    expect(exitCode).toEqual(2);

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:delete',
        value: 'rm',
      },
    ]);
  });

  describe('[id]', () => {
    it('should track the redacted [id] positional argument', async () => {
      useUser();
      useWebhook('hook_test123', {
        url: 'https://example.com/webhook',
      });
      useDeleteWebhook('hook_test123');
      client.setArgv('webhooks', 'rm', 'hook_test123');
      const exitCodePromise = webhooks(client);
      await expect(client.stderr).toOutput('Delete webhook hook_test123?');
      client.stdin.write('y\n');
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:delete',
          value: 'rm',
        },
        {
          key: 'argument:id',
          value: '[REDACTED]',
        },
        { key: 'approval', value: 'destructive:prompt' },
      ]);
    });

    describe('--yes', () => {
      it('should skip confirmation with --yes flag', async () => {
        useUser();
        useWebhook('hook_test123', {
          url: 'https://example.com/webhook',
        });
        useDeleteWebhook('hook_test123');
        client.setArgv('webhooks', 'rm', 'hook_test123', '--yes');
        const exitCode = await webhooks(client);
        expect(exitCode).toEqual(0);
        // Verify output contains success message
        const output = client.stderr.getFullOutput();
        expect(output).toContain('deleted');
      });

      it('should track usage of the --yes flag', async () => {
        useUser();
        useWebhook('hook_test123', {
          url: 'https://example.com/webhook',
        });
        useDeleteWebhook('hook_test123');
        client.setArgv('webhooks', 'rm', 'hook_test123', '--yes');
        const exitCode = await webhooks(client);
        expect(exitCode).toEqual(0);

        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          {
            key: 'subcommand:delete',
            value: 'rm',
          },
          {
            key: 'argument:id',
            value: '[REDACTED]',
          },
          {
            key: 'flag:yes',
            value: 'TRUE',
          },
          { key: 'approval', value: 'destructive:yes' },
        ]);
      });
    });
  });

  describe('remove alias', () => {
    it('warns that remove is deprecated', async () => {
      useUser();
      useWebhook('hook_test123');
      useDeleteWebhook('hook_test123');
      client.setArgv(
        'webhooks',
        'remove',
        'hook_test123',
        '--confirm-name',
        'hook_test123'
      );
      const exitCode = await webhooks(client);
      expect(exitCode).toEqual(0);
      await expect(client.stderr).toOutput(
        '`vercel webhooks remove` is deprecated. Use `vercel webhooks delete`.'
      );

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:delete',
          value: 'remove',
        },
        {
          key: 'argument:id',
          value: '[REDACTED]',
        },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });
  });

  describe('delete', () => {
    it.each([
      'delete',
      'rm',
      'del',
    ])('runs as %s without a warning', async name => {
      useUser();
      useWebhook('hook_test123');
      useDeleteWebhook('hook_test123');
      client.setArgv(
        'webhooks',
        name,
        'hook_test123',
        '--confirm-name',
        'hook_test123'
      );
      const exitCode = await webhooks(client);
      expect(exitCode).toEqual(0);
      expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
    });

    it('tracks delete telemetry', async () => {
      useUser();
      useWebhook('hook_test123');
      useDeleteWebhook('hook_test123');
      client.setArgv(
        'webhooks',
        'delete',
        'hook_test123',
        '--confirm-name',
        'hook_test123'
      );
      const exitCode = await webhooks(client);
      expect(exitCode).toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:delete',
          value: 'delete',
        },
        {
          key: 'argument:id',
          value: '[REDACTED]',
        },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });
  });

  describe('approval', () => {
    let deleted: string[];

    beforeEach(() => {
      deleted = [];
      useUser();
      useWebhook('hook_test123', {
        url: 'https://hooks.example.com/in/secret-token?key=abc',
        events: ['deployment.created', 'deployment.ready'],
      });
      client.scenario.delete('/v1/webhooks/hook_test123', (_req, res) => {
        deleted.push('hook_test123');
        res.status(204).end();
      });
    });

    const effects = [
      'Stops sending 2 event types to hooks.example.com.',
      'This cannot be undone.',
    ];

    it('shows a person the webhook, and exits 0 when they answer no', async () => {
      client.setArgv('webhooks', 'rm', 'hook_test123');
      const exitCode = webhooks(client);

      await expect(client.stderr).toOutput('Delete webhook hook_test123?');
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(effects[0]);
      expect(stderr).not.toContain('secret-token');
      client.stdin.write('n\n');

      expect(await exitCode).toEqual(0);
      expect(deleted).toEqual([]);
    });

    it('needs approval in non-interactive mode, with exit 1 as before', async () => {
      client.nonInteractive = true;
      client.setArgv('webhooks', 'rm', 'hook_test123', '--non-interactive');

      expect(await webhooks(client)).toEqual(1);
      expect(deleted).toEqual([]);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'confirmation_required',
        next: [
          {
            command:
              'vercel webhooks rm hook_test123 --non-interactive --confirm-name hook_test123',
          },
        ],
      });
      expect(payload.next[0].command).not.toContain('--yes');
      expect(JSON.stringify(payload)).not.toContain('secret-token');
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      client.stdin.isTTY = false;
      client.setArgv('webhooks', 'rm', 'hook_test123', '--yes');

      expect(await webhooks(client)).toEqual(0);
      expect(deleted).toEqual(['hook_test123']);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name hook_test123.'
      );
    });

    it.each([
      ['y', ['hook_test123']],
      ['n', []],
    ])('keeps reading a piped %s', async (answer, expected) => {
      client.stdin.isTTY = false;
      client.setArgv('webhooks', 'rm', 'hook_test123');
      const exitCode = webhooks(client);

      await expect(client.stderr).toOutput(
        'Delete webhook hook_test123? (y/N)'
      );
      client.stdin.write(`${answer}\n`);

      expect(await exitCode).toEqual(0);
      expect(deleted).toEqual(expected);
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('webhooks', 'rm', 'hook_test123', ...flags);

      expect(await webhooks(client)).toEqual(2);
      expect(deleted).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'delete',
          noun: 'webhook',
          target: 'hook_test123',
          effects,
        },
        next: [
          {
            command:
              'vercel webhooks rm hook_test123 --confirm-name hook_test123',
          },
        ],
      });
    });

    it('deletes the webhook for an agent with --confirm-name', async () => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv(
        'webhooks',
        'rm',
        'hook_test123',
        '--confirm-name',
        'hook_test123'
      );

      expect(await webhooks(client)).toEqual(0);
      expect(deleted).toEqual(['hook_test123']);
    });

    it('deletes nothing when --confirm-name names another webhook', async () => {
      client.setArgv(
        'webhooks',
        'rm',
        'hook_test123',
        '--confirm-name',
        'hook_other'
      );

      expect(await webhooks(client)).toEqual(2);
      expect(deleted).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "hook_other", not the webhook ID "hook_test123". Nothing was changed.'
      );
    });

    it('checks the webhook exists before asking for approval', async () => {
      useWebhookNotFound('hook_missing');
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('webhooks', 'rm', 'hook_missing');
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('exit');
      }) as () => never);
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await expect(webhooks(client)).rejects.toThrow('exit');
      expect(exitSpy).toHaveBeenCalledWith(1);
      const payload = JSON.parse(
        logSpy.mock.calls[logSpy.mock.calls.length - 1][0]
      );
      expect(payload.reason).toBe('webhook_not_found');
      vi.restoreAllMocks();
    });
  });
});
