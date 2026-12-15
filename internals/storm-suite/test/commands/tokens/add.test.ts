import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { openedUrls, stubOpener } from '../../../src/opener.ts';
import { writeLink } from '../../../src/project-link.ts';
import { expectApiWrites, jsonBody } from '../../../src/requests.ts';
import { SAVED_TEAM, saveCurrentTeam } from '../../../src/saved-team.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';

// `vercel tokens create <name>`, and its deprecated name `tokens add`
// (src/commands/tokens/add.ts). Ports test/unit/commands/tokens/add.test.ts.

const DEPRECATED =
  '`vercel tokens add` is deprecated. Use `vercel tokens create`.';
const TOKENS_URL = 'https://vercel.com/account/tokens';

/** vercel/api's 403 for a credential that isn't a classic user token. */
const CLASSIC_TOKEN_REQUIRED = {
  method: 'POST',
  path: '/v3/user/tokens',
  action: 'respond',
  response: {
    status: 403,
    body: {
      error: {
        code: 'forbidden',
        message:
          'Only user authentication tokens can be used to create new tokens.',
      },
    },
  },
} as const;

interface Payload {
  status: string;
  reason: string;
  message: string;
  next: { command: string; when?: string }[];
}

/** What `POST /v3/user/tokens` answers, and `--json` prints. */
interface Created {
  token: {
    id: string;
    name: string;
    projectId?: string;
    scopes: { type: string; teamId?: string }[];
  };
  bearerToken: string;
}

const FULL_ACCOUNT = 'scope: Full Account (every team you belong to)';
const NEEDS_TEAM = "Can't create a project token without a team.";

/**
 * The whole `scope:` line of a token that reaches one project only. The line
 * of the wider `account` mode starts the same way and then goes on.
 */
function projectOnlyScope(projectId: string, teamId: string): RegExp {
  return new RegExp(`scope: project ${projectId} in team ${teamId}$`, 'm');
}

