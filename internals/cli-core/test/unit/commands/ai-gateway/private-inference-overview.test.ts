import { beforeEach, describe, expect, it } from 'vitest';
import stripAnsi from 'strip-ansi';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import aiGateway from '../../../../src/commands/ai-gateway';
import chars from '../../../../src/util/output/chars';
import {
  printCommandHelp,
  printGroupHelp,
} from '../../../../src/commands/print-command-help';

const provider = (providerSlug: string, overrides = {}) => ({
  providerSlug,
  displayName: `${providerSlug} cluster`,
  baseUrl: `https://${providerSlug}.example.com/v1`,
  compat: 'openai',
  status: 'active',
  ...overrides,
});

const model = (privateModelSlug: string, privateProviderSlug: string) => ({
  privateModelSlug,
  privateProviderSlug,
  apiModelId: `meta-llama/${privateModelSlug}`,
  status: 'active',
});

let queries: Record<string, unknown>[];

const FAILURES: Record<number, { code: string; message: string }> = {
  403: { code: 'forbidden', message: 'Not authorized' },
  500: { code: 'internal_error', message: 'Database unavailable' },
};

function useApi(
  privateProviders: unknown[],
  privateModels: unknown[],
  modelsStatus = 200
) {
  client.scenario.get('/ai-gateway/private-providers', (req, res) => {
    queries.push(req.query as Record<string, unknown>);
    res.json({ privateProviders });
  });
  client.scenario.get('/ai-gateway/private-models', (req, res) => {
    queries.push(req.query as Record<string, unknown>);
    res
      .status(modelsStatus)
      .json(
        modelsStatus === 200
          ? { privateModels }
          : { error: FAILURES[modelsStatus] }
      );
  });
}

function run(...args: string[]) {
  client.setArgv('ai-gateway', 'private-inference', ...args);
  return aiGateway(client);
}

function stderrJson() {
  const lines = client.stderr.getFullOutput().trim().split('\n');
  return JSON.parse(lines[lines.length - 1]);
}

describe('ai-gateway private-inference', () => {
  beforeEach(() => {
    useUser();
    const team = useTeam('team_acme');
    team.slug = 'acme';
    client.config.currentTeam = team.id;
    queries = [];
  });

  it("nests each provider's models under it, unlisted providers last", async () => {
    useApi(
      [
        provider('vllm', { status: 'inactive' }),
        provider('ollama', { displayName: 'ollama', compat: 'anthropic' }),
        provider('idle'),
      ],
      [
        model('qwen', 'ollama'),
        model('stray', 'gone'),
        model('llama', 'vllm'),
        model('gemma', 'ollama'),
      ]
    );

    expect(await run()).toBe(0);

    expect(stripAnsi(client.stdout.getFullOutput())).toBe(
      [
        '  idle · idle cluster · openai · https://idle.example.com/v1 · Active',
        '    No private models.',
        '',
        '  ollama · anthropic · https://ollama.example.com/v1 · Active',
        '    private/gemma    meta-llama/gemma    Active',
        '    private/qwen     meta-llama/qwen     Active',
        '',
        '  vllm · vllm cluster · openai · https://vllm.example.com/v1 · Inactive',
        '    private/llama    meta-llama/llama    Active',
        '',
        '  gone · not in the providers list',
        '    private/stray    meta-llama/stray    Active',
        '',
      ].join('\n')
    );
    expect(client.stderr.getFullOutput()).toContain(
      '3 private providers and 4 private models in acme'
    );
    expect(queries).toHaveLength(2);
    expect(queries[0]).not.toHaveProperty('ownerId');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:private-inference', value: 'private-inference' },
    ]);
  });

  it('prints providers with nested models as JSON', async () => {
    useApi(
      [provider('vllm'), provider('idle')],
      [model('llama', 'vllm'), model('stray', 'gone')]
    );

    expect(await run('--json')).toBe(0);

    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      privateProviders: [
        { ...provider('idle'), privateModels: [] },
        {
          ...provider('vllm'),
          privateModels: [
            { ...model('llama', 'vllm'), gatewayModelId: 'private/llama' },
          ],
        },
      ],
      privateModelsWithoutProvider: [
        { ...model('stray', 'gone'), gatewayModelId: 'private/stray' },
      ],
    });
    expect(client.stderr.getFullOutput()).toBe('');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:private-inference', value: 'private-inference' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  it('writes one tab-separated row per model when stdout is not a terminal', async () => {
    useApi([provider('vllm'), provider('idle')], [model('llama', 'vllm')]);
    client.stdout.isTTY = false;

    expect(await run()).toBe(0);

    expect(client.stdout.getFullOutput()).toBe(
      'Provider\tModel ID\tAPI Model\tStatus\n' +
        'idle\t-\t-\t-\n' +
        'vllm\tprivate/llama\tmeta-llama/llama\tActive\n'
    );
  });

  it('points to providers create when the team has none', async () => {
    useApi([], []);

    expect(await run()).toBe(0);

    expect(client.stderr.getFullOutput()).toContain(
      '  No private providers in acme.\n\n  Create one:\n' +
        '    vercel ai-gateway private-inference providers create <SLUG> --base-url <URL>\n'
    );
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it("says the role can't read private inference resources on a 403", async () => {
    useApi([], [], 403);

    expect(await run()).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      `${chars.fatal} Your role on acme can't read private inference resources.\n\n` +
        '  Ask a team owner for a role that can, such as Developer.\n'
    );

    expect(await run('--json')).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(stderrJson()).toMatchObject({
      status: 'error',
      reason: 'permission_denied',
      data: {
        recovery: 'Ask a team owner for a role that can, such as Developer.',
      },
    });
  });

  it("keeps the API's message out of the headline on other failures", async () => {
    useApi([], [], 500);

    expect(await run('--json')).toBe(1);

    expect(stderrJson()).toMatchObject({
      reason: 'api_error',
      message: 'Failed to list private providers and models.',
      data: { httpStatus: 500, remoteMessage: 'Database unavailable' },
    });
  });

  it('rejects unknown commands and options before any request', async () => {
    expect(await run('nope')).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'Unknown command nope for vercel ai-gateway private-inference.'
    );

    expect(await run('--limit', '5', '--json')).toBe(2);
    expect(stderrJson()).toMatchObject({ reason: 'invalid_arguments' });
    expect(queries).toHaveLength(0);
  });

  it('writes the JSON error document for an unknown command typed with --json', async () => {
    expect(await run('provders', '--json')).toBe(2);

    const stderr = client.stderr.getFullOutput();
    expect(stderr.trim().split('\n')).toHaveLength(1);
    expect(JSON.parse(stderr)).toMatchObject({
      status: 'error',
      reason: 'unknown_command',
      message:
        'Unknown command provders for vercel ai-gateway private-inference.',
      next: [{ command: 'vercel ai-gateway private-inference --help' }],
    });
    expect(client.stdout.getFullOutput()).toBe('');
    expect(queries).toHaveLength(0);
  });

  it('runs the overview bare and documents it in help', () => {
    expect(printGroupHelp(client, 'ai-gateway', ['private-inference'])).toBe(
      undefined
    );
    const path = ['private-inference', '--help'];
    expect(printCommandHelp(client, 'ai-gateway', path)).toBe(0);
    const help = stripAnsi(client.stdout.getFullOutput());
    expect(help).toContain('Show each private provider (an inference endpoint');
    expect(help).toContain('vercel ai-gateway private-inference --json');
  });
});
