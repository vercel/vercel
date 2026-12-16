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
import { printCommandHelp } from '../../../../src/commands/print-command-help';

const HEADER =
  'Time\tGeneration ID\tModel\tProvider\tStatus\tInput Tokens\tOutput Tokens\tCost\tDuration\tAuth Method\tSpend Attribution\n';
const CLAMPED = '--limit 5000 is above the maximum of 1000. Using 1000.';
const LIST = 'vercel ai-gateway requests list';
const TEAM = '  Team            acme\n\n';

const token = (
  cursor: string,
  query: LogsContinuation['query'] = { order: 'desc' },
  { list = 'requests' as LogsContinuation['list'], teamId = 'team_acme' } = {}
) => encodeLogsContinuation({ list, teamId, query, cursor });

const request = (generationId: string, overrides = {}) => ({
  generationId,
  timestamp: '2026-11-15T18:58:00.000Z',
  aiModel: 'openai/gpt-5',
  aiProvider: 'openai',
  httpStatus: 200,
  inputTokens: 12034,
  outputTokens: 1201,
  cost: 0.25,
  billedCost: 0.2706,
  requestDurationMs: 8200,
  ...overrides,
});

let queries: Record<string, string>[];
let projects: string[];

function useRequests(...pages: { requests: unknown[]; nextCursor?: string }[]) {
  client.scenario.get('/ai-gateway/requests/list', (req, res) => {
    queries.push(req.query as Record<string, string>);
    const { requests = [], nextCursor = null } =
      pages[queries.length - 1] ?? {};
    res.json({ requests, nextCursor });
  });
}

const UNAVAILABLE = `${chars.fatal} Failed to list requests. AI Gateway logs are temporarily unavailable.\n`;
const RECOVERY = '\n  Use a shorter time range, or try again in 5 seconds.\n';

