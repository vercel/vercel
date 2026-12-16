import { beforeEach, describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import aiGateway from '../../../../src/commands/ai-gateway';
import Client, { type FetchOptions } from '../../../../src/util/client';
import chars from '../../../../src/util/output/chars';
import { printCommandHelp } from '../../../../src/commands/print-command-help';

const usage = {
  inputTokens: 12340,
  outputTokens: 2345,
  reasoningTokens: 120,
  cachedInputTokens: 900,
  cacheCreationInputTokens: 0,
};
const session = {
  clientSessionId: 'ses_a',
  requests: 1200,
  failedRequests: 3,
  firstTimestamp: '2026-11-15T17:00:00.000Z',
  lastTimestamp: '2026-11-15T18:58:00.000Z',
  ...usage,
  cost: 0.4,
  billedCost: 0.42,
  requestDurationMs: 61000,
  promptRequests: 12,
  avgCacheHitRate: 0.456,
  models: ['anthropic/claude-opus-4.8', 'openai/gpt-5.1'],
  providers: ['anthropic', 'openai'],
  last: {
    generationId: 'gen_01KA',
    aiModel: 'anthropic/claude-opus-4.8',
    aiProvider: 'anthropic',
    servedSpeed: '',
    httpStatus: 200,
    codingAgent: 'Claude Code',
    clientSessionIdSource: 'agent',
    keyId: 'key_1',
    projectId: 'prj_1',
    authMethod: 'api_key',
    appName: '',
    credentialOwnerId: 'usr_alice',
    spendAttribution: '',
    ...usage,
    billedCost: 0.01,
    requestDurationMs: 3400,
  },
};
const TOKENS = `\
  Input Tokens        12,340
  Cached Input Tokens 900
  Cache Write Tokens  0
  Output Tokens       2,345
  Reasoning Tokens    120
`;
const REQUESTS =
  'vercel ai-gateway requests list --session ses_a --since 2026-11-15T17:00:00.000Z --order asc';

let queries: Array<Record<string, string>>;

function useSession(body: unknown = { session }, status = 200) {
  client.scenario.get('/ai-gateway/sessions/get', (req, res) => {
    queries.push(req.query as Record<string, string>);
    res.status(status).json(body);
  });
}

const notFound = () =>
  useSession({ error: { code: 'not_found', message: 'Remote message' } }, 404);

function run(...args: string[]) {
  client.setArgv('ai-gateway', 'sessions', 'inspect', ...args);
  return aiGateway(client);
}

const stderr = () => stripAnsi(client.stderr.getFullOutput());
const stdoutJson = () => JSON.parse(client.stdout.getFullOutput());
const stderrJson = () => JSON.parse(stderr().trim().split('\n').pop()!);

describe('ai-gateway sessions inspect', () => {
  beforeEach(() => {
    useUser();
    const team = useTeam('team_acme');
    team.slug = 'acme';
    client.config.currentTeam = team.id;
    client.stdout.isTTY = false;
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-15T19:00:00Z'));
    queries = [];
  });

  it('shows the totals and the last request, then how to list its requests', async () => {
    useSession();

    expect(await run('ses_a')).toBe(0);

    expect(client.stdout.getFullOutput()).toBe(`\
  Session ID          ses_a
  Requests            1,200 (3 failed)
  First Request       2026-11-15T17:00:00.000Z
  Last Request        2026-11-15T18:58:00.000Z
  Request Time        1m 1s
  Cost                $0.4200
${TOKENS}\
  Cache Hit Rate      46% avg.
  Models              anthropic/claude-opus-4.8, openai/gpt-5.1
  Providers           anthropic, openai

  Last request
  Generation ID       gen_01KA
  Model               anthropic/claude-opus-4.8
  Provider            anthropic
  Status              200
  Agent               Claude Code
  Session ID Source   agent
  Auth Method         api_key
  Key ID              key_1
  Project ID          prj_1
  User ID             usr_alice
  Duration            3.4s
  Cost                $0.0100
${TOKENS}`);
    expect(stderr()).toContain(
      `\n  List the session's requests:\n    ${REQUESTS}\n`
    );
    const [{ until, ...query }] = queries;
    expect(Date.parse(until)).toBeGreaterThan(Date.now() - 60_000);
    expect(query).toEqual({ clientSessionId: 'ses_a', teamId: 'team_acme' });
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:sessions', value: 'sessions' },
      { key: 'subcommand:inspect', value: 'inspect' },
      { key: 'argument:session', value: '[REDACTED]' },
    ]);
  });

  it('leaves out empty values and shows at most 5 models', async () => {
    const models = ['a/1', 'a/2', 'a/3', 'a/4', 'a/5', 'a/6', 'a/7'];
    const shown = { appName: 'acme-app', servedSpeed: 'fast' };
    const last = { ...session.last, ...shown, credentialOwnerId: '' };
    const body = { ...session, models, last, failedRequests: 0 };
    useSession({ session: { ...body, avgCacheHitRate: null } });

    expect(await run('ses_a')).toBe(0);

    const stdout = client.stdout.getFullOutput();
    expect(stdout).toContain('  Requests            1,200\n');
    expect(stdout).toContain('a/1, a/2, a/3, a/4, a/5, and 2 more\n');
    expect(stdout).toContain('  Served Speed        fast\n');
    expect(stdout).toContain('  App                 acme-app\n');
    expect(stdout).not.toMatch(/Cache Hit Rate|User ID/);
  });

  it('sends the session ID untouched and the time range, with --json', async () => {
    useSession();
    const id = "it's a,b";

    expect(
      await run(id, '-s', '2026-11-09T00:00:00Z', '-u', '2026-11-10', '--json')
    ).toBe(0);

    expect(queries).toEqual([
      {
        clientSessionId: id,
        since: '2026-11-09T00:00:00.000Z',
        until: '2026-11-10T00:00:00.000Z',
        teamId: 'team_acme',
      },
    ]);
    expect(client.stderr.getFullOutput()).toBe('');
    const tail = '--since 2026-11-15T17:00:00.000Z --order asc';
    const argv = ['requests', 'list', '--session', id, ...tail.split(' ')];
    expect(stdoutJson()).toEqual({
      session,
      next: [
        {
          command: `vercel ai-gateway requests list --session 'it'\\''s a,b' ${tail}`,
          argv: ['vercel', 'ai-gateway', ...argv],
          when: "List the session's requests",
        },
      ],
    });
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:sessions', value: 'sessions' },
      { key: 'subcommand:inspect', value: 'inspect' },
      { key: 'argument:session', value: '[REDACTED]' },
      { key: 'option:since', value: '[REDACTED]' },
      { key: 'option:until', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  it.each([
    ['', 'until'],
    ['-u 1h', 'until'],
    ['-s 2d', 'since,until'],
    ['-s 2d -u 1h', 'since,until'],
  ])('sends since only when given, for %j', async (args, keys) => {
    useSession();
    expect(await run('ses_a', ...args.split(' ').filter(Boolean))).toBe(0);
    const { clientSessionId, teamId, ...window } = queries[0];
    expect(Object.keys(window).sort().join()).toBe(keys);
  });

  it('reads --json after -- as the session ID', async () => {
    useSession();

    expect(await run('--', '--json')).toBe(0);

    expect(queries[0].clientSessionId).toBe('--json');
    expect(client.stdout.getFullOutput()).toMatch(/^ {2}Session ID/);
  });

  it('quotes a placeholder-shaped ID in the requests step', async () => {
    useSession();
    expect(await run('<ABC>', '--json')).toBe(0);
    expect(stdoutJson().next[0]).toMatchObject({
      command: `vercel ai-gateway requests list '--session=<ABC>' --since ${session.firstTimestamp} --order asc`,
      argv: expect.arrayContaining(['--session=<ABC>']),
    });
  });

  it('quotes a placeholder-shaped ID in the wider not-found step', async () => {
    notFound();
    expect(await run('<ABC>', '-s', '2d', '--json')).toBe(1);
    expect(stderrJson().next[0].command).toBe(
      "vercel ai-gateway sessions inspect -- '<ABC>'"
    );
  });

  it('shows an unparsable first request time as is, without --since', async () => {
    useSession({ session: { ...session, firstTimestamp: 'soon' } });

    expect(await run('ses_a')).toBe(0);

    expect(client.stdout.getFullOutput()).toContain(
      'First Request       soon\n'
    );
    expect(stderr()).toContain('list --session ses_a --order asc\n');
  });

  it('takes a session ID that starts with - after --', async () => {
    useSession();

    expect(await run('--json', '--', '-nano')).toBe(0);

    expect(queries[0].clientSessionId).toBe('-nano');
    expect(stdoutJson().next[0].argv.slice(2)).toEqual([
      'requests',
      'list',
      '--session=-nano',
      '--since',
      '2026-11-15T17:00:00.000Z',
      '--order',
      'asc',
    ]);
  });

  it.each([
    [['ses_a']],
    [['ses_a', '--since', '7d']],
  ])('says a missing session has no requests in the last 7 days for %j', async args => {
    notFound();

    expect(await run(...args)).toBe(1);

    expect(stderr()).toContain(`\
${chars.fatal} Couldn't find session ses_a in acme. It has no requests in the last 7 days.

  A session can be inspected for 7 days after its last request.

  List recent sessions:
    vercel ai-gateway sessions list
`);
    expect(stderr()).not.toMatch(/--since|sessions inspect/);
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('suggests the last 7 days when the time range is shorter', async () => {
    notFound();

    const scope = ['--scope', 'acme'];
    expect(await run(...scope, '-s', '2d', '--json', '--', '-nano')).toBe(1);

    const sessions = ['vercel', 'ai-gateway', 'sessions'];
    expect(stderrJson()).toEqual({
      status: 'error',
      reason: 'not_found',
      message:
        "Couldn't find session -nano in acme. It has no requests in this time range.",
      next: [
        {
          command: 'vercel ai-gateway sessions inspect --scope acme -- -nano',
          argv: [...sessions, 'inspect', ...scope, '--', '-nano'],
          when: 'Look at the last 7 days',
        },
        {
          command: 'vercel ai-gateway sessions list --scope acme',
          argv: [...sessions, 'list', ...scope],
          when: 'Or list recent sessions',
        },
      ],
      data: {
        recovery:
          'A session can be inspected for 7 days after its last request.',
      },
    });
  });

  it('leaves the default start to the API, even with --until', async () => {
    notFound();

    expect(await run('ses_a', '--until', '1h')).toBe(1);

    const [{ until, ...query }] = queries;
    expect(Date.now() - Date.parse(until)).toBeGreaterThanOrEqual(3_600_000);
    expect(query).toEqual({ clientSessionId: 'ses_a', teamId: 'team_acme' });
    expect(stderr()).toContain('It has no requests in this time range.');
  });

  it.each([
    [[], 'missing_arguments', 'takes one session ID.', 'sessions list'],
    [['a', 'b'], 'invalid_arguments', 'takes one session ID.', 'sessions list'],
    [
      ['a', '-s', 'x'],
      'invalid_arguments',
      "Can't inspect session a. The --since option is invalid.",
      'sessions inspect --help',
    ],
    [
      ['a', '-s', '1h', '-u', '2h'],
      'invalid_arguments',
      "Can't inspect session a. The --since option is invalid.",
      'sessions inspect --help',
    ],
    [
      ['a', '-u', '8d'],
      'invalid_arguments',
      "Can't inspect session a. The --until option is invalid.",
      'sessions inspect --help',
    ],
    [
      ['a', '-s', '8d'],
      'invalid_arguments',
      "Can't inspect session a. The --since option is invalid.",
      'sessions inspect --help',
    ],
  ])('rejects %j as %s before any request', async (args, reason, message, next) => {
    useSession();

    expect(await run(...args, '--json')).toBe(2);

    const document = stderrJson();
    expect(document).toMatchObject({ reason });
    expect(document.message).toContain(message);
    expect(document.next[0].command).toBe(`vercel ai-gateway ${next}`);
    expect(queries).toEqual([]);
  });

  it('reports a missing session ID together with the option issues', async () => {
    expect(await run('-s', 'x', '-u', 'y', '--json')).toBe(2);

    expect(stderrJson()).toMatchObject({
      reason: 'missing_arguments',
      message: 'vercel ai-gateway sessions inspect takes one session ID.',
      data: { issues: [{ field: 'since' }, { field: 'until' }] },
    });
  });

  it.each([
    [400, 'invalid_time_range', 'invalid_arguments', "Can't inspect session"],
    [
      400,
      'bad_request',
      'invalid_arguments',
      "Can't inspect session ses_a. The Vercel API rejected a value.",
    ],
    [403, 'forbidden', 'permission_denied', "acme can't read AI Gateway"],
    [503, 'logs_unavailable', 'api_error', 'Failed to inspect session ses_a.'],
  ])('reports a %i %s as %s', async (status, code, reason, message) => {
    useSession({ error: { code, message: 'Remote message' } }, status);

    expect(await run('ses_a', '--json')).toBe(status === 400 ? 2 : 1);

    expect(client.stdout.getFullOutput()).toBe('');
    expect(stderrJson()).toMatchObject({ status: 'error', reason });
    expect(stderrJson().message).toContain(message);
  });

  it('asks once when logs are unavailable, with the real retries', async () => {
    const fetch = vi.spyOn(client, 'fetch');
    fetch.mockImplementation((url: string, opts?: FetchOptions) =>
      Client.prototype.fetch.call(client, url, opts)
    );
    client.scenario.get('/ai-gateway/sessions/get', (req, res) => {
      queries.push(req.query as Record<string, string>);
      res.set('Retry-After', '30');
      res.status(503).json({ error: { code: 'logs_unavailable' } });
    });

    expect(await run('ses_a', '--json')).toBe(1);

    expect(queries).toHaveLength(1);
    const recovery = 'Use a shorter time range, or try again in 30 seconds.';
    expect(stderrJson()).toMatchObject({
      reason: 'api_error',
      retryAfter: 30,
      data: { recovery },
    });
    fetch.mockRestore();
  });

  it('documents the default time range and the totals in help', () => {
    const path = ['sessions', 'inspect', '--help'];
    expect(printCommandHelp(client, 'ai-gateway', path)).toBe(0);
    const help = stripAnsi(client.stdout.getFullOutput()).replace(/\s+/g, ' ');
    expect(help).toContain('sessions inspect <session> [options]');
    expect(help).toContain('(default: 7d ago, the maximum)');
    expect(help).not.toContain('30d');
    expect(help).toContain('--since and --until pick whole UTC days');
    expect(help).toContain('Totals and the last request cover those days');
    expect(help).toContain('inspected for 7 days after its last request');
  });
});
