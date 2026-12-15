import { beforeEach, describe, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import stripAnsi from 'strip-ansi';
import aiGateway from '../../../../src/commands/ai-gateway';
import {
  printCommandHelp,
  printGroupHelp,
} from '../../../../src/commands/print-command-help';

const model = (privateModelSlug: string, overrides = {}) => ({
  ownerId: 'team_acme',
  privateModelSlug,
  privateProviderSlug: 'vllm',
  apiModelId: `meta-llama/${privateModelSlug}`,
  displayName: privateModelSlug,
  status: 'active',
  type: 'language',
  deleted: false,
  createdAt: 1,
  updatedAt: 2,
  ...overrides,
});

let requests: string[];

function useApi(privateModels: unknown[] = [], modelsStatus = 200) {
  client.scenario.get('/ai-gateway/private-models', (_req, res) => {
    requests.push('models');
    res
      .status(modelsStatus)
      .json(
        modelsStatus === 200
          ? { privateModels }
          : { error: { code: 'forbidden', message: 'Not authorized' } }
      );
  });
  client.scenario.get('/ai-gateway/private-providers', (_req, res) => {
    requests.push('providers');
    res.json({
      privateProviders: [{ providerSlug: 'vllm' }, { providerSlug: 'ollama' }],
    });
  });
}

function run(...args: string[]) {
  client.setArgv('ai-gateway', 'private-inference', 'models', 'list', ...args);
  return aiGateway(client);
}

function stderrJson() {
  const lines = client.stderr.getFullOutput().trim().split('\n');
  return JSON.parse(lines[lines.length - 1]);
}

describe('ai-gateway private-inference models list', () => {
  beforeEach(() => {
    useUser();
    const team = useTeam('team_acme');
    team.slug = 'acme';
    client.config.currentTeam = team.id;
    requests = [];
  });

  it('shows each model by its private/<slug> ID, sorted by slug', async () => {
    useApi([
      model('qwen', { privateProviderSlug: 'ollama', type: undefined }),
      model('llama', { status: 'inactive' }),
    ]);

    expect(await run()).toBe(0);

    const stdout = client.stdout.getFullOutput();
    expect(stdout).toMatch(/Model ID\s+Provider\s+API Model\s+Type\s+Status/);
    expect(stdout).toMatch(
      /private\/llama\s+vllm\s+meta-llama\/llama\s+language\s+Inactive\n.*private\/qwen\s+ollama\s+meta-llama\/qwen\s+-\s+Active/
    );
    expect(client.stderr.getFullOutput()).toContain('2 private models in acme');
    expect(requests).toEqual(['models']);
  });

  it("flags an active model whose provider can't serve it", async () => {
    const joined = (status: string, deleted = false) => ({
      providerSlug: 'vllm',
      status,
      deleted,
    });
    useApi([
      model('a-off', { provider: joined('inactive') }),
      model('b-gone', { provider: null }),
      model('c-deleted', { provider: joined('active', true) }),
      model('d-idle', { status: 'inactive', provider: null }),
      model('e-ok', { provider: joined('active') }),
    ]);
    client.stdout.isTTY = false;

    expect(await run()).toBe(0);

    const rows = client.stdout
      .getFullOutput()
      .trim()
      .split('\n')
      .map(row => row.split('\t').pop());
    expect(rows).toEqual([
      'Status',
      'Active (provider off)',
      'Active (no provider)',
      'Active (no provider)',
      'Inactive',
      'Active',
    ]);
  });

  it('adds gatewayModelId to every model in JSON', async () => {
    useApi([model('qwen'), model('llama')]);

    expect(await run('--json')).toBe(0);

    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      privateModels: [
        { ...model('llama'), gatewayModelId: 'private/llama' },
        { ...model('qwen'), gatewayModelId: 'private/qwen' },
      ],
    });
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it("filters to one provider's models with --provider", async () => {
    useApi([model('llama'), model('qwen', { privateProviderSlug: 'ollama' })]);

    expect(await run('--provider', 'ollama', '--json')).toBe(0);

    const { privateModels } = JSON.parse(client.stdout.getFullOutput());
    expect(privateModels).toEqual([
      expect.objectContaining({ gatewayModelId: 'private/qwen' }),
    ]);
    expect(requests.sort()).toEqual(['models', 'providers']);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:private-inference', value: 'private-inference' },
      { key: 'subcommand:models', value: 'models' },
      { key: 'subcommand:list', value: 'list' },
      { key: 'option:provider', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  it('matches the --provider slug case-insensitively', async () => {
    useApi([model('llama'), model('qwen', { privateProviderSlug: 'Ollama' })]);

    expect(await run('--provider', 'OLLAMA', '--json')).toBe(0);

    const { privateModels } = JSON.parse(client.stdout.getFullOutput());
    expect(privateModels).toEqual([
      expect.objectContaining({ gatewayModelId: 'private/qwen' }),
    ]);
  });

  it('fails as not_found when the team has no provider with that slug', async () => {
    useApi([model('llama')]);

    expect(await run('--provider', 'vlm', '--json')).toBe(1);

    expect(client.stdout.getFullOutput()).toBe('');
    expect(stderrJson()).toMatchObject({
      status: 'error',
      reason: 'not_found',
      message: "Couldn't find private provider vlm in acme.",
      next: [
        {
          command: 'vercel ai-gateway private-inference providers list',
          argv: [
            'vercel',
            'ai-gateway',
            'private-inference',
            'providers',
            'list',
          ],
          when: 'List private providers',
        },
      ],
    });
  });

  it('rejects a --provider that is not a slug before any request', async () => {
    useApi();

    expect(await run('--provider', 'acme vllm', '--json')).toBe(2);

    expect(stderrJson()).toMatchObject({
      reason: 'invalid_arguments',
      message: "Can't list private models. The --provider value is invalid.",
      data: { issues: [{ field: 'provider', reason: 'invalid_arguments' }] },
    });
    expect(requests).toEqual([]);
  });

  it('suggests creating a model for a provider that has none', async () => {
    useApi([model('llama')]);

    expect(await run('--provider', 'ollama')).toBe(0);

    expect(client.stderr.getFullOutput()).toContain(
      '  No private models match this filter. Remove --provider to see all private models.\n\n' +
        '  Create one for ollama:\n' +
        '    vercel ai-gateway private-inference models create --provider ollama --api-model <MODEL>\n'
    );
  });

  it('points to models create when the team has none', async () => {
    useApi();
    client.stdout.isTTY = false;

    expect(await run()).toBe(0);

    expect(client.stderr.getFullOutput()).toContain(
      '  No private models in acme.\n\n  Create one:\n' +
        '    vercel ai-gateway private-inference models create --provider <PROVIDER> --api-model <MODEL>\n'
    );
    expect(client.stdout.getFullOutput()).toBe(
      'Model ID\tProvider\tAPI Model\tType\tStatus\n'
    );
  });

  it("says the role can't read private inference resources on a 403", async () => {
    useApi([], 403);

    expect(await run('--json')).toBe(1);

    expect(stderrJson()).toMatchObject({
      reason: 'permission_denied',
      message: "Your role on acme can't read private inference resources.",
    });
  });

  it('runs models list for the bare group, with --provider', async () => {
    useApi([model('llama'), model('qwen', { privateProviderSlug: 'ollama' })]);
    client.setArgv(
      'ai-gateway',
      'private-inference',
      'models',
      '--provider',
      'ollama',
      '--json'
    );

    expect(await aiGateway(client)).toBe(0);

    const { privateModels } = JSON.parse(client.stdout.getFullOutput());
    expect(privateModels).toEqual([
      expect.objectContaining({ gatewayModelId: 'private/qwen' }),
    ]);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:private-inference', value: 'private-inference' },
      { key: 'subcommand:models', value: 'models' },
      { key: 'subcommand:list', value: 'default' },
      { key: 'option:provider', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  it('documents the bare group in help', () => {
    const path = ['private-inference', 'models', '--help'];
    expect(printGroupHelp(client, 'ai-gateway', path.slice(0, 2))).toBe(
      undefined
    );
    expect(printCommandHelp(client, 'ai-gateway', path)).toBe(0);
    const help = stripAnsi(client.stdout.getFullOutput());
    expect(help).toContain('List the private models in the current team');
    expect(help).toMatch(/--provider <PROVIDER>/);
    expect(help).toContain(
      'vercel ai-gateway private-inference models --provider acme-vllm'
    );
  });
});
