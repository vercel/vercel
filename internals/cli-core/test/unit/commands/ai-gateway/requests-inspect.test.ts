import { beforeEach, describe, expect, it } from 'vitest';
import stripAnsi from 'strip-ansi';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import aiGateway from '../../../../src/commands/ai-gateway';
import chars from '../../../../src/util/output/chars';
import { printCommandHelp } from '../../../../src/commands/print-command-help';

const ID = 'gen_01KA0Z5V7M3QK8T2N9X4B6C1DE';
const request = {
  generationId: ID,
  timestamp: '2026-11-15T18:58:00.000Z',
  projectId: 'prj_web',
  keyId: 'key_1',
  authMethod: 'api-key',
  environment: 'production',
  aiModel: 'openai/gpt-5',
  aiModelType: 'language',
  aiProvider: 'openai',
  servedSpeed: 'priority',
  httpStatus: 200,
  clientSessionId: 'sess-1',
  clientSessionIdSource: 'header',
  codingAgent: 'Codex',
  credentialOwnerId: 'usr_alice',
  spendAttribution: 'user',
  requestId: 'iad1::abc12-1763233080000-def456',
  inputTokens: 12034,
  outputTokens: 1201,
  reasoningTokens: 320,
  cachedInputTokens: 9000,
  cacheCreationInputTokens: 1,
  cost: 0.25,
  billedCost: 0.2706,
  requestDurationMs: 8200,
  timeToFirstTokenMs: 640,
  tokensPerSecond: 146.46,
};

let queries: unknown[];

function useRequest(body: unknown = { request }, status = 200) {
  client.scenario.get('/ai-gateway/requests/get', (req, res) => {
    queries.push(req.query);
    res.status(status).json(body);
  });
}

function run(...args: string[]) {
  client.setArgv('ai-gateway', 'requests', 'inspect', ...args);
  return aiGateway(client);
}

const stderrText = () => stripAnsi(client.stderr.getFullOutput());
const stderrJson = () => JSON.parse(stderrText().trim().split('\n').pop()!);

