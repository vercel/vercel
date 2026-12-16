import { beforeEach, describe, expect, it } from 'vitest';
import stripAnsi from 'strip-ansi';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import aiGateway from '../../../../src/commands/ai-gateway';
import { printCommandHelp } from '../../../../src/commands/print-command-help';

const provider = {
  providerSlug: 'acme-vllm',
  credentialId: 'cred_1',
  displayName: 'Acme vLLM',
  baseUrl: 'https://llm.acme.dev/v1',
  compat: 'openai',
  zeroDataRetention: true,
  status: 'active',
  lastFourChars: 'abcd',
  createdAt: Date.parse('2026-11-01T10:00:00Z'),
  updatedAt: Date.parse('2026-11-02T10:00:00Z'),
};

const model = (slug: string, privateProviderSlug = 'acme-vllm') => ({
  privateModelSlug: slug,
  privateProviderSlug,
  apiModelId: `meta/${slug}`,
  status: 'active',
});

let modelCalls = 0;

function useProvider(
  models: unknown[],
  status = 200,
  body: unknown = provider
) {
  client.scenario.get('/ai-gateway/private-providers/get', (req, res) => {
    expect(req.query.providerSlug).toBe('acme-vllm');
    res.status(status).json(body);
  });
  client.scenario.get('/ai-gateway/private-models', (_req, res) => {
    modelCalls++;
    res.json({ privateModels: models });
  });
}

const PATH = ['ai-gateway', 'private-inference', 'providers', 'inspect'];

function run(...args: string[]) {
  client.setArgv(...PATH, ...args);
  return aiGateway(client);
}

describe('ai-gateway private-inference providers inspect', () => {
  beforeEach(() => {
    useUser();
    const team = useTeam('team_acme');
    team.slug = 'acme';
    client.config.currentTeam = team.id;
    modelCalls = 0;
  });

  it('shows the provider, then the private models that use it', async () => {
    useProvider([model('llama'), model('other', 'elsewhere')]);
    client.stdout.isTTY = false;

    expect(await run('acme-vllm')).toBe(0);

    expect(client.stdout.getFullOutput()).toBe(`\
  Slug                acme-vllm
  Name                Acme vLLM
  Connection Type     OpenAI Chat Completions (openai)
  Base URL            https://llm.acme.dev/v1
  API Key             ••••abcd
  Zero Data Retention Yes
  Status              Active
  Created             2026-11-01T10:00:00.000Z
  Updated             2026-11-02T10:00:00.000Z

Model ID\tAPI Model\tStatus
private/llama\tmeta/llama\tActive
`);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:private-inference', value: 'private-inference' },
      { key: 'subcommand:providers', value: 'providers' },
      { key: 'subcommand:inspect', value: 'inspect' },
      { key: 'argument:slug', value: '[REDACTED]' },
    ]);
  });

  it('matches the provider slug of its models in any case', async () => {
    useProvider([model('llama', 'Acme-VLLM'), model('mistral', 'ACME-VLLM')]);
    client.stdout.isTTY = false;

    expect(await run('acme-vllm')).toBe(0);

    expect(client.stdout.getFullOutput()).toContain(`
Model ID\tAPI Model\tStatus
private/llama\tmeta/llama\tActive
private/mistral\tmeta/mistral\tActive
`);
  });

  it('shows local times with their age on a terminal', async () => {
    useProvider(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(slug => model(slug)));

    expect(await run('acme-vllm')).toBe(0);

    const stdout = stripAnsi(client.stdout.getFullOutput());
    expect(stdout).toMatch(
      /Created {13}2026-11-0\d \d\d:\d\d \S+ \(\d+d ago\)/
    );
    expect(stdout).toMatch(/private\/e +meta\/e +Active\n$/);
    expect(stripAnsi(client.stderr.getFullOutput())).toContain(`\
  7 private models
  and 2 more

  List all of them:
    vercel ai-gateway private-inference models list --provider acme-vllm
`);
  });

  it('suggests discovery when no private model uses it', async () => {
    useProvider([]);

    expect(await run('acme-vllm')).toBe(0);

    expect(stripAnsi(client.stderr.getFullOutput())).toContain(`\
  No private models use this provider.

  See the models it serves:
    vercel ai-gateway private-inference providers discover acme-vllm
`);
  });

  it('writes the provider alone with --json', async () => {
    useProvider([model('llama')]);

    expect(await run('acme-vllm', '--json')).toBe(0);

    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      privateProvider: provider,
    });
    expect(client.stderr.getFullOutput()).toBe('');
    expect(modelCalls).toBe(0);
  });

  it('names a missing provider and the list command', async () => {
    useProvider([], 404, { error: { code: 'private_provider_not_found' } });

    expect(await run('acme-vllm', '--json')).toBe(1);

    expect(client.stdout.getFullOutput()).toBe('');
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      reason: 'not_found',
      message: "Couldn't find private provider acme-vllm in acme.",
      next: [{ command: 'vercel ai-gateway private-inference providers list' }],
      data: { httpStatus: 404, code: 'private_provider_not_found' },
    });
  });

  it.each([
    [[], 'missing_arguments'],
    [['a', 'b'], 'invalid_arguments'],
    [['private/llama'], 'invalid_arguments'],
  ])('rejects %j before any request', async (args, reason) => {
    expect(await run(...args, '--json')).toBe(2);

    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      reason,
      message:
        'vercel ai-gateway private-inference providers inspect takes one private provider slug. A slug is up to 64 letters, numbers, periods, underscores, or hyphens.',
      next: [{ command: 'vercel ai-gateway private-inference providers list' }],
    });
  });

  it('answers --help from the metadata', () => {
    const path = ['private-inference', 'providers', 'inspect', '--help'];
    expect(printCommandHelp(client, 'ai-gateway', path)).toBe(0);
    expect(stripAnsi(client.stdout.getFullOutput())).toContain(
      'vercel ai-gateway private-inference providers inspect <slug> [options]'
    );
  });
});
