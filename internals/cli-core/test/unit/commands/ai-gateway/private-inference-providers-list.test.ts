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
  ownerId: 'team_acme',
  providerSlug,
  credentialId: `cred_${providerSlug}`,
  displayName: `${providerSlug} cluster`,
  baseUrl: `https://${providerSlug}.example.com/v1`,
  compat: 'openai',
  zeroDataRetention: false,
  status: 'active',
  deleted: false,
  lastFourChars: 'abcd',
  createdAt: 1,
  updatedAt: 2,
  ...overrides,
});

let queries: Record<string, unknown>[];

function useProviders(status: number, body: unknown) {
  client.scenario.get('/ai-gateway/private-providers', (req, res) => {
    queries.push(req.query as Record<string, unknown>);
    res.status(status).json(body);
  });
}

function run(...args: string[]) {
  client.setArgv('ai-gateway', 'private-inference', 'providers', ...args);
  return aiGateway(client);
}

function stderrJson() {
  const lines = client.stderr.getFullOutput().trim().split('\n');
  return JSON.parse(lines[lines.length - 1]);
}

describe('ai-gateway private-inference providers list', () => {
  beforeEach(() => {
    useUser();
    const team = useTeam('team_acme');
    team.slug = 'acme';
    client.config.currentTeam = team.id;
    queries = [];
  });

  it('prints a table sorted by slug', async () => {
    useProviders(200, {
      privateProviders: [
        provider('vllm', { compat: 'anthropic', status: 'inactive' }),
        provider('ollama'),
      ],
    });

    expect(await run('list')).toBe(0);

    const stdout = client.stdout.getFullOutput();
    expect(stdout).toMatch(/Slug\s+Name\s+Connection Type\s+Base URL\s+Status/);
    expect(stdout.indexOf('ollama')).toBeLessThan(stdout.indexOf('vllm'));
    expect(stdout).toMatch(
      /vllm\s+vllm cluster\s+anthropic\s+https:\/\/vllm\.example\.com\/v1\s+Inactive/
    );
    expect(client.stderr.getFullOutput()).toContain(
      '2 private providers in acme'
    );
    expect(queries[0]).not.toHaveProperty('ownerId');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:private-inference', value: 'private-inference' },
      { key: 'subcommand:providers', value: 'providers' },
      { key: 'subcommand:list', value: 'list' },
    ]);
  });

  it('writes tab-separated rows when stdout is not a terminal', async () => {
    useProviders(200, {
      privateProviders: [provider('ollama', { displayName: '' })],
    });
    client.stdout.isTTY = false;

    expect(await run('ls')).toBe(0);

    expect(client.stdout.getFullOutput()).toBe(
      'Slug\tName\tConnection Type\tBase URL\tStatus\n' +
        'ollama\t-\topenai\thttps://ollama.example.com/v1\tActive\n'
    );
  });

  it('points to providers create when the team has none', async () => {
    useProviders(200, { privateProviders: [] });
    client.stdout.isTTY = false;

    expect(await run('list')).toBe(0);

    expect(client.stderr.getFullOutput()).toContain(
      '  No private providers in acme.\n\n  Create one:\n' +
        '    vercel ai-gateway private-inference providers create <SLUG> --base-url <URL>\n'
    );
    expect(client.stdout.getFullOutput()).toBe(
      'Slug\tName\tConnection Type\tBase URL\tStatus\n'
    );
  });

  it('prints only the JSON document with --json', async () => {
    useProviders(200, {
      privateProviders: [provider('vllm'), provider('ollama')],
    });

    expect(await run('list', '--json')).toBe(0);

    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      privateProviders: [provider('ollama'), provider('vllm')],
    });
    expect(client.stderr.getFullOutput()).toBe('');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:private-inference', value: 'private-inference' },
      { key: 'subcommand:providers', value: 'providers' },
      { key: 'subcommand:list', value: 'list' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  it("says the role can't read private inference resources on a 403", async () => {
    useProviders(403, {
      error: { code: 'forbidden', message: 'Not authorized' },
    });

    expect(await run('list')).toBe(1);

    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      `${chars.fatal} Your role on acme can't read private inference resources.\n\n` +
        '  Ask a team owner for a role that can, such as Developer.\n'
    );
    expect(stderr).not.toContain('Not authorized');
  });

  it("keeps the API's message out of the headline on other failures", async () => {
    useProviders(500, {
      error: { code: 'internal_error', message: 'Database unavailable' },
    });

    expect(await run('list', '--json')).toBe(1);

    expect(client.stdout.getFullOutput()).toBe('');
    expect(stderrJson()).toMatchObject({
      status: 'error',
      reason: 'api_error',
      message: 'Failed to list private providers.',
      data: { httpStatus: 500, remoteMessage: 'Database unavailable' },
    });
  });

  it('rejects arguments and unknown options before any request', async () => {
    useProviders(200, { privateProviders: [] });

    expect(await run('list', 'ollama')).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'vercel ai-gateway private-inference providers list takes no arguments.'
    );

    expect(await run('list', '--limit', '5', '--json')).toBe(2);
    expect(stderrJson()).toMatchObject({ reason: 'invalid_arguments' });
    expect(queries).toHaveLength(0);
  });

  it('reports an unknown command in the group', async () => {
    expect(await run('nope')).toBe(2);

    expect(client.stderr.getFullOutput()).toContain(
      'Unknown command nope for vercel ai-gateway private-inference providers.'
    );
  });

  it('runs providers list for the bare group, with --json', async () => {
    useProviders(200, { privateProviders: [provider('ollama')] });

    expect(await run('--json')).toBe(0);

    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      privateProviders: [provider('ollama')],
    });
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:private-inference', value: 'private-inference' },
      { key: 'subcommand:providers', value: 'providers' },
      { key: 'subcommand:list', value: 'default' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  it('documents the bare group and the list in help', () => {
    expect(
      printGroupHelp(client, 'ai-gateway', ['private-inference', 'providers'])
    ).toBe(undefined);
    expect(
      printCommandHelp(client, 'ai-gateway', [
        'private-inference',
        'providers',
        '--help',
      ])
    ).toBe(0);
    const groupHelp = stripAnsi(client.stdout.getFullOutput());
    expect(groupHelp).toContain(
      'List the private providers in the current team'
    );
    expect(groupHelp).toMatch(/list\s+List the private providers/);

    client.reset();
    const path = ['private-inference', 'providers', 'list', '--help'];
    expect(printCommandHelp(client, 'ai-gateway', path)).toBe(0);
    expect(stripAnsi(client.stdout.getFullOutput())).toContain(
      'vercel ai-gateway private-inference providers list --json'
    );
  });
});