describe('tokens create', () => {
  test('creates a token as tokens add, with a deprecation warning', async ({
    login,
    container,
    cli,
  }) => {
    const { user } = await login();
    const name = uniqueName('ci');

    const r = await cli.run(['tokens', 'add', name], {
      env: { ...TELEMETRY_DEBUG_ENV, GITHUB_ACTIONS: '' },
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(DEPRECATED);
    expect(r.stderr).toContain(
      'Token created. Save the value below — it will not be shown again.'
    );
    expectApiWrites(r, [
      { method: 'POST', path: '/v3/user/tokens', body: { name } },
    ]);
    const [post] = r.requests.filter(req => req.method === 'POST');
    const created = jsonBody(post?.responseBody) as {
      token: { id: string; name: string };
    };
    expect(created.token.name).toBe(name);
    // The proxy's records redact `bearerToken`, so read it from stdout.
    const bearer = r.stdout.trim();
    expect(bearer).toMatch(/^vcp_/);
    expect(r.stderr).not.toContain(bearer);
    expect(r.stderr).toContain(`id: ${created.token.id}`);
    expectTelemetryEvents(r, [
      { key: 'subcommand:create', value: 'add' },
      { key: 'output:token-id', value: created.token.id },
    ]);
    // Testserver can't list tokens (see setup.ts), so check that the new
    // token authenticates as the user.
    const me = await container.fetch('/v2/user', {
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(me.status).toBe(200);
    expect(((await me.json()) as { user: { id: string } }).user.id).toBe(
      user.id
    );
  });

  test('masks the new token in GitHub Actions', async ({ login, cli }) => {
    await login();
    const name = uniqueName('ci');
    const r = await cli.run(['tokens', 'create', name], {
      env: { ...TELEMETRY_DEBUG_ENV, GITHUB_ACTIONS: 'true' },
    });
    expect(r.exitCode, r.stderr).toBe(0);
    const lines = r.stdout.trim().split(/\r?\n/);
    expect(lines).toHaveLength(1);
    const [bearer] = lines;
    expect(bearer).toMatch(/^vcp_/);
    expect(r.stderr).toContain(`::add-mask::${bearer}`);
  });

  test('creates a token without a warning as tokens create', async ({
    login,
    cli,
  }) => {
    await login();
    const name = uniqueName('ci');
    const r = await cli.run(['tokens', 'create', name]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).not.toContain('is deprecated');
    expect(r.stderr).toContain('Token created.');
    expectApiWrites(r, [
      { method: 'POST', path: '/v3/user/tokens', body: { name }, status: 200 },
    ]);
  });

  test('needs exactly one name', async ({ login, cli }) => {
    await login();
    const missing = await cli.run(['tokens', 'add']);
    expect(missing.exitCode, missing.stderr).toBe(2);
    expect(missing.stderr).toContain('Token name is required');
    expectApiWrites(missing, []);

    const many = await cli.run(['tokens', 'add', 'one', 'two']);
    expect(many.exitCode, many.stderr).toBe(2);
    expect(many.stderr).toContain('Too many arguments');
    expectApiWrites(many, []);
  });

  test('explains a classic token is needed and opens the dashboard', async ({
    login,
    cli,
    proxy,
    tmpDir,
  }) => {
    await login();
    // The factories seed only classic tokens, which can create tokens, so
    // the 403 comes from a fault rule.
    proxy.fault(CLASSIC_TOKEN_REQUIRED);
    const stub = stubOpener(tmpDir());

    // The browser opens only outside CI, so this runs at a terminal.
    const r = await cli.run(['tokens', 'add', 'x'], {
      terminal: true,
      env: { PATH: stub.path },
    });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain('classic personal access token');
    expect(await openedUrls(stub)).toEqual([TOKENS_URL]);
  });

  test('prints classic_token_required JSON under --non-interactive', async ({
    login,
    cli,
    proxy,
  }) => {
    const { token } = await login();
    proxy.fault(CLASSIC_TOKEN_REQUIRED);

    const r = await cli.run([
      'tokens',
      'create',
      'my-token',
      '--non-interactive',
    ]);
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = JSON.parse(r.stdout) as Payload;
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'classic_token_required',
      userActionRequired: true,
      verification_uri: TOKENS_URL,
    });
    const commands = payload.next.map(n => n.command);
    expect(commands.some(c => c.includes('vercel.com/account/tokens'))).toBe(
      true
    );
    expect(
      commands.some(
        c => c.includes('VERCEL_TOKEN') && c.includes('<class_access_token>')
      )
    ).toBe(true);
    expect(commands.some(c => c.includes('tokens create my-token'))).toBe(true);
    // The fixture passes `--token`; the suggestions drop it and its value.
    for (const command of commands) {
      expect(command).not.toContain('--token');
      expect(command).not.toContain(token.secretString);
      expect(command).not.toContain('<token>');
    }
  });

  test('prints token_user_scope_required JSON under --non-interactive', async ({
    login,
    cli,
    proxy,
  }) => {
    const { user, token } = await login();
    // vercel/api's 403 for a classic token without the user scope. A seeded
    // team-only token gets another 403 (next test), so this one comes from a
    // fault rule.
    proxy.fault({
      method: 'POST',
      path: '/v3/user/tokens',
      action: 'respond',
      response: {
        status: 403,
        body: {
          error: {
            code: 'forbidden',
            message: `To create a token you must be authenticated to scope "${user.username}"`,
          },
        },
      },
    });

    const r = await cli.run(['tokens', 'add', 'my-token', '--non-interactive']);
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = JSON.parse(r.stdout) as Payload;
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'token_user_scope_required',
      userActionRequired: true,
      verification_uri: TOKENS_URL,
    });
    expect(payload.message).toContain('authenticated to scope');
    for (const { command } of payload.next) {
      expect(command).not.toContain('--token');
      expect(command).not.toContain(token.secretString);
    }
  });

  test('shows the user-scope guidance for a team-only token', async ({
    login,
    seed,
    cli,
  }) => {
    const { user, team } = await login();
    // A token scoped to the team only, without the user scope.
    const teamToken = await seed.token({ user, teams: [team] });

    const r = await cli.run(
      ['tokens', 'add', 'my-token', '--non-interactive'],
      { as: teamToken }
    );
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = JSON.parse(r.stdout) as Payload;
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'token_user_scope_required',
      userActionRequired: true,
      verification_uri: TOKENS_URL,
    });
    expect(payload.message).toContain(
      `authenticated to scope "${user.username}"`
    );
    expect(r.stderr).not.toContain('Not authorized');
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v3/user/tokens',
        query: { teamId: team.id },
        status: 403,
      },
    ]);
  });

  // The fixture passes `--scope <team>` unless a call sets `scope: null`.
  test('creates a token for the team passed with --scope', async ({
    login,
    cli,
  }) => {
    const { team } = await login();
    const name = uniqueName('ci');

    const r = await cli.run(['tokens', 'create', name]);
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v3/user/tokens',
        query: { teamId: team.id },
        body: { name },
        status: 200,
      },
    ]);
    const [post] = r.requests.filter(req => req.method === 'POST');
    const created = jsonBody(post?.responseBody) as Created;
    expect(created.token.scopes).toEqual([
      expect.objectContaining({ type: 'team', teamId: team.id }),
    ]);
    expect(r.stderr).toContain(`scope: team ${team.id}`);
    expect(r.stderr).not.toContain('Full Account');
  });

  test('a token created with --scope reaches its team and no other', async ({
    login,
    container,
    cli,
  }) => {
    const {
      team,
      token,
      teams: [other],
    } = await login({ teams: [{ prefix: 'other' }] });
    // The control: the login's own Full Account token reaches the other team.
    const control = await container.fetch(`/v9/projects?teamId=${other.id}`, {
      headers: { authorization: `Bearer ${token.secretString}` },
    });
    expect(control.status).toBe(200);

    const r = await cli.run(['tokens', 'create', uniqueName('ci'), '--json']);
    expect(r.exitCode, r.stderr).toBe(0);
    const created = JSON.parse(r.stdout) as Created;
    expect(created.token.scopes).toEqual([
      expect.objectContaining({ type: 'team', teamId: team.id }),
    ]);

    const headers = { authorization: `Bearer ${created.bearerToken}` };
    const own = await container.fetch(`/v9/projects?teamId=${team.id}`, {
      headers,
    });
    expect(own.status).toBe(200);
    const foreign = await container.fetch(`/v9/projects?teamId=${other.id}`, {
      headers,
    });
    expect(foreign.status).toBe(403);
  });

  test('creates a Full Account token when no team is selected', async ({
    login,
    container,
    cli,
  }) => {
    const {
      teams: [other],
    } = await login({ teams: [{ prefix: 'other' }] });
    const name = uniqueName('ci');

    const r = await cli.run(['tokens', 'create', name], { scope: null });
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [
      { method: 'POST', path: '/v3/user/tokens', body: { name }, status: 200 },
    ]);
    const [post] = r.requests.filter(req => req.method === 'POST');
    expect(post?.query).not.toHaveProperty('teamId');
    const created = jsonBody(post?.responseBody) as Created;
    expect(created.token.scopes).toEqual([
      expect.objectContaining({ type: 'user' }),
    ]);
    expect(r.stderr).toContain(FULL_ACCOUNT);

    // The proxy's records redact `bearerToken`, so a second token shows that
    // the scope reaches a team the run never named.
    const json = await cli.run(
      ['tokens', 'create', uniqueName('ci'), '--json'],
      {
        scope: null,
      }
    );
    expect(json.exitCode, json.stderr).toBe(0);
    const { bearerToken } = JSON.parse(json.stdout) as Created;
    const reached = await container.fetch(`/v9/projects?teamId=${other.id}`, {
      headers: { authorization: `Bearer ${bearerToken}` },
    });
    expect(reached.status).toBe(200);
  });

  test('creates a project token for a project of the selected team', async ({
    login,
    cli,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('scoped') },
    });
    const name = uniqueName('ci');

    const r = await cli.run([
      'tokens',
      'create',
      name,
      '--project',
      project.id,
    ]);
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v3/user/tokens',
        query: { teamId: team.id },
        body: { name, projectId: project.id },
        status: 200,
      },
    ]);
    const [post] = r.requests.filter(req => req.method === 'POST');
    const created = jsonBody(post?.responseBody) as Created;
    expect(created.token.projectId).toBe(project.id);
    expect(r.stderr).toMatch(projectOnlyScope(project.id, team.id));
  });

  test('says a project token needs a team when a Full Account token names none', async ({
    login,
    cli,
  }) => {
    const { project } = await login({
      project: { name: uniqueName('scoped') },
    });
    const name = uniqueName('ci');

    const r = await cli.run(
      ['tokens', 'create', name, '--project', project.id],
      { scope: null }
    );
    expect(r.exitCode, r.stderr).toBe(2);
    expect(r.stderr).toContain(NEEDS_TEAM);
    expect(r.stderr).toContain(
      'vercel tokens create <NAME> --project <PROJECT_ID> --scope <TEAM>'
    );
    expect(r.stderr).not.toContain('Token created');
    expect(r.stderr).not.toContain('vercel switch');
    // The API refuses it; the CLI doesn't decide before the request.
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v3/user/tokens',
        body: { name, projectId: project.id },
        status: 400,
      },
    ]);
    const [post] = r.requests.filter(req => req.method === 'POST');
    expect(post?.query).not.toHaveProperty('teamId');
  });

  test('prints missing_scope JSON for a project token without a team under --non-interactive', async ({
    login,
    cli,
  }) => {
    const { project, token } = await login({
      project: { name: uniqueName('scoped') },
    });
    const name = uniqueName('ci');

    const r = await cli.run(
      ['tokens', 'create', name, '--project', project.id, '--non-interactive'],
      { scope: null }
    );
    expect(r.exitCode, r.stderr).toBe(2);
    const payload = JSON.parse(r.stdout) as Payload;
    expect(payload).toMatchObject({
      status: 'action_required',
      reason: 'missing_scope',
      message: NEEDS_TEAM,
    });
    expect(payload.next).toHaveLength(1);
    const command = payload.next[0]?.command ?? '';
    expect(command).toContain(`tokens create ${name} --project ${project.id}`);
    expect(command).toMatch(/ --scope <TEAM>$/);
    expect(command).not.toContain(token.secretString);
    expectApiWrites(r, [
      { method: 'POST', path: '/v3/user/tokens', status: 400 },
    ]);
  });

  test('refuses an empty --project or --scope before any request', async ({
    login,
    cli,
  }) => {
    await login();

    const project = await cli.run(['tokens', 'create', 'x', '--project', '']);
    expect(project.exitCode, project.stderr).toBe(2);
    expect(project.stderr).toContain(
      "Can't create a token with an empty --project value."
    );
    expectApiWrites(project, []);

    // The fixture's own `--scope` steps aside when the arguments name one.
    const scope = await cli.run(['tokens', 'create', 'x', '--scope', '']);
    expect(scope.exitCode, scope.stderr).toBe(2);
    expect(scope.stderr).toContain(
      "Can't create a token with an empty --scope value."
    );
    expectApiWrites(scope, []);
  });

  test('uses the team in VERCEL_ORG_ID, ahead of the linked directory', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const {
      team,
      teams: [other],
    } = await login({ teams: [{ prefix: 'other' }] });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: 'prj_linked', orgId: team.id });
    const name = uniqueName('ci');

    const r = await cli.run(['tokens', 'create', name], {
      scope: null,
      cwd,
      env: { VERCEL_ORG_ID: other.id },
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v3/user/tokens',
        query: { teamId: other.id },
        body: { name },
        status: 200,
      },
    ]);
    const [post] = r.requests.filter(req => req.method === 'POST');
    const created = jsonBody(post?.responseBody) as Created;
    expect(created.token.scopes).toEqual([
      expect.objectContaining({ type: 'team', teamId: other.id }),
    ]);
    expect(r.stderr).toContain(
      `scope: team ${other.id} (team from VERCEL_ORG_ID)`
    );
  });

  // The variable is an explicit choice: a value that is no team ID and not the
  // user's account ID fails. It never falls back to the link, and never ends
  // in a Full Account token.
  test('refuses a VERCEL_ORG_ID that names no team or account', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team } = await login();
    const cwd = tmpDir();
    writeLink(cwd, { projectId: 'prj_linked', orgId: team.id });

    const r = await cli.run(['tokens', 'create', uniqueName('ci')], {
      scope: null,
      cwd,
      env: { VERCEL_ORG_ID: team.slug },
    });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      `VERCEL_ORG_ID is set to "${team.slug}", which isn't a team ID or your account ID.`
    );
    expect(r.stderr).not.toContain('Token created');
    expectApiWrites(r, []);
  });

  test('creates a Full Account token when VERCEL_ORG_ID is the user account', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { user, team } = await login();
    const cwd = tmpDir();
    writeLink(cwd, { projectId: 'prj_linked', orgId: team.id });
    const name = uniqueName('ci');

    const r = await cli.run(['tokens', 'create', name], {
      scope: null,
      cwd,
      env: { VERCEL_ORG_ID: user.id },
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [
      { method: 'POST', path: '/v3/user/tokens', body: { name }, status: 200 },
    ]);
    const [post] = r.requests.filter(req => req.method === 'POST');
    expect(post?.query).not.toHaveProperty('teamId');
    expect(r.stderr).toContain(FULL_ACCOUNT);
    expect(r.stderr).not.toContain('linked project');
  });

  // A repeated request can create a second token that nobody sees. Testserver
  // can't fail on demand, so a fault rule answers the request.
  test('sends the create request once when the API fails', async ({
    login,
    cli,
    proxy,
  }) => {
    await login();
    proxy.fault({
      method: 'POST',
      path: '/v3/user/tokens',
      action: 'respond',
      response: {
        status: 500,
        body: {
          error: { code: 'internal_server_error', message: 'Try again' },
        },
      },
    });

    const r = await cli.run(['tokens', 'create', uniqueName('ci')]);
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).not.toContain('Token created');
    expectApiWrites(r, [
      { method: 'POST', path: '/v3/user/tokens', status: 500 },
    ]);
  });

  test('uses the team of the linked directory when no --scope is passed', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const {
      teams: [other],
    } = await login({ teams: [{ prefix: 'other' }] });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: 'prj_linked', orgId: other.id });
    const name = uniqueName('ci');

    const r = await cli.run(['tokens', 'create', name], { scope: null, cwd });
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v3/user/tokens',
        query: { teamId: other.id },
        body: { name },
        status: 200,
      },
    ]);
    const [post] = r.requests.filter(req => req.method === 'POST');
    const created = jsonBody(post?.responseBody) as Created;
    expect(created.token.scopes).toEqual([
      expect.objectContaining({ type: 'team', teamId: other.id }),
    ]);
    expect(r.stderr).toContain(
      `scope: team ${other.id} (team from the linked project)`
    );
  });

  test('uses the saved team of a stored login', async ({ login, cli }) => {
    const {
      teams: [other],
    } = await login({ teams: [{ prefix: 'other' }] });
    await saveCurrentTeam(cli, other);
    const name = uniqueName('ci');

    const r = await cli.run(['tokens', 'create', name], SAVED_TEAM);
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v3/user/tokens',
        query: { teamId: other.id },
        body: { name },
        status: 200,
      },
    ]);
    expect(r.stderr).toContain(`scope: team ${other.id}`);
    expect(r.stderr).not.toContain('linked project');
  });

  // A token that is scoped to one team selects that team in vercel/api when
  // the request names none (`storedTeamIdOf`), so the documented flow needs
  // no `--scope`: authenticate with a team-scoped token and pass `--project`.
  test('creates a project token with a team-scoped token and no --scope', async ({
    login,
    cli,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('scoped') },
    });
    const parent = await cli.run([
      'tokens',
      'create',
      uniqueName('team'),
      '--json',
    ]);
    expect(parent.exitCode, parent.stderr).toBe(0);
    const teamToken = JSON.parse(parent.stdout) as Created;
    expect(teamToken.token.scopes).toEqual([
      expect.objectContaining({ type: 'team', teamId: team.id }),
    ]);
    const name = uniqueName('ci');

    const r = await cli.run(
      ['tokens', 'create', name, '--project', project.id],
      {
        as: { secretString: teamToken.bearerToken },
        scope: null,
      }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v3/user/tokens',
        body: { name, projectId: project.id },
        status: 200,
      },
    ]);
    const [post] = r.requests.filter(req => req.method === 'POST');
    expect(post?.query).not.toHaveProperty('teamId');
    const created = jsonBody(post?.responseBody) as Created;
    expect(created.token.projectId).toBe(project.id);
    expect(created.token.scopes).toEqual([
      expect.objectContaining({ type: 'team', teamId: team.id }),
    ]);
    expect(r.stderr).toMatch(projectOnlyScope(project.id, team.id));
  });
});
