import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import open from 'open';
import { client } from '../../../mocks/client';
import tokens from '../../../../src/commands/tokens';
import { useUser } from '../../../mocks/user';
import { createTeam, useTeam } from '../../../mocks/team';
import { getNewTmpDir } from '../../../helpers/get-tmp-dir';
import { TEAM_NOT_CHOSEN } from '../../../../src/util/client';

vi.mock('open', () => ({
  default: vi.fn().mockResolvedValue({ on: vi.fn() }),
}));

describe('tokens create', () => {
  // The command reads the directory's project link and `VERCEL_ORG_ID`, so no
  // test runs in the checkout, which a developer may have linked, or with the
  // developer's variable.
  // In GitHub Actions the command also writes the token to stderr in an
  // `::add-mask::` line, so no test runs with the variable of the CI job.
  beforeEach(() => {
    client.cwd = getNewTmpDir();
    vi.stubEnv('VERCEL_ORG_ID', undefined);
    vi.stubEnv('GITHUB_ACTIONS', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function linkProject(orgId: string): string {
    const dir = getNewTmpDir();
    mkdirSync(join(dir, '.vercel'));
    writeFileSync(
      join(dir, '.vercel', 'project.json'),
      JSON.stringify({ projectId: 'prj_linked', orgId })
    );
    return dir;
  }

  it('creates a token', async () => {
    useUser();
    let query: Record<string, unknown> | undefined;
    client.scenario.post('/v3/user/tokens', (req, res) => {
      expect((req.body as { name: string }).name).toBe('My CI');
      query = req.query;
      res.json({
        token: { id: 'tok_new', name: 'My CI', scopes: [{ type: 'user' }] },
        bearerToken: 'secret_value_once',
      });
    });
    client.setArgv('tokens', 'add', 'My CI');

    const exitCode = await tokens(client);
    expect(exitCode).toBe(0);
    expect(query).toEqual({});
    expect(client.stdout.getFullOutput()).toBe('secret_value_once\n');
    await expect(client.stderr).toOutput(
      'scope: Full Account (every team you belong to)'
    );
    expect(client.stderr.getFullOutput()).not.toContain('secret_value_once');
    expect(client.stderr.getFullOutput()).not.toContain('personal account');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:create', value: 'add' },
      { key: 'output:token-id', value: 'tok_new' },
    ]);
  });

  it('shows no scope when the API reports none', async () => {
    const team = useTeam();
    useUser();
    client.config.currentTeam = team.id;
    client.scenario.post('/v3/user/tokens', (_req, res) => {
      res.json({
        token: { id: 'tok_new', name: 'My CI' },
        bearerToken: 'secret_value_once',
      });
    });
    client.setArgv('tokens', 'add', 'My CI');

    const exitCode = await tokens(client);
    expect(exitCode).toBe(0);
    await expect(client.stderr).toOutput('id: tok_new');
    expect(client.stderr.getFullOutput()).not.toContain('scope:');
  });

  it('shows Full Account for a user scope that comes with team scopes', async () => {
    useUser();
    client.scenario.post('/v3/user/tokens', (_req, res) => {
      res.json({
        token: {
          id: 'tok_new',
          name: 'My CI',
          scopes: [{ type: 'team', teamId: 'team_saml' }, { type: 'user' }],
        },
        bearerToken: 'secret_value_once',
      });
    });
    client.setArgv('tokens', 'add', 'My CI');

    const exitCode = await tokens(client);
    expect(exitCode).toBe(0);
    await expect(client.stderr).toOutput(
      'scope: Full Account (every team you belong to)'
    );
    expect(client.stderr.getFullOutput()).not.toContain('team_saml');
  });

  it('mints the token for the selected team', async () => {
    const team = useTeam();
    useUser();
    client.config.currentTeam = team.id;
    let query: Record<string, unknown> = {};
    client.scenario.post('/v3/user/tokens', (req, res) => {
      query = req.query;
      res.json({
        token: {
          id: 'tok_new',
          name: 'My CI',
          scopes: [{ type: 'team', teamId: team.id }],
        },
        bearerToken: 'secret_value_once',
      });
    });
    client.setArgv('tokens', 'add', 'My CI');

    const exitCode = await tokens(client);
    expect(exitCode).toBe(0);
    expect(query.teamId).toBe(team.id);
    await expect(client.stderr).toOutput(`scope: team ${team.id}`);
  });

  it('uses the linked project team over the saved team', async () => {
    const team = useTeam('team_from_link');
    useUser();
    const dir = linkProject(team.id);
    client.cwd = dir;
    client.config.currentTeam = 'team_saved';
    let query: Record<string, unknown> = {};
    client.scenario.post('/v3/user/tokens', (req, res) => {
      query = req.query;
      res.json({
        token: {
          id: 'tok_new',
          name: 'My CI',
          scopes: [{ type: 'team', teamId: team.id }],
        },
        bearerToken: 'secret_value_once',
      });
    });
    client.setArgv('tokens', 'add', 'My CI');

    const exitCode = await tokens(client);
    expect(exitCode).toBe(0);
    expect(query.teamId).toBe(team.id);
    await expect(client.stderr).toOutput(
      `scope: team ${team.id} (team from the linked project)`
    );
  });

  it('lets --scope override the linked project team', async () => {
    const team = useTeam();
    useUser();
    const dir = linkProject('team_linked');
    client.cwd = dir;
    client.config.currentTeam = team.id;
    let query: Record<string, unknown> = {};
    client.scenario.post('/v3/user/tokens', (req, res) => {
      query = req.query;
      res.json({
        token: {
          id: 'tok_new',
          name: 'My CI',
          scopes: [{ type: 'team', teamId: team.id }],
        },
        bearerToken: 'secret_value_once',
      });
    });
    client.setArgv('tokens', 'add', 'My CI', '--scope', team.slug);

    const exitCode = await tokens(client);
    expect(exitCode).toBe(0);
    expect(query.teamId).toBe(team.id);
  });

  it('lets the scope in vercel.json override the linked project team', async () => {
    const team = useTeam();
    useUser();
    client.cwd = linkProject('team_linked');
    // The CLI entry point resolves the configured scope into the current team.
    client.localConfig = { scope: team.slug };
    client.config.currentTeam = team.id;
    let query: Record<string, unknown> = {};
    client.scenario.post('/v3/user/tokens', (req, res) => {
      query = req.query;
      res.json({
        token: {
          id: 'tok_new',
          name: 'My CI',
          scopes: [{ type: 'team', teamId: team.id }],
        },
        bearerToken: 'secret_value_once',
      });
    });
    client.setArgv('tokens', 'add', 'My CI');

    const exitCode = await tokens(client);
    expect(exitCode).toBe(0);
    expect(query.teamId).toBe(team.id);
    await expect(client.stderr).toOutput(`scope: team ${team.id}`);
    expect(client.stderr.getFullOutput()).not.toContain('linked project');
  });

  it('keeps the saved team when the link names a personal account', async () => {
    const team = useTeam();
    useUser();
    client.cwd = linkProject('user_personal');
    client.config.currentTeam = team.id;
    let query: Record<string, unknown> = {};
    client.scenario.post('/v3/user/tokens', (req, res) => {
      query = req.query;
      res.json({
        token: {
          id: 'tok_new',
          name: 'My CI',
          scopes: [{ type: 'team', teamId: team.id }],
        },
        bearerToken: 'secret_value_once',
      });
    });
    client.setArgv('tokens', 'add', 'My CI');

    const exitCode = await tokens(client);
    expect(exitCode).toBe(0);
    expect(query.teamId).toBe(team.id);
    await expect(client.stderr).toOutput(`scope: team ${team.id}`);
  });

  it('sends no team when the link names a personal account and no team is selected', async () => {
    useUser();
    client.cwd = linkProject('user_personal');
    let query: Record<string, unknown> = {};
    client.scenario.post('/v3/user/tokens', (req, res) => {
      query = req.query;
      res.json({
        token: { id: 'tok_new', name: 'My CI', scopes: [{ type: 'user' }] },
        bearerToken: 'secret_value_once',
      });
    });
    client.setArgv('tokens', 'add', 'My CI');

    const exitCode = await tokens(client);
    expect(exitCode).toBe(0);
    expect(query.teamId).toBeUndefined();
    await expect(client.stderr).toOutput(
      'scope: Full Account (every team you belong to)'
    );
  });

  describe('VERCEL_ORG_ID', () => {
    function recordCreates(teamId: string) {
      const queries: unknown[] = [];
      client.scenario.post('/v3/user/tokens', (req, res) => {
        queries.push(req.query);
        res.json({
          token: { id: 'tok_new', scopes: [{ type: 'team', teamId }] },
          bearerToken: 'secret_value_once',
        });
      });
      return queries;
    }

    it('selects the team, ahead of the linked project and the saved team', async () => {
      const team = useTeam('team_from_env');
      useUser();
      vi.stubEnv('VERCEL_ORG_ID', team.id);
      client.cwd = linkProject('team_linked');
      client.config.currentTeam = 'team_saved';
      const queries = recordCreates(team.id);
      client.setArgv('tokens', 'add', 'My CI');

      expect(await tokens(client)).toBe(0);
      expect(queries).toEqual([{ teamId: team.id }]);
      await expect(client.stderr).toOutput(
        `scope: team ${team.id} (team from VERCEL_ORG_ID)`
      );
      expect(client.stderr.getFullOutput()).not.toContain('linked project');
    });

    it('gives way to --scope', async () => {
      const team = useTeam();
      useUser();
      vi.stubEnv('VERCEL_ORG_ID', 'team_from_env');
      // The CLI entry point resolves `--scope` into the current team.
      client.config.currentTeam = team.id;
      const queries = recordCreates(team.id);
      client.setArgv('tokens', 'add', 'My CI', '--scope', team.slug);

      expect(await tokens(client)).toBe(0);
      expect(queries).toEqual([{ teamId: team.id }]);
      await expect(client.stderr).toOutput(`scope: team ${team.id}`);
      expect(client.stderr.getFullOutput()).not.toContain('VERCEL_ORG_ID');
    });

    // The user's own account ID outranks the link, and selects no team.
    it('keeps the saved team and skips the link when it names the personal account', async () => {
      const team = useTeam();
      const user = useUser();
      vi.stubEnv('VERCEL_ORG_ID', user.id);
      client.cwd = linkProject('team_linked');
      client.config.currentTeam = team.id;
      const queries = recordCreates(team.id);
      client.setArgv('tokens', 'add', 'My CI');

      expect(await tokens(client)).toBe(0);
      expect(queries).toEqual([{ teamId: team.id }]);
      expect(client.stderr.getFullOutput()).not.toContain('team from');
    });

    // A slug, a padded ID or a typo must not end in a Full Account token, and
    // must not fall back to the link.
    it.each([
      ['a team slug', 'acme'],
      ['a padded team ID', ' team_linked'],
      ['a quoted team ID', '"team_linked"'],
    ])('refuses %s before any create request', async (_case, value) => {
      useUser();
      vi.stubEnv('VERCEL_ORG_ID', value);
      client.cwd = linkProject('team_linked');
      const queries = recordCreates('team_linked');
      client.setArgv('tokens', 'add', 'My CI');

      expect(await tokens(client)).toBe(1);
      expect(queries).toEqual([]);
      await expect(client.stderr).toOutput(
        `VERCEL_ORG_ID is set to "${value}", which isn't a team ID or your account ID.`
      );
      expect(client.stderr.getFullOutput()).not.toContain('Token created');
    });

    it('falls back to the linked project when it is empty', async () => {
      const team = useTeam('team_from_link');
      useUser();
      vi.stubEnv('VERCEL_ORG_ID', '');
      client.cwd = linkProject(team.id);
      const queries = recordCreates(team.id);
      client.setArgv('tokens', 'add', 'My CI');

      expect(await tokens(client)).toBe(0);
      expect(queries).toEqual([{ teamId: team.id }]);
      await expect(client.stderr).toOutput(
        `scope: team ${team.id} (team from the linked project)`
      );
    });
  });

  // After `--`, the CLI entry point reads options as plain text and applies
  // none, but the command's own parser would still accept them.
  it.each([
    ['--scope after "--"', ['tokens', 'add', 'My CI', '--', '--scope', 'acme']],
    ['-S after "--"', ['tokens', 'add', 'My CI', '--', '-S', 'acme']],
    ['--team after "--"', ['tokens', 'add', 'My CI', '--', '--team', 'acme']],
    ['--cwd after "--"', ['tokens', 'add', 'My CI', '--', '--cwd', './linked']],
    ['a leading "--"', ['--', 'tokens', 'add', 'My CI', '--scope', 'acme']],
    [
      'a token option after "--"',
      ['tokens', 'add', 'x', '--', '-dt', 'SECRET'],
    ],
  ])('refuses %s before any request', async (_case, argv) => {
    useUser();
    const requests: unknown[] = [];
    client.scenario.post('/v3/user/tokens', (req, res) => {
      requests.push(req.query);
      res.json({ token: { id: 'tok_new' }, bearerToken: 'secret' });
    });
    client.setArgv(...argv);

    expect(await tokens(client)).toBe(2);
    expect(requests).toEqual([]);
    await expect(client.stderr).toOutput(
      'Can\'t use "--" with vercel tokens create.'
    );
    expect(client.stderr.getFullOutput()).not.toContain('SECRET');
  });

  // An agent run chooses its team as it does for other commands. A directory
  // linked to the user's own account selects the personal account, and the
  // receipt says what the token reaches.
  it('says Full Account for an agent run in a directory linked to the personal account', async () => {
    useTeam();
    const user = useUser();
    client.isAgent = true;
    client.nonInteractive = true;
    client.ignoresSavedTeam = true;
    client.config.currentTeam = TEAM_NOT_CHOSEN;
    client.cwd = linkProject(user.id);
    const queries: unknown[] = [];
    client.scenario.post('/v3/user/tokens', (req, res) => {
      queries.push(req.query);
      res.json({
        token: { id: 'tok_new', scopes: [{ type: 'user' }] },
        bearerToken: 'secret_value_once',
      });
    });
    client.setArgv('tokens', 'create', 'my-token');

    expect(await tokens(client)).toBe(0);
    expect(queries).toEqual([{}]);
    await expect(client.stderr).toOutput(
      'scope: Full Account (every team you belong to)'
    );
  });

  describe('empty option values', () => {
    function recordCreates() {
      const requests: unknown[] = [];
      client.scenario.post('/v3/user/tokens', (req, res) => {
        requests.push(req.query);
        res.json({ token: { id: 'tok_new' }, bearerToken: 'secret' });
      });
      return requests;
    }

    it.each([
      ['--project', ''],
      ['--project=', undefined],
      ['--project', '  '],
    ])('refuses an empty project (%s %j) before any request', async (flag, value) => {
      const team = useTeam();
      useUser();
      client.config.currentTeam = team.id;
      const requests = recordCreates();
      client.setArgv(
        'tokens',
        'add',
        'My CI',
        ...(value === undefined ? [flag] : [flag, value])
      );

      const exitCode = await tokens(client);
      expect(exitCode).toBe(2);
      expect(requests).toEqual([]);
      await expect(client.stderr).toOutput(
        "Can't create a token with an empty --project value."
      );
    });

    it.each([
      ['--scope', '', '--scope'],
      ['--scope=', undefined, '--scope'],
      ['-S', '', '--scope'],
      ['--team', '', '--team'],
    ])('refuses an empty team (%s %j) before any request', async (flag, value, option) => {
      useUser();
      // Without the check, the flag would also turn off the linked team.
      client.cwd = linkProject('team_linked');
      const requests = recordCreates();
      client.setArgv(
        'tokens',
        'add',
        'My CI',
        ...(value === undefined ? [flag] : [flag, value])
      );

      const exitCode = await tokens(client);
      expect(exitCode).toBe(2);
      expect(requests).toEqual([]);
      await expect(client.stderr).toOutput(
        `Can't create a token with an empty ${option} value.`
      );
    });

    it('emits missing_value JSON in non-interactive mode', async () => {
      useUser();
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code ?? 0}`);
      }) as () => never);
      const requests = recordCreates();
      client.nonInteractive = true;
      client.setArgv('tokens', 'create', 'my-token', '--project', '');

      await expect(tokens(client)).rejects.toThrow('exit:2');
      vi.restoreAllMocks();
      client.nonInteractive = false;

      expect(requests).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput().trim())).toMatchObject({
        status: 'error',
        reason: 'missing_value',
      });
    });
  });

  describe('receipt', () => {
    function answer(token: Record<string, unknown>) {
      client.scenario.post('/v3/user/tokens', (_req, res) => {
        res.json({ token: { id: 'tok_new', ...token }, bearerToken: 'secret' });
      });
    }

    it('shows the expiry the API set', async () => {
      const team = useTeam();
      useUser();
      client.config.currentTeam = team.id;
      answer({
        scopes: [{ type: 'team', teamId: team.id }],
        expiresAt: Date.UTC(2027, 0, 2, 3, 4, 5),
      });
      client.setArgv('tokens', 'add', 'My CI');

      expect(await tokens(client)).toBe(0);
      await expect(client.stderr).toOutput('expires: 2027-01-02T03:04:05.000Z');
    });

    it('shows no expiry for a token without one', async () => {
      useUser();
      answer({ scopes: [{ type: 'user' }] });
      client.setArgv('tokens', 'add', 'My CI');

      expect(await tokens(client)).toBe(0);
      await expect(client.stderr).toOutput('scope: Full Account');
      expect(client.stderr.getFullOutput()).not.toContain('expires:');
    });

    it('says when a project token also reads the rest of the team', async () => {
      const team = useTeam();
      useUser();
      client.config.currentTeam = team.id;
      answer({
        projectId: 'prj_123',
        scope: 'account',
        scopes: [{ type: 'team', teamId: team.id }],
      });
      client.setArgv('tokens', 'add', 'My CI', '--project', 'prj_123');

      expect(await tokens(client)).toBe(0);
      await expect(client.stderr).toOutput(
        `scope: project prj_123 in team ${team.id}, with read access to other team and account resources`
      );
    });

    // The API reads a project token without a mode as the wider `account`
    // mode, so the receipt must not state the narrower one.
    it('does not state the project-only scope when the API reports no mode', async () => {
      const team = useTeam();
      useUser();
      client.config.currentTeam = team.id;
      answer({
        projectId: 'prj_123',
        scopes: [{ type: 'team', teamId: team.id }],
      });
      client.setArgv('tokens', 'add', 'My CI', '--project', 'prj_123');

      expect(await tokens(client)).toBe(0);
      await expect(client.stderr).toOutput(
        `scope: project prj_123 in team ${team.id}, with read access to other team and account resources`
      );
    });

    it('lists every team of a token with more than one team scope', async () => {
      useUser();
      answer({
        scopes: [
          { type: 'team', teamId: 'team_one' },
          { type: 'team', teamId: 'team_two' },
        ],
      });
      client.setArgv('tokens', 'add', 'My CI');

      expect(await tokens(client)).toBe(0);
      await expect(client.stderr).toOutput('scope: teams team_one, team_two');
    });

    // The token exists by then, so the receipt must still print it.
    it('prints the token when the scope data is malformed', async () => {
      useUser();
      answer({ scopes: [null, 'team'], expiresAt: 8640000000000001 });
      client.setArgv('tokens', 'add', 'My CI');

      expect(await tokens(client)).toBe(0);
      expect(client.stdout.getFullOutput()).toBe('secret\n');
      await expect(client.stderr).toOutput('id: tok_new');
      const stderr = client.stderr.getFullOutput();
      expect(stderr).not.toContain('scope:');
      expect(stderr).not.toContain('expires:');
    });

    it('prints only the API result with --json', async () => {
      const team = useTeam();
      useUser();
      client.cwd = linkProject(team.id);
      const token = {
        id: 'tok_new',
        scopes: [{ type: 'team', teamId: team.id }],
      };
      answer(token);
      client.setArgv('tokens', 'add', 'My CI', '--json');

      expect(await tokens(client)).toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        token,
        bearerToken: 'secret',
      });
      const stderr = client.stderr.getFullOutput();
      expect(stderr).not.toContain('scope:');
      expect(stderr).not.toContain('secret');
    });
  });

  describe('--project', () => {
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      client.nonInteractive = false;
    });

    function answerNoTeamScope() {
      const requests: { query: unknown; body: unknown }[] = [];
      client.scenario.post('/v3/user/tokens', (req, res) => {
        requests.push({ query: req.query, body: req.body });
        res.status(400).json({
          error: {
            code: 'bad_request',
            message:
              'Project-scoped tokens must be created within a team scope',
          },
        });
      });
      return requests;
    }

    it('creates a project token for the selected team', async () => {
      const team = useTeam();
      useUser();
      client.config.currentTeam = team.id;
      let query: Record<string, unknown> = {};
      let body: unknown;
      client.scenario.post('/v3/user/tokens', (req, res) => {
        query = req.query;
        body = req.body;
        res.json({
          token: {
            id: 'tok_new',
            name: 'My CI',
            projectId: 'prj_123',
            scope: 'project-only',
            scopes: [{ type: 'team', teamId: team.id }],
          },
          bearerToken: 'secret_value_once',
        });
      });
      client.setArgv('tokens', 'add', 'My CI', '--project', 'prj_123');

      const exitCode = await tokens(client);
      expect(exitCode).toBe(0);
      expect(query.teamId).toBe(team.id);
      expect(body).toEqual({ name: 'My CI', projectId: 'prj_123' });
      await expect(client.stderr).toOutput(
        `scope: project prj_123 in team ${team.id}`
      );
    });

    // A token that is scoped to one team selects that team in the API, so the
    // CLI sends the request although it knows no team.
    it('sends the request without a team and shows the team the API used', async () => {
      useUser();
      let query: Record<string, unknown> = {};
      let body: unknown;
      client.scenario.post('/v3/user/tokens', (req, res) => {
        query = req.query;
        body = req.body;
        res.json({
          token: {
            id: 'tok_new',
            name: 'My CI',
            projectId: 'prj_123',
            scope: 'project-only',
            scopes: [{ type: 'team', teamId: 'team_of_token' }],
          },
          bearerToken: 'secret_value_once',
        });
      });
      client.setArgv('tokens', 'add', 'My CI', '--project', 'prj_123');

      const exitCode = await tokens(client);
      expect(exitCode).toBe(0);
      expect(query.teamId).toBeUndefined();
      expect(body).toEqual({ name: 'My CI', projectId: 'prj_123' });
      await expect(client.stderr).toOutput(
        'scope: project prj_123 in team team_of_token'
      );
    });

    it('says a team is needed when the API finds none', async () => {
      useUser();
      const requests = answerNoTeamScope();
      client.setArgv('tokens', 'add', 'My CI', '--project', 'prj_123');

      const exitCode = await tokens(client);
      expect(exitCode).toBe(2);
      expect(requests).toEqual([
        { query: {}, body: { name: 'My CI', projectId: 'prj_123' } },
      ]);
      await expect(client.stderr).toOutput(
        "Can't create a project token without a team."
      );
      const output = client.stderr.getFullOutput();
      expect(output).toContain('Pass the team that owns the project:');
      expect(output).toContain(
        'vercel tokens create <NAME> --project <PROJECT_ID> --scope <TEAM>'
      );
      expect(output).not.toContain('vercel switch');
      expect(output).not.toContain('must be created within a team scope');
      expect(output).not.toContain('Token created');
    });

    it('emits missing_scope JSON in non-interactive mode', async () => {
      useUser();
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code ?? 0}`);
      }) as () => never);
      const requests = answerNoTeamScope();
      client.nonInteractive = true;
      client.setArgv(
        'tokens',
        'create',
        'my-token',
        '--project',
        'prj_123',
        '--token=-secret-token',
        '--non-interactive'
      );

      await expect(tokens(client)).rejects.toThrow('exit:2');

      // The API refused it: the CLI sent the request first.
      expect(requests).toHaveLength(1);
      const payload = JSON.parse(client.stdout.getFullOutput().trim());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'missing_scope',
        message: "Can't create a project token without a team.",
      });
      expect(payload.message).not.toContain('within a team scope');
      expect(payload.next).toHaveLength(1);
      const { command } = payload.next[0];
      expect(command).toContain('tokens create my-token --project prj_123');
      expect(command).toMatch(/ --scope <TEAM>$/);
      expect(command).not.toContain('secret-token');
      expect(command).not.toContain('--token');
    });

    it('replaces a scope that names no team in the suggested command', async () => {
      useUser();
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code ?? 0}`);
      }) as () => never);
      answerNoTeamScope();
      client.nonInteractive = true;
      client.setArgv(
        'tokens',
        'create',
        'my-token',
        '--project',
        'prj_123',
        '--scope',
        'my-username'
      );

      await expect(tokens(client)).rejects.toThrow('exit:2');
      const payload = JSON.parse(client.stdout.getFullOutput().trim());
      expect(payload.next).toEqual([
        {
          command:
            'vercel tokens create my-token --project prj_123 --scope <TEAM>',
          when: 'Replace <TEAM> with the team that owns the project',
        },
      ]);
    });

    // The suggested command must run as printed once <TEAM> is replaced.
    it('quotes a token name with a space in the suggested command', async () => {
      useUser();
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code ?? 0}`);
      }) as () => never);
      answerNoTeamScope();
      client.nonInteractive = true;
      client.setArgv(
        'tokens',
        'create',
        'CI deploy; echo x',
        '--project=prj_123',
        '--token',
        'secret-token'
      );

      await expect(tokens(client)).rejects.toThrow('exit:2');
      const payload = JSON.parse(client.stdout.getFullOutput().trim());
      expect(payload.next[0].command).toBe(
        "vercel tokens create 'CI deploy; echo x' --project=prj_123 --scope <TEAM>"
      );
    });

    describe('in an agent run that has chosen no team', () => {
      let firstTeam: ReturnType<typeof useTeam>;

      beforeEach(() => {
        firstTeam = useTeam('team_first');
        const defaultTeam = createTeam('team_default');
        useUser({ version: 'northstar', defaultTeamId: defaultTeam.id });
        client.isAgent = true;
        client.nonInteractive = true;
        client.ignoresSavedTeam = true;
        client.config.currentTeam = TEAM_NOT_CHOSEN;
        vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
          throw new Error(`exit:${code ?? 0}`);
        }) as () => never);
      });

      function recordCreates(token: Record<string, unknown>) {
        const requests: { query: unknown; body: unknown }[] = [];
        client.scenario.post('/v3/user/tokens', (req, res) => {
          requests.push({ query: req.query, body: req.body });
          res.json({
            token: { id: 'tok_new', ...token },
            bearerToken: 'secret',
          });
        });
        return requests;
      }

      // The token itself can select the team, so the CLI doesn't stop to ask.
      it('sends a project token request without a team', async () => {
        const requests = recordCreates({
          projectId: 'prj_123',
          scope: 'project-only',
          scopes: [{ type: 'team', teamId: 'team_of_token' }],
        });
        client.setArgv('tokens', 'create', 'my-token', '--project', 'prj_123');

        expect(await tokens(client)).toBe(0);
        expect(requests).toEqual([
          { query: {}, body: { name: 'my-token', projectId: 'prj_123' } },
        ]);
        await expect(client.stderr).toOutput(
          'scope: project prj_123 in team team_of_token'
        );
      });

      it('sends VERCEL_ORG_ID as the team of a project token', async () => {
        vi.stubEnv('VERCEL_ORG_ID', firstTeam.id);
        const requests = recordCreates({
          projectId: 'prj_123',
          scopes: [{ type: 'team', teamId: firstTeam.id }],
        });
        client.setArgv('tokens', 'create', 'my-token', '--project', 'prj_123');

        expect(await tokens(client)).toBe(0);
        expect(requests).toEqual([
          {
            query: { teamId: firstTeam.id },
            body: { name: 'my-token', projectId: 'prj_123' },
          },
        ]);
      });

      it('says a team is needed when the API finds none for a project token', async () => {
        const requests = answerNoTeamScope();
        client.setArgv('tokens', 'create', 'my-token', '--project', 'prj_123');

        await expect(tokens(client)).rejects.toThrow('exit:2');
        expect(requests).toHaveLength(1);
        expect(JSON.parse(client.stdout.getFullOutput().trim())).toMatchObject({
          status: 'action_required',
          reason: 'missing_scope',
        });
      });

      // Without --project the request has no team to fall back on: a Full
      // Account token must never be the silent result.
      it('asks for a team and sends no request without --project', async () => {
        const requests = recordCreates({ scopes: [{ type: 'user' }] });
        // The shared team choice prints its document with `console.log`. The
        // command catches the mocked exit, so it returns instead of throwing.
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        client.setArgv('tokens', 'create', 'my-token');

        expect(await tokens(client)).toBe(1);
        expect(requests).toEqual([]);
        expect(JSON.parse(String(logSpy.mock.calls[0]?.[0]))).toMatchObject({
          status: 'action_required',
          reason: 'missing_scope',
        });
        expect(client.stderr.getFullOutput()).not.toContain('Token created');
      });
    });

    it('prints any other 400 as the API error', async () => {
      useUser();
      client.scenario.post('/v3/user/tokens', (_req, res) => {
        res.status(400).json({
          error: {
            code: 'bad_request',
            message: 'account scope is not supported',
          },
        });
      });
      client.setArgv('tokens', 'add', 'My CI', '--project', 'prj_123');

      const exitCode = await tokens(client);
      expect(exitCode).toBe(1);
      await expect(client.stderr).toOutput('account scope is not supported');
      expect(client.stderr.getFullOutput()).not.toContain('without a team');
    });
  });

  it('masks the token in GitHub Actions', async () => {
    vi.stubEnv('GITHUB_ACTIONS', 'true');
    useUser();
    client.scenario.post('/v3/user/tokens', (_req, res) => {
      res.json({
        token: { id: 'tok_new', name: 'My CI' },
        bearerToken: 'secret_value_once',
      });
    });
    client.setArgv('tokens', 'add', 'My CI');

    expect(await tokens(client)).toBe(0);
    expect(client.stdout.getFullOutput()).toBe('secret_value_once\n');
    expect(client.stderr.getFullOutput()).toContain(
      '::add-mask::secret_value_once\n'
    );
  });

  it('errors when name is missing', async () => {
    useUser();
    client.setArgv('tokens', 'add');

    const exitCode = await tokens(client);
    expect(exitCode).toBe(2);
    await expect(client.stderr).toOutput('Token name is required');
  });

  it('errors when more than one name is passed', async () => {
    useUser();
    client.setArgv('tokens', 'add', 'one', 'two');

    const exitCode = await tokens(client);
    expect(exitCode).toBe(2);
    await expect(client.stderr).toOutput('Too many arguments');
  });

  describe('classic token required (API 403)', () => {
    beforeEach(() => {
      // `open` is skipped when CI is set (see `openTokensDashboardInBrowser`); clear it so we assert the open path.
      vi.stubEnv('CI', '');
    });

    afterEach(() => {
      vi.unstubAllEnvs();
      vi.mocked(open).mockClear();
      vi.restoreAllMocks();
      client.nonInteractive = false;
    });

    it.each([
      'Cannot create tokens for this app.',
      'Only user authentication tokens can be used to create new tokens.',
    ])('prints guidance and opens the tokens dashboard for %j', async serverMessage => {
      useUser();

      client.scenario.post('/v3/user/tokens', (_req, res) => {
        res.status(403).json({
          error: {
            code: 'forbidden',
            message: serverMessage,
          },
        });
      });
      client.setArgv('tokens', 'add', 'x');

      const exitCode = await tokens(client);
      expect(exitCode).toBe(1);
      await expect(client.stderr).toOutput('classic personal access token');
      const stderr = client.stderr.getFullOutput();
      expect(stderr).not.toContain('team permissions');
      expect(stderr).not.toContain(serverMessage);
      expect(vi.mocked(open)).toHaveBeenCalledWith(
        'https://vercel.com/account/tokens'
      );
    });

    it.each([
      'Cannot create tokens for this app.',
      'Only user authentication tokens can be used to create new tokens.',
    ])('emits structured JSON in non-interactive mode for %j', async serverMessage => {
      useUser();
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code ?? 0}`);
      }) as () => never);

      client.scenario.post('/v3/user/tokens', (_req, res) => {
        res.status(403).json({
          error: {
            code: 'forbidden',
            message: serverMessage,
          },
        });
      });

      client.nonInteractive = true;
      client.setArgv(
        'tokens',
        'create',
        'my-token',
        '--token=-secret-token',
        '--non-interactive'
      );

      await expect(tokens(client)).rejects.toThrow('exit:1');

      const payload = JSON.parse(client.stdout.getFullOutput().trim());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'classic_token_required',
        userActionRequired: true,
        verification_uri: 'https://vercel.com/account/tokens',
      });
      expect(Array.isArray(payload.next)).toBe(true);
      expect(
        payload.next.some((n: { command?: string }) =>
          String(n.command).includes('vercel.com/account/tokens')
        )
      ).toBe(true);
      expect(
        payload.next.some(
          (n: { command?: string }) =>
            String(n.command).includes('VERCEL_TOKEN') &&
            String(n.command).includes('<class_access_token>')
        )
      ).toBe(true);
      expect(
        payload.next.some((n: { command?: string }) =>
          String(n.command).includes('tokens create my-token')
        )
      ).toBe(true);
      expect(
        payload.next.every(
          (n: { command?: string }) =>
            !String(n.command).includes('--token') &&
            !String(n.command).includes('-secret-token')
        )
      ).toBe(true);
    });

    it('does not show classic-token guidance for unrelated 403 errors', async () => {
      useUser();

      client.scenario.post('/v3/user/tokens', (_req, res) => {
        res.status(403).json({
          error: {
            code: 'forbidden',
            message:
              'Manual creation of tokens for the Vercel team is restricted to certain users.',
          },
        });
      });
      client.setArgv('tokens', 'create', 'my-token');

      const exitCode = await tokens(client);
      expect(exitCode).toBe(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        'Manual creation of tokens for the Vercel team is restricted to certain users.'
      );
      expect(stderr).not.toContain('classic personal access token');
      expect(vi.mocked(open)).not.toHaveBeenCalled();
    });

    it('emits structured JSON when the API requires full user token scope (403)', async () => {
      useUser();
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code ?? 0}`);
      }) as () => never);

      client.scenario.post('/v3/user/tokens', (_req, res) => {
        res.status(403).json({
          error: {
            message:
              'To create a token you must be authenticated to scope "brookemosby"',
          },
        });
      });

      client.nonInteractive = true;
      client.setArgv(
        'tokens',
        'add',
        'my-token',
        '--token=-secret-token',
        '--non-interactive'
      );

      await expect(tokens(client)).rejects.toThrow('exit:1');

      const payload = JSON.parse(client.stdout.getFullOutput().trim());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'token_user_scope_required',
        userActionRequired: true,
        verification_uri: 'https://vercel.com/account/tokens',
      });
      expect(payload.message).toContain('authenticated to scope');
      expect(
        payload.next.every(
          (n: { command?: string }) =>
            !String(n.command).includes('--token') &&
            !String(n.command).includes('-secret-token')
        )
      ).toBe(true);
    });
  });

  describe('subcommand name', () => {
    function useCreation() {
      useUser();
      client.scenario.post('/v3/user/tokens', (_req, res) => {
        res.json({
          token: { id: 'tok_new', name: 'My CI' },
          bearerToken: 'secret_value_once',
        });
      });
    }

    it('warns when invoked as the deprecated add name', async () => {
      useCreation();
      client.setArgv('tokens', 'add', 'My CI');

      expect(await tokens(client)).toBe(0);
      await expect(client.stderr).toOutput(
        '`vercel tokens add` is deprecated. Use `vercel tokens create`.'
      );
    });

    it('does not warn when invoked as create', async () => {
      useCreation();
      client.setArgv('tokens', 'create', 'My CI');

      expect(await tokens(client)).toBe(0);
      expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
    });
  });
});
