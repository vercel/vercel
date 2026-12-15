import { beforeEach, describe, expect, it } from 'vitest';
import stripAnsi from 'strip-ansi';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import aiGateway from '../../../../src/commands/ai-gateway';
import chars from '../../../../src/util/output/chars';
import { printCommandHelp } from '../../../../src/commands/print-command-help';

const provider = { providerSlug: 'acme-vllm', status: 'active' };
const privateModel = {
  privateModelSlug: 'acme-llama',
  privateProviderSlug: 'acme-vllm',
  apiModelId: 'meta-llama/Llama-3.1-70B',
  displayName: 'Llama 3.1 70B',
  status: 'active',
  contextWindow: 131072,
  tags: ['fast', 'internal'],
  createdAt: Date.parse('2026-11-01T10:00:00Z'),
  updatedAt: Date.parse('2026-11-02T10:00:00Z'),
  provider,
};

function useModel(body: unknown = privateModel, status = 200) {
  client.scenario.get('/ai-gateway/private-models/get', (req, res) => {
    expect(req.query.privateModelSlug).toBe('acme-llama');
    res.status(status).json(body);
  });
}

const PATH = ['ai-gateway', 'private-inference', 'models', 'inspect'];

function run(...args: string[]) {
  client.setArgv(...PATH, ...args);
  return aiGateway(client);
}

describe('ai-gateway private-inference models inspect', () => {
  beforeEach(() => {
    useUser();
    const team = useTeam('team_acme');
    team.slug = 'acme';
    client.config.currentTeam = team.id;
    client.stdout.isTTY = false;
  });

  it('shows the Model ID, provider, limits, and status', async () => {
    useModel();

    expect(await run('acme-llama')).toBe(0);

    expect(client.stdout.getFullOutput()).toBe(`\
  Model ID        private/acme-llama
  Name            Llama 3.1 70B
  Provider        acme-vllm (Active)
  API Model       meta-llama/Llama-3.1-70B
  Type            Language
  Context Window  131,072 tokens
  Labels          fast, internal
  Status          Active
  Created         2026-11-01T10:00:00.000Z
  Updated         2026-11-02T10:00:00.000Z
`);
    expect(client.stderr.getFullOutput()).not.toContain('serve requests');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:private-inference', value: 'private-inference' },
      { key: 'subcommand:models', value: 'models' },
      { key: 'subcommand:inspect', value: 'inspect' },
      { key: 'argument:slug', value: '[REDACTED]' },
    ]);
  });

  it.each([
    [
      { ...provider, status: 'inactive' },
      'Inactive',
      'Enable its provider so it can serve requests',
      'providers update acme-vllm --enable',
    ],
    [
      null,
      'Not found',
      'Move it to an existing provider so it can serve requests',
      'models update acme-llama --provider <PROVIDER>',
    ],
  ])('flags the provider %j with a recovery', async (joined, state, when, next) => {
    useModel({ ...privateModel, provider: joined });

    expect(await run('acme-llama')).toBe(0);

    const stdout = client.stdout.getFullOutput();
    expect(stdout).toContain(`  Provider        acme-vllm (${state})\n`);
    expect(stripAnsi(client.stderr.getFullOutput())).toContain(
      `\n  ${when}:\n    vercel ai-gateway private-inference ${next}\n`
    );
  });

  it('writes the model with its gatewayModelId, and any recovery, with --json', async () => {
    useModel({
      ...privateModel,
      provider: { ...provider, status: 'inactive' },
    });

    expect(await run('acme-llama', '--json')).toBe(0);

    expect(client.stderr.getFullOutput()).toBe('');
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      privateModel: {
        ...privateModel,
        provider: { ...provider, status: 'inactive' },
        gatewayModelId: 'private/acme-llama',
      },
      next: [
        {
          command:
            'vercel ai-gateway private-inference providers update acme-vllm --enable',
          argv: 'vercel ai-gateway private-inference providers update acme-vllm --enable'.split(
            ' '
          ),
          when: 'Enable its provider so it can serve requests',
        },
      ],
    });
  });

  it('names a missing model and the list command', async () => {
    useModel({ error: { code: 'private_model_not_found' } }, 404);

    expect(await run('acme-llama')).toBe(1);

    expect(stripAnsi(client.stderr.getFullOutput())).toContain(`\
${chars.fatal} Couldn't find private model acme-llama in acme.

  List private models:
    vercel ai-gateway private-inference models list
`);
  });

  it('accepts the Model ID private/<slug> for the slug', async () => {
    useModel();

    expect(await run('private/acme-llama')).toBe(0);

    expect(client.stdout.getFullOutput()).toContain(
      '  Model ID        private/acme-llama\n'
    );
  });

  it.each([
    'private/',
    'Private/acme-llama',
    'private/private/acme-llama',
  ])('strips only the exact prefix, once, so %s is rejected', async arg => {
    expect(await run(arg, '--json')).toBe(2);

    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      reason: 'invalid_arguments',
      message:
        'vercel ai-gateway private-inference models inspect takes one private model slug or private/<slug>. A slug is up to 64 letters, numbers, periods, underscores, or hyphens.',
      next: [{ command: 'vercel ai-gateway private-inference models list' }],
    });
  });

  it('answers --help from the metadata', () => {
    const path = ['private-inference', 'models', 'inspect', '--help'];
    expect(printCommandHelp(client, 'ai-gateway', path)).toBe(0);
    expect(stripAnsi(client.stdout.getFullOutput())).toMatch(
      /<slug> +Slug, or the Model ID private\/<slug>/
    );
  });

  it('shows capabilities when present on the model', async () => {
    useModel({ ...privateModel, capabilities: ['tool-use', 'reasoning'] });

    expect(await run('acme-llama')).toBe(0);

    expect(client.stdout.getFullOutput()).toContain(
      '  Capabilities    tool-use, reasoning\n'
    );
  });
});
