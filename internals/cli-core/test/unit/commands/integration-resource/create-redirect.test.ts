import { afterEach, describe, expect, it, vi } from 'vitest';
import integrationCommand from '../../../../src/commands/integration';
import integrationResourceCommand from '../../../../src/commands/integration-resource';
import { client } from '../../../mocks/client';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('integration resource create (redirect to install)', () => {
  it('points `integration resource create` at `vercel install`', async () => {
    client.setArgv('integration', 'resource', 'create', 'upstash');
    const exitCode = await integrationCommand(client);

    expect(exitCode).toEqual(2);
    await expect(client.stderr).toOutput(
      'Resources are created with `vercel install <integration>`, not `vercel integration resource create`.'
    );
  });

  it('points the deprecated `integration-resource add` at `vercel install`', async () => {
    client.setArgv('integration-resource', 'add', 'upstash');
    const exitCode = await integrationResourceCommand(client);

    expect(exitCode).toEqual(2);
    await expect(client.stderr).toOutput(
      'Resources are created with `vercel install <integration>`'
    );
  });

  it('suggests the install command for agents, keeping the integration', async () => {
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code ?? 0}`);
    }) as () => never);
    client.nonInteractive = true;
    client.setArgv(
      'integration',
      'resource',
      'create',
      'upstash',
      '--non-interactive'
    );

    await expect(integrationCommand(client)).rejects.toThrow('exit:2');
    const payload = JSON.parse(client.stdout.getFullOutput().trim());
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
    });
    expect(
      payload.next.map((step: { command: string }) => step.command)
    ).toEqual([
      'vercel install upstash --non-interactive',
      'vercel integration discover --non-interactive',
    ]);
  });

  async function nextCommands(...args: string[]) {
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code ?? 0}`);
    }) as () => never);
    client.nonInteractive = true;
    client.setArgv('integration', 'resource', ...args, '--non-interactive');
    await expect(integrationCommand(client)).rejects.toThrow('exit:2');
    const payload = JSON.parse(client.stdout.getFullOutput().trim());
    return payload.next as Array<{ command: string; when: string }>;
  }

  it('keeps install options that restrict side effects', async () => {
    const next = await nextCommands(
      'create',
      'upstash',
      '--no-connect',
      '--no-env-pull',
      '-e',
      'preview',
      '--name',
      'my-redis'
    );
    expect(next[0]).toEqual({
      command:
        'vercel install upstash --name my-redis --no-connect --no-env-pull --environment preview --non-interactive',
      when: 'create the resource',
    });
  });

  it('quotes option values', async () => {
    const next = await nextCommands(
      'create',
      'upstash',
      '--name',
      'my redis; rm -rf ~'
    );
    expect(next[0].command).toBe(
      "vercel install upstash --name 'my redis; rm -rf ~' --non-interactive"
    );
  });

  it('keeps options when the integration is missing', async () => {
    const next = await nextCommands('create', '--no-connect');
    expect(next[0]).toEqual({
      command: 'vercel install <integration> --no-connect --non-interactive',
      when: 'create a resource (replace <integration>)',
    });
  });

  it('keeps an integration/product slug', async () => {
    const next = await nextCommands('create', 'upstash/upstash-kv');
    expect(next[0].command).toBe(
      'vercel install upstash/upstash-kv --non-interactive'
    );
  });

  it.each([
    ['an integration that is not a slug', ['create', 'upstash; rm -rf ~']],
    ['an option install does not accept', ['create', 'upstash', '--bogus']],
    ['an option without its value', ['create', 'upstash', '--name']],
  ])('points at install help for %s', async (_label, args) => {
    const next = await nextCommands(...args);
    expect(next[0]).toEqual({
      command: 'vercel install --help --non-interactive',
      when: 'see the options for creating a resource',
    });
  });

  it('still lists the valid subcommands for other unknown subcommands', async () => {
    client.setArgv('integration', 'resource', 'bogus');
    const exitCode = await integrationCommand(client);

    expect(exitCode).toEqual(2);
    expect(client.stderr.getFullOutput()).not.toContain('vercel install');
  });
});