function failPage(failing: number) {
  client.scenario.get('/ai-gateway/requests/list', (req, res) => {
    if (queries.push(req.query as Record<string, string>) < failing) {
      return res.json({ requests: [request('gen_1')], nextCursor: 'c1' });
    }
    res.set('Retry-After', '5');
    res.status(503).json({ error: { code: 'logs_unavailable' } });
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
  ['oidc', 'prj_web', 'project (acme-web)'],
  ['oidc', 'prj_gone', 'project (prj_gone)'],
  ['oidc', 'private', 'project (private)'],
  ['oidc', 'prj_web', 'project (acme-web)'],
  ['oidc', '', '-'],
  ['api_key', 'prj_web', '-'],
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
  client.setArgv('ai-gateway', 'requests', 'list', ...args);
  return aiGateway(client);
}

const stdoutJson = () => JSON.parse(client.stdout.getFullOutput());
const stderrText = () => stripAnsi(client.stderr.getFullOutput());
const stderrJson = () => JSON.parse(stderrText().trim().split('\n').pop()!);

describe('ai-gateway requests list', () => {
  beforeEach(() => {
    useUser({ id: 'usr_me' });
    const team = useTeam('team_acme');
    team.slug = 'acme';
    client.config.currentTeam = team.id;
    client.scenario.get('/v9/projects/:project', (req, res) => {
      projects.push(req.params.project);
      const statuses: Record<string, number> = {
        'acme-web': 200,
        prj_web: 200,
        private: 403,
        bad: 400,
      };
      const status = statuses[req.params.project];
      status === 200
        ? res.json({ id: 'prj_web', name: 'acme-web' })
        : res
            .status(status ?? 404)
            .json({ error: { code: 'x', message: 'Remote message' } });
    });
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-15T19:00:00Z'));
    queries = [];
    projects = [];
  });

  it('shows each request with its Generation ID and the next page', async () => {
    const failed = request('gen_01KA1', {
      timestamp: '2026-11-15T18:10:00.000Z',
      aiProvider: 'azure',
      httpStatus: 429,
      outputTokens: 0,
      billedCost: 0,
      requestDurationMs: 412,
    });
    useRequests({ requests: [request('gen_01KA2'), failed], nextCursor: 'c1' });

    expect(
      await run('-s', '2h', '--until', '2026-11-15T19:00:00Z', '--limit', '2')
    ).toBe(0);

    expect(client.stdout.getFullOutput()).toMatch(
      /Time +Generation ID +Model +Provider +Status +Input Tokens +Output Tokens +Cost +Duration +Auth Method +Spend Attribution\n +2026-11-15T18:58:00\.000Z +gen_01KA2 +openai\/gpt-5 +openai +200 +12,034 +1,201 +\$0\.2706 +8\.2s +- +-\n +2026-11-15T18:10:00\.000Z +gen_01KA1 +openai\/gpt-5 +azure +429 +12,034 +0 +\$0\.0000 +412ms +- +-\n$/
    );
    expect(stderrText()).toBe(
      `Fetching requests…\n${TEAM}\n  Next page:\n    ${LIST} --next ${token('c1')} --limit 2\n`
    );
  });

  it('lists the last hour, newest first, as tab-separated rows off a terminal', async () => {
    useRequests({ requests: [request('gen_01KA2')] });
    client.stdout.isTTY = false;

    expect(await run()).toBe(0);

    expect(client.stdout.getFullOutput()).toBe(
      `${HEADER}2026-11-15T18:58:00.000Z\tgen_01KA2\topenai/gpt-5\topenai\t200\t12,034\t1,201\t$0.2706\t8.2s\t-\t-\n`
    );
    expect(queries).toEqual([
      {
        teamId: 'team_acme',
        since: '2026-11-15T18:00:00.000Z',
        until: '2026-11-15T19:00:00.000Z',
        order: 'desc',
        limit: '100',
      },
    ]);
  });

  it('starts a defaulted window no earlier than the 32-day lookback', async () => {
    useRequests();

    expect(await run('--until', '2026-10-14T19:30:00Z', '--json')).toBe(0);

    expect(queries).toEqual([
      expect.objectContaining({
        since: '2026-10-14T19:00:00.000Z',
        until: '2026-10-14T19:30:00.000Z',
      }),
    ]);
  });

  it('maps every option to its API parameter', async () => {
    useRequests();
    const argv =
      '-s 2026-11-15T10:00:00Z -u 2026-11-15T12:00:00Z -p acme-web -e production -e preview --model openai/gpt-5,private/llama --model openai/gpt-5 --provider vertex --key key_1 --key key_2 --status 429,5xx --session a,b --agent Codex --auth-method oidc --order asc -n 5000 --json';

    expect(await run(...argv.split(' '))).toBe(0);

    expect(queries).toEqual([
      {
        teamId: 'team_acme',
        since: '2026-11-15T10:00:00.000Z',
        until: '2026-11-15T12:00:00.000Z',
        projectId: 'prj_web',
        environment: 'production,preview',
        aiModel: 'openai/gpt-5,private/llama',
        aiProvider: 'vertex',
        keyId: 'key_1,key_2',
        httpStatus: '429,5xx',
        clientSessionId: 'a,b',
        codingAgent: 'Codex',
        authMethod: 'oidc',
        order: 'asc',
        limit: '100',
      },
    ]);
    expect(stdoutJson()).toEqual({
      requests: [],
      pagination: { next: null },
      warnings: [{ reason: 'limit_clamped', message: CLAMPED }],
    });
    const redacted =
      'since until project environment model provider key status session agent auth-method order limit';
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:requests', value: 'requests' },
      { key: 'subcommand:list', value: 'list' },
      ...redacted.split(' ').map(option => ({
        key: `option:${option}`,
        value: '[REDACTED]',
      })),
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  it('continues from --next alone, with the query of its cursor', async () => {
    useRequests();
    const filters = { projectId: ['prj_web'], aiModel: ['a', 'b'] };
    const start = token('c1', { order: 'asc', ...filters });

    expect(await run('--next', start, '--json')).toBe(0);

    expect(queries).toEqual([
      {
        teamId: 'team_acme',
        order: 'asc',
        projectId: 'prj_web',
        aiModel: 'a,b',
        limit: '100',
        cursor: 'c1',
      },
    ]);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:requests', value: 'requests' },
      { key: 'subcommand:list', value: 'list' },
      { key: 'option:next', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  it('pages up to --limit and returns the cursor after the last row', async () => {
    const page = (from: number, size: number) =>
      Array.from({ length: size }, (_, i) => request(`gen_${from + i}`));
    useRequests(
      { requests: page(0, 100), nextCursor: 'c1' },
      { requests: page(100, 50), nextCursor: 'c2' }
    );

    expect(await run('--limit', '150', '--key', 'key_1', '--json')).toBe(0);

    expect(queries[1]).toEqual({ ...queries[0], limit: '50', cursor: 'c1' });
    expect(queries[0]).toMatchObject({ limit: '100', keyId: 'key_1' });
    const { requests, pagination } = stdoutJson();
    expect(requests).toHaveLength(150);
    expect(requests[149]).toEqual(request('gen_149'));
    expect(decodeLogsContinuation(pagination.next, 'requests')).toMatchObject({
      query: { order: 'desc', keyId: ['key_1'] },
      cursor: 'c2',
    });
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it.each([
    [[], ''],
    [['--json'], ' --json'],
  ])('gives the command that continues the query, with %j', async (flags, format) => {
    useRequests({ requests: [request('gen_1')], nextCursor: 'c1' });
    const args = '-p acme-web --status 429,5xx --order asc -n 1 --scope acme';

    expect(await run(...args.split(' '), ...flags)).toBe(0);

    const output = format ? stdoutJson().next[0].command : stderrText();
    const [, next] = output.match(/ --next (\S+)/) ?? [];
    expect(decodeLogsContinuation(next, 'requests')).toEqual({
      list: 'requests',
      teamId: 'team_acme',
      query: {
        order: 'asc',
        projectId: ['prj_web'],
        httpStatus: ['429', '5xx'],
      },
      cursor: 'c1',
    });
    const command = `${LIST} --next ${next} --limit 1${format} --scope acme`;
    if (format) {
      expect(stdoutJson()).toMatchObject({
        pagination: { next },
        next: [{ command, argv: command.split(' '), when: 'Next page' }],
      });
    } else {
      expect(stderrText()).toContain(`\n  Next page:\n    ${command}\n`);
    }
  });

  it('sends the users of --user as IDs and keeps them in the cursor', async () => {
    const lookups = useMembers();
    useRequests({ requests: [request('gen_1')], nextCursor: 'c1' });
    const users = 'usr_me,usr_alice,usr_bob,usr_gone';
    const args = '--user me,Alice@example.com --user bob --user usr_gone -n 1';

    expect(await run(...args.split(' '), '--json')).toBe(0);

    expect(queries[0].credentialOwnerId).toBe(users);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:requests', value: 'requests' },
      { key: 'subcommand:list', value: 'list' },
      { key: 'option:user', value: '[REDACTED]' },
      { key: 'option:limit', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
    const { next } = stdoutJson().pagination;
    expect(decodeLogsContinuation(next, 'requests')?.query).toEqual({
      order: 'desc',
      credentialOwnerId: users.split(','),
    });

    const looked = lookups.length;
    expect(await run('--next', next, '--json')).toBe(0);
    expect(queries[1]).toMatchObject({
      credentialOwnerId: users,
      cursor: 'c1',
    });
    expect(lookups).toHaveLength(looked);
  });

  it('fails before listing when an email of --user matches no member', async () => {
    useMembers();
    useRequests();

    expect(await run('--user', 'nobody@example.com')).toBe(1);
    expect(stderrText()).toContain(
      `${chars.fatal} Couldn't find member nobody@example.com in acme.\n\n  Use the email or username of a team member, or a user ID.\n`
    );

    expect(await run('--user', 'nobody@example.com', '--json')).toBe(1);
    expect(stderrJson()).toMatchObject({
      reason: 'not_found',
      message: "Couldn't find member nobody@example.com in acme.",
    });
    expect(queries).toEqual([]);
  });

  it.each([
    [true],
    [false],
  ])('shows the auth method and whose spend each request is, on a terminal: %s', async tty => {
    const lookups = useOwners();
    const requests = ATTRIBUTED.map(
      ([authMethod, spendAttribution, credentialOwnerId], i) =>
        request(`gen_${i}`, { authMethod, spendAttribution, credentialOwnerId })
    );
    useRequests({ requests });
    client.stdout.isTTY = tty;

    expect(await run()).toBe(0);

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
    const requests = TOKENS.map(([authMethod, projectId], i) =>
      request(`gen_${i}`, { authMethod, projectId })
    );
    useRequests({ requests });
    client.stdout.isTTY = tty;

    expect(await run()).toBe(0);

    const lines = client.stdout.getFullOutput().trimEnd().split('\n');
    const cells = lines.map(line => line.split(tty ? / {2,}/ : '\t').slice(-2));
    expect(cells.slice(1)).toEqual(
      TOKENS.map(([authMethod, , cell]) => [authMethod, cell])
    );
    expect(projects.sort()).toEqual(['private', 'prj_gone', 'prj_web']);
    expect(stderrText()).not.toContain('private');
  });

  it('shows user IDs when the users can not be looked up', async () => {
    const lookups = useOwners(500);
    const owned = request('gen_1', { credentialOwnerId: 'usr_jane' });
    useRequests({ requests: [owned] });
    client.stdout.isTTY = false;

    expect(await run()).toBe(0);

    expect(client.stdout.getFullOutput()).toMatch(/\t-\tuser \(usr_jane\)\n$/);
    expect(lookups).toEqual([{ userIds: ['usr_jane'] }, 'usr_jane']);
    expect(stderrText()).toBe('Fetching requests…\n');
  });

  it('looks up no user or project when no row needs it, for an empty list, or with --json', async () => {
    const lookups = useOwners();
    const keyed = request('gen_1', { authMethod: 'api_key', projectId: 'p' });
    const owned = request('gen_2', { credentialOwnerId: 'usr_jane' });
    const token = request('gen_3', { authMethod: 'oidc', projectId: 'p' });
    const none = { requests: [] };
    useRequests({ requests: [keyed] }, none, { requests: [owned, token] });

    expect(await run()).toBe(0);
    expect(await run()).toBe(0);
    expect(await run('--json')).toBe(0);

    expect(queries).toHaveLength(3);
    expect(lookups).toEqual([]);
    expect(projects).toEqual([]);
  });

  it('warns before the table when --limit is above 1000', async () => {
    useRequests({ requests: [request('gen_01KA2')] });

    expect(await run('-n', '5000')).toBe(0);

    expect(stderrText()).toContain(`${chars.warning} ${CLAMPED}\n${TEAM}`);
  });

  it.each([
    [
      '',
      '  No requests in acme in the last hour.\n\n  Look further back:\n    vercel ai-gateway requests list --since 24h\n',
    ],
    ['--since 2h', '  No requests in acme in this time range.\n'],
    ['--since 32d', '  No requests in acme in this time range.\n'],
    [`--next ${token('c9')}`, '  No more requests.\n'],
    [
      '--project acme-web',
      '  No requests match this filter. Remove --project to see all requests.\n',
    ],
    [
      '--status 5xx --session s1',
      '  No requests match these filters. Remove one to see more requests.\n',
    ],
  ])('explains an empty list for "%s"', async (args, expected) => {
    useRequests();
    client.stdout.isTTY = false;

    expect(await run(...args.split(' ').filter(Boolean))).toBe(0);

    expect(stderrText()).toContain(expected);
    expect(client.stdout.getFullOutput()).toBe(HEADER);
  });

  it('reports every invalid option at once, before any request', async () => {
    useRequests();
    const argv =
      '--since soon --until 1h --limit 0 --order newest --status 5xx,600 --json';

    expect(await run(...argv.split(' '))).toBe(2);

    expect(stderrJson()).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
      message: "Can't list requests. 4 options are invalid.",
      next: [{ command: 'vercel ai-gateway requests list --help' }],
      data: {
        issues: ['since', 'limit', 'order', 'status'].map(field =>
          expect.objectContaining({ field, reason: 'invalid_arguments' })
        ),
      },
    });
    expect(queries).toEqual([]);
  });

  it('reports what --next can not take, and a cursor of another team, as JSON', async () => {
    useRequests();

    expect(await run('-n', '0', '--model', 'x', '--next', 'c1', '--json')).toBe(
      2
    );
    expect(stderrJson()).toMatchObject({
      reason: 'invalid_arguments',
      message: "Can't list requests. 3 options are invalid.",
      data: {
        issues: ['limit', 'model', 'next'].map(field =>
          expect.objectContaining({ field })
        ),
      },
    });

    const other = token('c1', {}, { teamId: 'team_other' });
    expect(await run('--next', other, '--json')).toBe(2);
    expect(stderrJson()).toMatchObject({
      reason: 'invalid_arguments',
      message:
        "Can't list requests. The --next cursor belongs to another team.",
      data: {
        recovery:
          'Pass --scope team_other to continue in that team, or leave out --next to start over.',
      },
    });
    expect(queries).toEqual([]);
  });

  it.each([
    [
      '--since 2026-11-15T12:00:00Z --until 2026-11-15T10:00:00Z',
      `${chars.fatal} Can't list requests. The --since option is invalid.\n  --since         Use a time before --until.\n`,
    ],
    [
      '--until 2026-10-14T19:00:00Z',
      `${chars.fatal} Can't list requests. The --until option is invalid.\n  --until         Use a time within the last 32 days.\n`,
    ],
    [
      '--since 33d',
      `${chars.fatal} Can't list requests. The --since option is invalid.\n  --since         Use a time within the last 32 days.\n`,
    ],
    [
      `--since 2h --next ${token('c1')}`,
      "The --since option is invalid.\n  --since         Can't be combined with --next. The cursor keeps the time range of its page.\n",
    ],
    [
      `--until 1h -p acme-web --status 600 --order up --next ${token('c1')}`,
      "4 options are invalid.\n  --until         Can't be combined with --next. The cursor keeps the time range of its page.\n  --project       Can't be combined with --next. The cursor keeps the filters of its page.\n  --status        Can't be combined with --next. The cursor keeps the filters of its page.\n  --order         Can't be combined with --next. The cursor keeps the sort order of its page.\n\n",
    ],
    [
      `--user me --next ${token('c1')}`,
      "The --user option is invalid.\n  --user          Can't be combined with --next. The cursor keeps the filters of its page.\n",
    ],
    ['--next ', 'Use the cursor from the previous page, or leave out --next'],
    [
      '--next c1',
      'The --next option is invalid.\n  --next          Use the cursor from the previous page, or leave out --next to start over.\n',
    ],
    [
      `--next ${token('c1', {}, { list: 'sessions' })}`,
      'The --next option is invalid.\n  --next          Use the cursor from the previous page',
    ],
    [
      `--next ${token('c1', {}, { teamId: 'team_other' })}`,
      `${chars.fatal} Can't list requests. The --next cursor belongs to another team.\n\n  Pass --scope team_other to continue in that team, or leave out --next to start over.\n`,
    ],
    ['--model ', 'Use a value, or leave out --model.'],
    ['--key ,', 'Use a value, or leave out --key.'],
    ['--user ,', 'Use a value, or leave out --user.'],
    ['--session ', 'Use a value, or leave out --session.'],
    ['--project ', 'Use a value, or leave out --project.'],
    ['gen_01KA2', 'vercel ai-gateway requests list takes no arguments.'],
    ['--modle x', 'unknown or unexpected option: --modle'],
  ])('rejects "%s" as a usage error', async (args, expected) => {
    useRequests();

    expect(await run(...args.split(' '))).toBe(2);

    expect(stderrText()).toContain(expected);
    expect(queries).toEqual([]);
  });

  it.each([
    [
      400,
      'invalid_time_range',
      2,
      'invalid_arguments',
      'time range is invalid',
    ],
    [400, 'invalid_cursor', 2, 'invalid_arguments', '--next cursor is invalid'],
    [400, 'bad_request', 2, 'invalid_arguments', 'API rejected a value'],
    [403, 'forbidden', 1, 'permission_denied', "acme can't read AI Gateway"],
    [503, 'logs_unavailable', 1, 'api_error', 'temporarily unavailable'],
  ])('reports a %i %s', async (status, code, exitCode, reason, message) => {
    client.scenario.get('/ai-gateway/requests/list', (_req, res) => {
      res.status(status).json({ error: { code, message: 'Remote message' } });
    });

    expect(await run('--next', token('c0'), '--json')).toBe(exitCode);

    expect(client.stdout.getFullOutput()).toBe('');
    expect(stderrJson()).toMatchObject({ status: 'error', reason });
    expect(stderrJson().message).toContain(message);
    expect(stderrJson().message).not.toContain('Remote message');
    expect(stderrJson()).not.toHaveProperty('data.rowsFetched');
  });

  it('reports the rows fetched and the --next it started from when a later page fails', async () => {
    client.scenario.get('/ai-gateway/requests/list', (req, res) => {
      if (queries.push(req.query as Record<string, string>) === 1) {
        return res.json({ requests: [request('gen_1')], nextCursor: 'c1' });
      }
      res.set('Retry-After', '5');
      res.status(503).json({ error: { code: 'logs_unavailable' } });
    });

    const start = token('c0');
    expect(await run('--limit', '2', '--next', start, '--json')).toBe(1);

    expect(queries[0]).toMatchObject({ limit: '2', cursor: 'c0' });
    expect(client.stdout.getFullOutput()).toBe('');
    expect(stderrJson()).toMatchObject({
      reason: 'api_error',
      retryable: true,
      retryAfter: 5,
      data: {
        httpStatus: 503,
        rowsFetched: 1,
        pagination: { next: start },
        recovery: 'Use a shorter time range, or try again in 5 seconds.',
      },
    });
  });

  it('prints the rows before a later page that fails, then how to continue', async () => {
    failPage(2);

    expect(await run('--since', '2h', '--until', '1m', '--limit', '2')).toBe(1);

    expect(client.stdout.getFullOutput()).toMatch(
      /Attribution\n +2026-11-15T18:58:00\.000Z +gen_1 +openai\/gpt-5 +openai +200 +12,034 +1,201 +\$0\.2706 +8\.2s +- +-\n$/
    );
    expect(stderrText()).toBe(
      `Fetching requests…\n${TEAM}\n${UNAVAILABLE}  Output          Incomplete: 1 request was printed before the failure.\n${RECOVERY}\n  Retry the failed page:\n    ${LIST} --next ${token('c1')} --limit 2\n`
    );
  });

  it('prints only the error when the first page fails', async () => {
    failPage(1);

    expect(await run('--since', '2h', '--limit', '2')).toBe(1);

    expect(client.stdout.getFullOutput()).toBe('');
    expect(stderrText()).toBe(`Fetching requests…\n${UNAVAILABLE}${RECOVERY}`);
  });

  it('names a project the team does not have', async () => {
    useRequests();

    expect(await run('--project', 'acme-wbe')).toBe(1);

    expect(stderrText()).toContain(
      `${chars.fatal} Couldn't find project acme-wbe in acme.\n`
    );
    expect(queries).toEqual([]);
  });

  it.each([
    ['private', '', "Your role on acme can't read project private."],
    ['private', '--json', 'permission_denied'],
    ['bad', '--json', 'api_error'],
  ])('reports a failed lookup of project %s %s', async (project, flag, text) => {
    useRequests();

    expect(await run('-p', project, ...[flag].filter(Boolean))).toBe(1);

    if (flag) {
      expect(stderrJson()).toMatchObject({ reason: text });
      expect(stderrJson().message).not.toContain('Remote message');
    } else {
      expect(stderrText()).toContain(`${chars.fatal} ${text}\n`);
    }
    expect(queries).toEqual([]);
  });

  it('runs list for the bare group and for ls', async () => {
    useRequests();
    client.setArgv('ai-gateway', 'requests', '--status', '5xx', '--json');

    expect(await aiGateway(client)).toBe(0);

    expect(queries[0].httpStatus).toBe('5xx');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:requests', value: 'requests' },
      { key: 'subcommand:list', value: 'default' },
      { key: 'option:status', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
    client.setArgv('ai-gateway', 'requests', 'ls', '--json');
    expect(await aiGateway(client)).toBe(0);
    client.setArgv('ai-gateway', 'requests', 'show');
    expect(await aiGateway(client)).toBe(2);
    expect(queries).toHaveLength(2);
  });

  it('documents the default window, the limit, and the order in help', () => {
    const path = ['requests', 'list', '--help'];
    expect(printCommandHelp(client, 'ai-gateway', path)).toBe(0);
    const help = stripAnsi(client.stdout.getFullOutput());
    expect(help).toContain('(default: 1h before --until)');
    expect(help).toMatch(
      /-n, --limit <NUMBER> .*\(default: 100,\s+max: 1000\)/
    );
    expect(help).toMatch(/--order <ORDER> +Sort by time: asc or desc/);
    expect(help).toMatch(/--user <USER> +Filter by user: me, a team member's/);
    expect(help).toContain('requests list --session <SESSION> --since 7d');
    expect(help).toContain('newest first by default');
    expect(help).toMatch(
      /like api_key, oidc,\s+app_token, personal_access_token/
    );
    expect(printCommandHelp(client, 'ai-gateway', ['requests', '--help'])).toBe(
      0
    );
    const group = stripAnsi(client.stdout.getFullOutput()).slice(help.length);
    expect(group).toContain('--session takes one ID');
  });
});