describe('ai-gateway requests inspect', () => {
  beforeEach(() => {
    useUser();
    const team = useTeam('team_acme');
    team.slug = 'acme';
    client.config.currentTeam = team.id;
    client.stdout.isTTY = false;
    queries = [];
  });

  it('shows the model, status, tokens, cost, and timing', async () => {
    useRequest();

    expect(await run(ID)).toBe(0);

    expect(client.stdout.getFullOutput()).toBe(`\
  Generation ID       ${ID}
  Time                2026-11-15T18:58:00.000Z
  Status              200
  Model               openai/gpt-5
  Model Type          language
  Provider            openai
  Served Speed        priority
  Input Tokens        12,034
  Cached Input Tokens 9,000
  Cache Write Tokens  1
  Output Tokens       1,201
  Reasoning Tokens    320
  Cost                $0.2706
  Duration            8.2s
  First Token         640ms
  Throughput          146.5 tokens/s
  Project ID          prj_web
  Environment         production
  Key ID              key_1
  Auth Method         api-key
  User ID             usr_alice
  Spend Attribution   user
  Session ID          sess-1
  Agent               Codex
  Request ID          iad1::abc12-1763233080000-def456
`);
    expect(queries).toEqual([{ teamId: 'team_acme', generationId: ID }]);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:requests', value: 'requests' },
      { key: 'subcommand:inspect', value: 'inspect' },
      { key: 'argument:request', value: '[REDACTED]' },
    ]);
  });

  it('leaves out what the request did not have', async () => {
    const failed = {
      ...request,
      httpStatus: 429,
      ...{ aiModelType: '', servedSpeed: '', keyId: '', codingAgent: '' },
      ...{ credentialOwnerId: '', spendAttribution: '' },
      ...{ clientSessionId: '', outputTokens: 0, reasoningTokens: 0 },
      ...{ cachedInputTokens: 0, cacheCreationInputTokens: 0, billedCost: 0 },
      ...{ timeToFirstTokenMs: 0, tokensPerSecond: 0, requestDurationMs: 412 },
    };
    useRequest({ request: failed });

    expect(await run(ID)).toBe(0);

    expect(client.stdout.getFullOutput()).toBe(`\
  Generation ID       ${ID}
  Time                2026-11-15T18:58:00.000Z
  Status              429
  Model               openai/gpt-5
  Provider            openai
  Input Tokens        12,034
  Cached Input Tokens 0
  Cache Write Tokens  0
  Output Tokens       0
  Reasoning Tokens    0
  Cost                $0.0000
  Duration            412ms
  Project ID          prj_web
  Environment         production
  Auth Method         api-key
  Request ID          iad1::abc12-1763233080000-def456
`);
  });

  it('writes the request as the API returned it with --json', async () => {
    useRequest();

    expect(await run(ID, '--json')).toBe(0);

    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({ request });
    expect(client.stderr.getFullOutput()).toBe('');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:requests', value: 'requests' },
      { key: 'subcommand:inspect', value: 'inspect' },
      { key: 'argument:request', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  it('names a missing request and the list command', async () => {
    useRequest(
      { error: { code: 'not_found', message: 'Remote message' } },
      404
    );

    expect(await run(ID)).toBe(1);

    expect(stderrText()).toContain(`\
${chars.fatal} Couldn't find request ${ID} in acme.

  List requests:
    vercel ai-gateway requests list
`);
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it.each([
    [404, 'not_found', 'not_found', `Couldn't find request ${ID} in acme.`, 1],
    [
      403,
      'forbidden',
      'permission_denied',
      "acme can't read AI Gateway usage",
      1,
    ],
    [
      503,
      'logs_unavailable',
      'api_error',
      'logs are temporarily unavailable',
      1,
    ],
    [
      400,
      'bad_request',
      'invalid_arguments',
      `Can't inspect request ${ID}. The Vercel API rejected a value.`,
      2,
    ],
  ])('reports a %i %s as %s', async (status, code, reason, message, exit) => {
    useRequest({ error: { code, message: 'Remote message' } }, status);

    expect(await run(ID, '--json')).toBe(exit);

    expect(client.stdout.getFullOutput()).toBe('');
    expect(stderrJson()).toMatchObject({ status: 'error', reason });
    expect(stderrJson().message).toContain(message);
    expect(stderrJson().message).not.toContain('Remote message');
  });

  it('says when to try again when logs are unavailable, not to shorten a time range', async () => {
    client.scenario.get('/ai-gateway/requests/get', (_req, res) => {
      res.set('Retry-After', '5');
      res.status(503).json({ error: { code: 'logs_unavailable' } });
    });

    expect(await run(ID)).toBe(1);

    expect(stderrText()).toContain(
      `${chars.fatal} Failed to inspect request ${ID}. AI Gateway logs are temporarily unavailable.\n\n  Try again in 5 seconds.\n`
    );
    expect(stderrText()).not.toContain('time range');
  });

  it.each([
    [[], 'missing_arguments'],
    [['01KA0Z5V7M3QK8T2N9X4B6C1DE'], 'invalid_arguments'],
    [['gen_01KA0Z5V7M3QK8T2N9X4B6C1D!'], 'invalid_arguments'],
    [[ID, ID], 'invalid_arguments'],
  ])('rejects the arguments %j before any request', async (args, reason) => {
    useRequest();

    expect(await run(...args, '--json')).toBe(2);

    expect(stderrJson()).toMatchObject({
      reason,
      message:
        'vercel ai-gateway requests inspect takes one Generation ID: gen_ and 26 letters or numbers.',
      next: [{ command: 'vercel ai-gateway requests list' }],
    });
    expect(queries).toEqual([]);
  });

  it('rejects an unknown option and answers --help from the metadata', async () => {
    expect(await run(ID, '--since', '1h')).toBe(2);
    expect(stderrText()).toContain('unknown or unexpected option: --since');

    const path = ['requests', 'inspect', '--help'];
    expect(printCommandHelp(client, 'ai-gateway', path)).toBe(0);
    expect(stripAnsi(client.stdout.getFullOutput())).toMatch(
      /<request> +Generation ID, as shown by requests list/
    );
  });
});
