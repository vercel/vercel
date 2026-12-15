import { beforeEach, describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import aiGateway from '../../../../src/commands/ai-gateway';
import chars from '../../../../src/util/output/chars';
import {
  decodeLogsContinuation,
  encodeLogsContinuation,
  type LogsContinuation,
} from '../../../../src/util/ai-gateway/logs-continuation';
import {
  printCommandHelp,
  printGroupHelp,
} from '../../../../src/commands/print-command-help';

const session = (clientSessionId: string, overrides = {}) => ({
  clientSessionId,
  requests: 1200,
  failedRequests: 3,
  lastTimestamp: '2026-11-15T18:58:00.000Z',
  inputTokens: 12340,
  outputTokens: 2345,
  billedCost: 0.42,
  last: { codingAgent: 'Claude Code', aiModel: 'anthropic/claude-opus-4.8' },
  ...overrides,
});
const HEADER =
  'Session ID\tLast Request\tRequests\tFailed\tInput Tokens\tOutput Tokens\tCost\tAgent\tLast Model\tAuth Method\tSpend Attribution\n';
const CLAMPED = '--limit 5000 is above the maximum of 1000. Using 1000.';
const UNAVAILABLE = `${chars.fatal} Failed to list sessions. AI Gateway logs are temporarily unavailable.\n`;
const LIST = 'vercel ai-gateway sessions list';
const TEAM = '  Team            acme\n\n';

const token = (
  cursor: string,
  query: LogsContinuation['query'] = {},
  { list = 'sessions' as LogsContinuation['list'], teamId = 'team_acme' } = {}
) => encodeLogsContinuation({ list, teamId, query, cursor });

let queries: Array<Record<string, string>>;
let projects: string[];

function useSessions(...pages: Array<[sessions: unknown[], next?: string]>) {
  client.scenario.get('/ai-gateway/sessions/list', (req, res) => {
    const [sessions, nextCursor = null] = pages[queries.length] ?? [[]];
    queries.push(req.query as Record<string, string>);
    res.json({ sessions, nextCursor });
  });
  client.scenario.get('/v9/projects/:project', (req, res) => {
    projects.push(req.params.project);
    if (['acme-web', 'prj_1'].includes(req.params.project)) {
      return res.json({ id: 'prj_1', name: 'acme-web' });
    }
    const status = req.params.project === 'bad' ? 400 : 404;
    res.status(status).json({ error: { code: 'not_found' } });
  });
}

function useMembers() {
  const lookups: unknown[] = [];
  client.scenario.get('/v2/teams/team_acme/members', (req, res) => {
    lookups.push(req.query);
    const search = String(req.query.search).toLowerCase();
    const members = [
      { uid: 'usr_alice', email: 'alice@example.com' },
      { uid: 'usr_bob', username: 'bob' },
    ].filter(member => [member.email, member.username].includes(search));
    res.json({ members });
  });
  return lookups;
}

const ATTRIBUTED: [string, string | undefined, string, string][] = [
  ['api_key', 'user', 'usr_jane', 'user (jane-doe)'],
  ['app_token', 'user', 'usr_sam', 'user (sam-lee)'],
  ['api_key', 'user', 'usr_gone', 'user (usr_gone)'],
  ['api_key', 'user', '', 'user'],
  ['api_key', 'team', '', 'team'],
  ['oidc', '', '', '-'],
  ['api_key', undefined, 'usr_jane', 'user (jane-doe)'],
];
const TOKENS: [string, string, string][] = [
  ['oidc', 'prj_1', 'project (acme-web)'],
  ['oidc', 'prj_gone', 'project (prj_gone)'],
  ['oidc', 'bad', 'project (bad)'],
  ['oidc', 'prj_1', 'project (acme-web)'],
  ['oidc', '', '-'],
  ['api_key', 'prj_1', '-'],
];

function useOwners(status = 200) {
  const lookups: unknown[] = [];
  const path = '/ai-gateway/directory/identities/resolve';
  client.scenario.post(path, (req, res) => {
    lookups.push(req.body);
    const users = [{ uid: 'usr_jane', username: 'jane-doe' }];
    res.status(status).json({ data: { users } });
  });
  client.scenario.get('/v2/teams/team_acme/members', (req, res) => {
    lookups.push(req.query.filterByUserIds);
    const members = [{ uid: 'usr_sam', username: 'sam-lee' }];
    res.status(status).json({ members });
  });
  return lookups;
}

function run(...args: string[]) {
  client.setArgv('ai-gateway', 'sessions', ...args);
  return aiGateway(client);
}

const stderr = () => stripAnsi(client.stderr.getFullOutput());
const stdoutJson = () => JSON.parse(client.stdout.getFullOutput());
const stderrJson = () => JSON.parse(stderr().trim().split('\n').pop()!);

describe('ai-gateway sessions list', () => {
  beforeEach(() => {
    useUser({ id: 'usr_me' });
    const team = useTeam('team_acme');
    team.slug = 'acme';
    client.config.currentTeam = team.id;
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-15T19:00:00Z'));
    queries = [];
    projects = [];
  });

  it('shows the last 24 hours in a table, with the next page', async () => {
    const lastTimestamp = new Date(Date.now() - 120_000).toISOString();
    useSessions([[session('ses_a', { lastTimestamp })], 'c1']);

    expect(await run('list', '--limit', '1')).toBe(0);

    const stdout = client.stdout.getFullOutput();
    expect(stdout).toMatch(/Session ID\s+Last Request\s+Requests\s+Failed/);
    expect(stdout).toMatch(
      /ses_a\s+2m\s+1,200\s+3\s+12,340\s+2,345\s+\$0\.4200\s+Claude Code\s+anthropic\/claude-opus-4\.8\s+-\s+-\n/
    );
    expect(stderr()).toBe(
      `Fetching sessions…\n${TEAM}\n  Next page:\n    ${LIST} --next ${token('c1')} --limit 1\n`
    );
    const [{ since, until, ...query }] = queries;
    expect(Date.parse(until) - Date.parse(since)).toBe(24 * 60 * 60 * 1000);
    expect(since).toMatch(/\.\d{3}Z$/);
    expect(query).toEqual({ limit: '1', teamId: 'team_acme' });
  });

  it('writes tab-separated rows off a terminal, after the clamp warning', async () => {
    const last = { codingAgent: '', aiModel: 'openai/gpt-5.1' };
    useSessions([[session('ses_a', { last, billedCost: 0.00001 })]]);
    client.stdout.isTTY = false;

    expect(await run('ls', '--limit', '5000')).toBe(0);

    expect(client.stdout.getFullOutput()).toBe(
      `${HEADER}ses_a\t2026-11-15T18:58:00.000Z\t1,200\t3\t12,340\t2,345\t<$0.0001\t-\topenai/gpt-5.1\t-\t-\n`
    );
    expect(stderr()).toBe(`Fetching sessions…\n! ${CLAMPED}\n`);
    expect(queries[0].limit).toBe('100');
  });

  it('maps every option to the API query and resolves the project', async () => {
    useSessions([[session('ses_a')]]);
    const options = {
      since: '2026-11-10T00:00:00Z',
      until: '2026-11-12T00:00:00+00:00',
      project: 'acme-web',
      key: 'key_1,key_2',
      agent: 'Claude Code',
      'auth-method': 'oidc',
      limit: '5',
    };
    const argv = Object.entries(options).flatMap(([k, v]) => [`--${k}`, v]);

    expect(await run('list', ...argv, '--key', 'key_3', '--json')).toBe(0);

    expect(queries).toEqual([
      {
        since: '2026-11-10T00:00:00.000Z',
        until: '2026-11-12T00:00:00.000Z',
        projectId: 'prj_1',
        keyId: 'key_1,key_2,key_3',
        codingAgent: 'Claude Code',
        authMethod: 'oidc',
        limit: '5',
        teamId: 'team_acme',
      },
    ]);
    expect(stdoutJson()).toEqual({
      sessions: [session('ses_a')],
      pagination: { next: null },
    });
    expect(client.stderr.getFullOutput()).toBe('');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:sessions', value: 'sessions' },
      { key: 'subcommand:list', value: 'list' },
      ...Object.keys(options).map(name => ({
        key: `option:${name}`,
        value: '[REDACTED]',
      })),
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  it('fails before listing when the project is not in the team', async () => {
    useSessions();

    expect(await run('list', '-p', 'acme-wbe', '--json')).toBe(1);

    expect(stderrJson()).toMatchObject({
      reason: 'project_not_found',
      message: "Couldn't find project acme-wbe in acme.",
    });
    expect(await run('list', '-p', 'bad', '--json')).toBe(1);
    expect(stderrJson().message).toBe('Failed to find project bad.');
    expect(queries).toEqual([]);
  });

  it('pages from --next until it reaches --limit', async () => {
    const page = (count: number) =>
      Array.from({ length: count }, (_, i) => session(`ses_${count}_${i}`));
    useSessions([page(100), 'c1'], [page(50), 'c2']);
    const query = { projectId: ['prj_1'], keyId: ['key_1', 'key_2'] };
    const start = token('c0', query);

    expect(await run('list', '-n', '150', '--next', start, '--json')).toBe(0);

    expect(queries.map(({ limit, cursor }) => [limit, cursor])).toEqual([
      ['100', 'c0'],
      ['50', 'c1'],
    ]);
    expect(queries[0]).not.toHaveProperty('since');
    expect(queries[0]).toMatchObject({
      projectId: 'prj_1',
      keyId: 'key_1,key_2',
    });
    const { sessions, pagination, next, warnings } = stdoutJson();
    expect(sessions).toHaveLength(150);
    expect(decodeLogsContinuation(pagination.next, 'sessions')).toEqual({
      list: 'sessions',
      teamId: 'team_acme',
      query,
      cursor: 'c2',
    });
    const command = `${LIST} --next ${pagination.next} --limit 150 --json`;
    expect(next).toEqual([
      { command, argv: command.split(' '), when: 'Next page' },
    ]);
    expect(warnings).toBeUndefined();
  });

  it('sends the users of --user as IDs and keeps them in the cursor', async () => {
    const lookups = useMembers();
    useSessions([[session('ses_a')], 'c1']);
    const users = 'usr_me,usr_alice,usr_bob,usr_gone';
    const args = '--user me,Alice@example.com --user bob --user usr_gone -n 1';

    expect(await run('list', ...args.split(' '), '--json')).toBe(0);

    expect(queries[0].credentialOwnerId).toBe(users);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:sessions', value: 'sessions' },
      { key: 'subcommand:list', value: 'list' },
      { key: 'option:user', value: '[REDACTED]' },
      { key: 'option:limit', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
    const { next } = stdoutJson().pagination;
    expect(decodeLogsContinuation(next, 'sessions')?.query).toEqual({
      credentialOwnerId: users.split(','),
    });

    const looked = lookups.length;
    expect(await run('list', '--next', next, '--json')).toBe(0);
    expect(queries[1]).toMatchObject({
      credentialOwnerId: users,
      cursor: 'c1',
    });
    expect(lookups).toHaveLength(looked);
  });

  it('fails before listing when an email of --user matches no member', async () => {
    useMembers();
    useSessions();

    expect(await run('list', '--user', 'nobody@example.com')).toBe(1);
    expect(stderr()).toContain(
      `${chars.fatal} Couldn't find member nobody@example.com in acme.\n\n  Use the email or username of a team member, or a user ID.\n`
    );

    expect(await run('list', '--user', 'nobody@example.com', '--json')).toBe(1);
    expect(stderrJson()).toMatchObject({
      reason: 'not_found',
      message: "Couldn't find member nobody@example.com in acme.",
    });
    expect(queries).toEqual([]);
  });

  it.each([
    [true],
    [false],
  ])('shows the auth method and whose spend each last request is, on a terminal: %s', async tty => {
    const lookups = useOwners();
    const sessions = ATTRIBUTED.map(
      ([authMethod, spendAttribution, credentialOwnerId], i) => {
        const last = { authMethod, spendAttribution, credentialOwnerId };
        return session(`ses_${i}`, { last: { ...session('').last, ...last } });
      }
    );
    useSessions([sessions]);
    client.stdout.isTTY = tty;

    expect(await run('list')).toBe(0);

    const lines = client.stdout.getFullOutput().trimEnd().split('\n');
    const cells = lines.map(line => line.split(tty ? / {2,}/ : '\t').slice(-2));
    expect(cells).toEqual([
      ['Auth Method', 'Spend Attribution'],
      ...ATTRIBUTED.map(([authMethod, , , cell]) => [authMethod, cell]),
    ]);
    expect(lookups).toEqual([
      { userIds: ['usr_jane', 'usr_sam', 'usr_gone'] },
      ['usr_sam', 'usr_gone'],
    ]);
  });

  it.each([
    [true],
    [false],
  ])('names the project of a project token, or its ID, on a terminal: %s', async tty => {
    const sessions = TOKENS.map(([authMethod, projectId], i) => {
      const last = { ...session('').last, authMethod, projectId };
      return session(`ses_${i}`, { last });
    });
    useSessions([sessions]);
    client.stdout.isTTY = tty;

    expect(await run('list')).toBe(0);

    const lines = client.stdout.getFullOutput().trimEnd().split('\n');
    const cells = lines.map(line => line.split(tty ? / {2,}/ : '\t').slice(-2));
    expect(cells.slice(1)).toEqual(
      TOKENS.map(([authMethod, , cell]) => [authMethod, cell])
    );
    expect(projects.sort()).toEqual(['bad', 'prj_1', 'prj_gone']);
    expect(stderr()).not.toContain('bad');
  });

  it('looks up no user or project when no row needs it, for an empty list, or with --json', async () => {
    const lookups = useOwners();
    const keyed = {
      ...session('').last,
      authMethod: 'api_key',
      projectId: 'p',
    };
    const last = { credentialOwnerId: 'usr_jane' };
    const token = { authMethod: 'oidc', projectId: 'p' };
    useSessions(
      [[session('ses_a', { last: keyed })]],
      [[]],
      [[session('ses_b', { last }), session('ses_c', { last: token })]]
    );

    expect(await run('list')).toBe(0);
    expect(await run('list')).toBe(0);
    expect(await run('list', '--json')).toBe(0);

    expect(queries).toHaveLength(3);
    expect(lookups).toEqual([]);
    expect(projects).toEqual([]);
  });

  it('names the team, not a count, and pages on without the time range', async () => {
    const page = Array.from({ length: 100 }, (_, i) => session(`ses_${i}`));
    const pages = [...'0123456789'].map((c): [unknown[], string] => [page, c]);
    useSessions(...pages);

    expect(await run('list', '-s', '2d', '-n', '1000')).toBe(0);

    expect(stderr()).toContain(
      `${TEAM}\n  Next page:\n    ${LIST} --next ${token('9')} --limit 1000\n`
    );
  });

  it.each([
    [[], 'No sessions in acme in the last 24 hours.'],
    [['--since', '7d'], 'No sessions in acme in this time range.'],
    [['--key', 'k'], 'Remove --key to see all sessions.'],
    [['--key', 'k', '--agent', 'Codex'], 'No sessions match these filters.'],
    [['--next', token('c9')], 'No more sessions.'],
  ])('says why %j found nothing', async (args, copy) => {
    useSessions();
    client.stdout.isTTY = false;

    expect(await run('list', ...args)).toBe(0);

    expect(stderr()).toContain(copy);
    expect(client.stdout.getFullOutput()).toBe(HEADER);
    const widen =
      '\n  Look further back:\n    vercel ai-gateway sessions list --since 7d\n';
    expect(stderr().includes(widen)).toBe(args.length === 0);
  });

  it('starts a defaulted window no earlier than the 7-day lookback', async () => {
    useSessions();

    expect(await run('list', '--until', '156h', '--json')).toBe(0);

    const [{ since, until, limit }] = queries;
    const hours = (Date.parse(until) - Date.parse(since)) / 3_600_000;
    expect(Math.round(hours)).toBe(12);
    expect(limit).toBe('100');
  });

  it.each([
    [['extra'], 'vercel ai-gateway sessions list takes no arguments.', []],
    [
      ['extra', '-s', 'x'],
      'vercel ai-gateway sessions list takes no arguments.',
      ['since'],
    ],
    [
      ['-s', 'x'],
      "Can't list sessions. The --since option is invalid.",
      ['since'],
    ],
    [
      ['-u', '8d'],
      "Can't list sessions. The --until option is invalid.",
      ['until'],
    ],
    [
      ['-s', '8d'],
      "Can't list sessions. The --since option is invalid.",
      ['since'],
    ],
    [
      ['-u', 'x', '-p', '', '-n', '0'],
      "Can't list sessions. 3 options are invalid.",
      ['until', 'limit', 'project'],
    ],
  ])('rejects %j before any request', async (args, message, fields) => {
    useSessions();

    expect(await run('list', ...args, '--json')).toBe(2);

    const { data, ...document } = stderrJson();
    expect(document).toMatchObject({
      reason: 'invalid_arguments',
      message,
      next: [{ command: 'vercel ai-gateway sessions list --help' }],
    });
    const issues: Array<{ field: string }> = data?.issues ?? [];
    expect(issues.map(issue => issue.field)).toEqual(fields);
    expect(queries).toEqual([]);
  });

  it.each([
    [
      `--since 2h --next ${token('c1')}`,
      "The --since option is invalid.\n  --since         Can't be combined with --next. The cursor keeps the time range of its page.\n",
    ],
    [
      `--until 1h -p acme-web --key , --next ${token('c1')}`,
      "3 options are invalid.\n  --until         Can't be combined with --next. The cursor keeps the time range of its page.\n  --project       Can't be combined with --next. The cursor keeps the filters of its page.\n  --key           Can't be combined with --next. The cursor keeps the filters of its page.\n\n",
    ],
    [
      '--next c1',
      'The --next option is invalid.\n  --next          Use the cursor from the previous page, or leave out --next to start over.\n',
    ],
    [
      `--next ${token('c1', { order: 'desc' }, { list: 'requests' })}`,
      'The --next option is invalid.\n  --next          Use the cursor from the previous page',
    ],
    [
      `--next ${token('c1', {}, { teamId: 'team_other' })}`,
      `${chars.fatal} Can't list sessions. The --next cursor belongs to another team.\n\n  Pass --scope team_other to continue in that team, or leave out --next to start over.\n`,
    ],
    [
      `--user me --next ${token('c1')}`,
      "The --user option is invalid.\n  --user          Can't be combined with --next. The cursor keeps the filters of its page.\n",
    ],
    ['--next ', 'Use the cursor from the previous page, or leave out --next'],
    ['--key ,', 'Use a value, or leave out --key.'],
    ['--user ,', 'Use a value, or leave out --user.'],
    ['--agent ', 'Use a value, or leave out --agent.'],
    ['--auth-method ', 'Use a value, or leave out --auth-method.'],
    ['--project ', 'Use a value, or leave out --project.'],
  ])('rejects "%s" as a usage error', async (args, expected) => {
    useSessions();

    expect(await run('list', ...args.split(' '))).toBe(2);

    expect(stderr()).toContain(expected);
    expect(queries).toEqual([]);
  });

  it('prints each usage issue with the help command', async () => {
    expect(await run('list', '--limit', '0')).toBe(2);

    expect(stderr()).toContain(
      "Can't list sessions. The --limit option is invalid.\n" +
        '  --limit         Use a whole number of at least 1.\n\n' +
        '  See all options:\n    vercel ai-gateway sessions list --help\n'
    );
  });

  it.each([
    [['list', '--order', 'asc', '--json']],
    [['list', '--model', 'openai/gpt-5']],
    [['list', '--provider', 'openai']],
    [['list', '--min-requests', '2']],
    [['remove']],
  ])('rejects the unknown option or command in %j', async args => {
    expect(await run(...args)).toBe(2);
  });

  it.each([
    [400, 'invalid_time_range', 'invalid_arguments', 'time range is invalid'],
    [400, 'invalid_cursor', 'invalid_arguments', '--next cursor is invalid'],
    [403, 'forbidden', 'permission_denied', "acme can't read AI Gateway"],
    [503, 'logs_unavailable', 'api_error', 'Failed to list sessions.'],
  ])('reports a %i %s as %s', async (status, code, reason, message) => {
    client.scenario.get('/ai-gateway/sessions/list', (_req, res) => {
      res.status(status).json({ error: { code, message: 'Remote message' } });
    });

    expect(await run('list', '--json')).toBe(status === 400 ? 2 : 1);

    expect(client.stdout.getFullOutput()).toBe('');
    expect(stderrJson()).toMatchObject({ status: 'error', reason });
    expect(stderrJson().message).toContain(message);
  });

  it.each([
    [['--json']],
    [['--since', '2d', '--until', '1h']],
  ])('reports the rows fetched before a later page that fails, with %j', async flags => {
    client.scenario.get('/ai-gateway/sessions/list', (req, res) => {
      if (queries.push(req.query as Record<string, string>) === 1) {
        return res.json({ sessions: [session('ses_a')], nextCursor: 'c1' });
      }
      res.set('Retry-After', '30');
      res.status(503).json({ error: { code: 'logs_unavailable' } });
    });

    expect(await run('list', '-n', '2', ...flags)).toBe(1);

    const recovery = 'Use a shorter time range, or try again in 30 seconds.';
    if (flags[0] === '--json') {
      expect(client.stdout.getFullOutput()).toBe('');
      expect(stderr()).not.toMatch(/c1|ses_a/);
      expect(stderrJson()).toMatchObject({
        retryAfter: 30,
        data: { rowsFetched: 1, pagination: { next: null }, recovery },
      });
    } else {
      expect(client.stdout.getFullOutput()).toMatch(
        /Attribution\n +ses_a +2m +1,200 +3 +12,340 +2,345 +\$0\.4200 +Claude Code +anthropic\/claude-opus-4\.8 +- +-\n$/
      );
      expect(stderr()).toBe(
        `Fetching sessions…\n${TEAM}\n${UNAVAILABLE}  Output          Incomplete: 1 session was printed before the failure.\n\n  ${recovery}\n\n  Retry the failed page:\n    ${LIST} --next ${token('c1')} --limit 2\n`
      );
    }
  });

  it('prints only the error when the first page fails', async () => {
    client.scenario.get('/ai-gateway/sessions/list', (_req, res) => {
      res.status(503).json({ error: { code: 'logs_unavailable' } });
    });

    expect(await run('list', '-n', '2')).toBe(1);

    expect(client.stdout.getFullOutput()).toBe('');
    expect(stderr()).toBe(
      `Fetching sessions…\n${UNAVAILABLE}\n  Use a shorter time range.\n`
    );
  });

  it('runs list for the bare group, with the clamp warning in JSON', async () => {
    useSessions();

    expect(await run('--limit', '5000', '--json')).toBe(0);

    expect(stdoutJson()).toEqual({
      sessions: [],
      pagination: { next: null },
      warnings: [{ reason: 'limit_clamped', message: CLAMPED }],
    });
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:sessions', value: 'sessions' },
      { key: 'subcommand:list', value: 'default' },
      { key: 'option:limit', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  it('runs the bare group and documents the filter and total semantics', () => {
    const path = ['sessions', 'list', '--help'];
    expect(printGroupHelp(client, 'ai-gateway', ['sessions'])).toBe(undefined);
    expect(printCommandHelp(client, 'ai-gateway', path)).toBe(0);
    const help = stripAnsi(client.stdout.getFullOutput()).replace(/\s+/g, ' ');
    expect(help).toContain('(default: 24h before --until, at most 7d ago)');
    expect(help).toContain("Every filter matches only the session's last");
    expect(help).toContain('--since and --until pick whole UTC days');
    expect(help).toContain('so only --limit and --json can be passed with');
    expect(help).toContain('last request belongs to this user: me, a team');
    expect(help).toContain('--user matches the user of a request: the owner');
    expect(help).not.toMatch(/--model|--provider|--min-requests/);
  });
});
