import { describe } from 'vitest';
import { uniqueName } from '../../src/names.ts';
import { expect, test } from '../../src/test.ts';
import {
  readAs,
  readTeamMembers,
  scopesOf,
  sortedMembers,
  statusAs,
} from './setup.ts';

// This package's seeder (`src/seed/seeder.ts`) against Testserver: what each
// entity-level call leaves in the container. Ported from vercel-labs/cnc
// `libs/testserver-sdk/ts/test/testserver/seed.test.ts`. It is the check that
// catches a vercel/api change to a factory the seeder relies on.
//
// The file's tests share one container, so each one names what it seeds
// with `uniqueName` and reads back only its own entities.

describe('seed', () => {
  test('seed.user builds a user whose default team is one it owns', async ({
    container,
    seed,
  }) => {
    const username = uniqueName('seeded-user');
    const user = await seed.user({ username });
    expect(user.username).toBe(username);
    expect(user['defaultTeamId']).toBe(user.defaultTeam.id);
    expect(user.defaultTeam['creatorId']).toBe(user.id);
    expect(user.defaultTeam.slug).toMatch(/^team-[0-9a-f]{8}$/);
    const token = await seed.token({ user });
    expect(
      await readTeamMembers(container, user.defaultTeam.id, token)
    ).toEqual([[user.id, 'OWNER', true]]);
  });

  test('seed.teamlessUser() builds a teamless user, whom the API reads with no default team and no teams', async ({
    container,
    seed,
  }) => {
    const user = await seed.teamlessUser();
    expect(user['defaultTeamId']).toBeUndefined();
    const token = await seed.token({ user });
    const me = await readAs(container, '/v2/user', token);
    expect(me.status).toBe(200);
    const readUser = me.body['user'] as Record<string, unknown>;
    expect(readUser['id']).toBe(user.id);
    // The seeded user has no `defaultTeamId`, which `GET /v2/user` answers as `null`.
    expect(readUser['defaultTeamId']).toBeNull();
    const teams = await readAs(container, '/v2/teams', token);
    expect(teams.status).toBe(200);
    expect(teams.body['teams']).toEqual([]);
  });

  test('seed.team makes its owner the owner and its members members, all confirmed', async ({
    container,
    seed,
  }) => {
    const owner = await seed.user();
    const member = await seed.user();
    const team = await seed.team({ owner, members: [{ user: member }] });
    expect(team['creatorId']).toBe(owner.id);
    expect(team.slug).toMatch(/^team-[0-9a-f]{8}$/);
    const token = await seed.token({ user: owner });
    expect(await readTeamMembers(container, team.id, token)).toEqual(
      sortedMembers([
        [owner.id, 'OWNER', true],
        [member.id, 'MEMBER', true],
      ])
    );
  });

  test("seed.team's members page through GET /v2/teams/:teamId/members one at a time, each once", async ({
    container,
    seed,
  }) => {
    const owner = await seed.user();
    const first = await seed.user();
    const second = await seed.user();
    const team = await seed.team({
      owner,
      members: [{ user: first }, { user: second }],
    });
    const token = await seed.token({ user: owner });

    const seen: string[] = [];
    let until: number | undefined;
    for (let page = 0; ; page++) {
      if (page >= 5) {
        throw new Error(`paging stopped after 5 pages: ${seen.join(', ')}`);
      }
      const query = `limit=1${until === undefined ? '' : `&until=${until}`}`;
      const { status, body } = await readAs(
        container,
        `/v2/teams/${team.id}/members?${query}`,
        token
      );
      expect(status, `page ${page + 1}`).toBe(200);
      const { members, pagination } = body as {
        members: { uid: string }[];
        pagination: { hasNext: boolean; next: number | null };
      };
      seen.push(...members.map(member => member.uid));
      if (!pagination.hasNext) break;
      expect(typeof pagination.next, `page ${page + 1}'s next`).toBe('number');
      until = pagination.next ?? undefined;
    }
    expect([...seen].sort()).toEqual([owner.id, first.id, second.id].sort());
  });

  test("seed.team's DEVELOPER member reads back with its role, and an access request through the request endpoint", async ({
    container,
    seed,
  }) => {
    const owner = await seed.user();
    const developer = await seed.user();
    const requester = await seed.user();
    const requestedAt = Date.now() - 60_000;
    const joinedFrom = { origin: 'github', gitUserLogin: 'storm-octocat' };
    const team = await seed.team({
      owner,
      members: [
        { user: developer, role: 'DEVELOPER' },
        { user: requester, accessRequest: { at: requestedAt, joinedFrom } },
      ],
    });
    const token = await seed.token({ user: owner });

    const members = await readAs(
      container,
      `/v2/teams/${team.id}/members`,
      token
    );
    expect(members.status).toBe(200);
    const developerRead = (
      members.body['members'] as {
        uid: string;
        role: string;
        confirmed: boolean;
      }[]
    ).find(member => member.uid === developer.id);
    expect([developerRead?.role, developerRead?.confirmed]).toEqual([
      'DEVELOPER',
      true,
    ]);

    const request = await readAs(
      container,
      `/v1/teams/${team.id}/request/${requester.id}`,
      token
    );
    expect(request.status).toBe(200);
    // The member who requested access is pending.
    expect(request.body['confirmed']).toBe(false);
    expect(request.body['accessRequestedAt']).toBe(requestedAt);
    expect(request.body['joinedFrom']).toEqual(joinedFrom);
  });

  test('seed.project builds a project owned by its team', async ({ seed }) => {
    const user = await seed.user();
    const name = uniqueName('seeded-app');
    const project = await seed.project({ team: user.defaultTeam, name });
    expect(project['accountId']).toBe(user.defaultTeam.id);
    expect(project.name).toBe(name);
  });

  test('seed.token keeps the default user scope, or has only the teams given', async ({
    seed,
  }) => {
    const user = await seed.user();
    const other = await seed.team({ owner: user });

    const userWide = await seed.token({ user });
    expect(userWide['uid']).toBe(user.id);
    // The factory's default user scope, whose origin `seed.token({ samlTeams })` repeats when it sends scopes.
    expect(
      scopesOf(userWide).map(scope => [scope['type'], scope['origin']])
    ).toEqual([['user', 'email']]);

    const scoped = await seed.token({ user, teams: [other] });
    expect(
      scopesOf(scoped).map(scope => [scope['type'], scope['teamId']])
    ).toEqual([['team', other.id]]);
  });

  test('a project-only seed.token reaches its project and not the user, where an account-scoped one reaches both', async ({
    container,
    seed,
  }) => {
    const login = await seed.login({ project: true });
    const projectOnly = await seed.token({
      user: login.user,
      team: login.team,
      project: login.project,
      projectScope: 'project-only',
    });
    const account = await seed.token({
      user: login.user,
      team: login.team,
      project: login.project,
    });
    expect(projectOnly['projectId']).toBe(login.project.id);
    expect(projectOnly['projectScope']).toBe('project-only');
    expect(account['projectId']).toBe(login.project.id);

    const projectPath = `/v9/projects/${login.project.id}?teamId=${login.team.id}`;
    // A project-only token is denied the user, and reaches its project.
    expect(await statusAs(container, '/v2/user', projectOnly)).toBe(404);
    expect(await statusAs(container, projectPath, projectOnly)).toBe(200);
    // An account-scoped token reaches the user.
    expect(await statusAs(container, '/v2/user', account)).toBe(200);
  });

  test("seed.team({ saml: true }) seeds a SAML-enforced team that a user scope can't reach and a team scope can", async ({
    container,
    seed,
  }) => {
    const owner = await seed.user();
    const team = await seed.team({ owner, saml: true });
    const saml = team['saml'] as
      | { enforced?: unknown; connection?: Record<string, unknown> }
      | undefined;
    expect(saml?.enforced).toBe(true);
    expect(saml?.connection?.['type']).toBe('OktaSAML');
    expect(saml?.connection?.['state']).toBe('active');
    expect(String(saml?.connection?.['id'])).toMatch(/^scim_[0-9a-f]{24}$/);

    const userScoped = await seed.token({ user: owner });
    const samlScoped = await seed.token({ user: owner, samlTeams: [team] });
    const teamPath = (id: string) => `/v2/teams/${id}`;
    expect(
      await statusAs(container, teamPath(owner.defaultTeam.id), userScoped)
    ).toBe(200);
    expect(await statusAs(container, teamPath(team.id), userScoped)).toBe(403);
    expect(await statusAs(container, teamPath(team.id), samlScoped)).toBe(200);
  });

  test("seed.team's env var policies are on the team GET /v2/teams/:teamId reads", async ({
    container,
    seed,
  }) => {
    const owner = await seed.user();
    const team = await seed.team({
      owner,
      sensitiveEnvironmentVariablePolicy: 'on',
      disjunctiveProductionSecretPolicy: 'on',
    });
    const token = await seed.token({ user: owner });
    const read = await readAs(container, `/v2/teams/${team.id}`, token);
    expect(read.status).toBe(200);
    expect(read.body['sensitiveEnvironmentVariablePolicy']).toBe('on');
    expect(read.body['disjunctiveProductionSecretPolicy']).toBe('on');
  });

  test("seed.login's team env var policies are on its default team GET /v2/teams/:teamId reads", async ({
    container,
    seed,
  }) => {
    const login = await seed.login({
      team: {
        sensitiveEnvironmentVariablePolicy: 'on',
        disjunctiveProductionSecretPolicy: 'on',
      },
    });
    const read = await readAs(
      container,
      `/v2/teams/${login.team.id}`,
      login.token
    );
    expect(read.status).toBe(200);
    expect(read.body['sensitiveEnvironmentVariablePolicy']).toBe('on');
    expect(read.body['disjunctiveProductionSecretPolicy']).toBe('on');
  });

  test('seed.user and seed.team seed Pro teams named for their slugs, and take a slug', async ({
    seed,
  }) => {
    const slug = uniqueName('own');
    const user = await seed.user({ team: { slug } });
    const team = await seed.team({ owner: user });
    for (const each of [user.defaultTeam, team]) {
      expect(each.name).toBe(each.slug);
      expect(each['billing']).toEqual({ plan: 'pro', period: 'monthly' });
    }
    expect(user.defaultTeam.slug).toBe(slug);
  });

  test('a seed.login token reaches its default team, and a SAML-enforced extra team only with its samlScope', async ({
    container,
    seed,
  }) => {
    const login = await seed.login({
      project: { name: uniqueName('login-app') },
      teams: [
        { prefix: 'sso', saml: true, samlScope: true },
        { prefix: 'locked', saml: true },
        { prefix: 'plain' },
      ],
    });
    const [sso, locked, plain] = login.teams;
    expect(login.token['uid']).toBe(login.user.id);
    expect(login.token['teamId']).toBe(login.team.id);
    expect(login.project['accountId']).toBe(login.team.id);
    expect(sso.slug).toMatch(/^sso-[0-9a-f]{8}$/);

    const status = (teamId: string) =>
      statusAs(container, `/v2/teams/${teamId}`, login.token);
    // The default team and an extra team without SAML, through the user scope.
    expect(await status(login.team.id)).toBe(200);
    expect(await status(plain.id)).toBe(200);
    // The SAML-enforced team, through its SAML scope, and one without.
    expect(await status(sso.id)).toBe(200);
    expect(await status(locked.id)).toBe(403);

    const userLogin = await seed.login({
      token: 'user',
      teams: [{ saml: true, samlScope: true }],
    });
    expect(userLogin.token['teamId']).toBeNull();
    const [userSso] = userLogin.teams;
    const userStatus = (teamId: string) =>
      statusAs(container, `/v2/teams/${teamId}`, userLogin.token);
    expect(await userStatus(userLogin.team.id)).toBe(200);
    expect(await userStatus(userSso.id)).toBe(200);
  });

  test("seed.login takes the default team's slug and the project's fields", async ({
    seed,
  }) => {
    const slug = uniqueName('login');
    const name = uniqueName('login-git-app');
    const login = await seed.login({
      team: { slug },
      project: {
        name,
        framework: 'nextjs',
        buildCommand: 'next build',
        rootDirectory: 'apps/site',
        git: { org: 'storm-org', repo: name },
      },
    });
    expect(login.team.slug).toBe(slug);
    expect(login.team.name).toBe(slug);
    expect(login.user['defaultTeamId']).toBe(login.team.id);
    expect(login.project['accountId']).toBe(login.team.id);
    expect([
      login.project.name,
      login.project['framework'],
      login.project['buildCommand'],
      login.project['rootDirectory'],
    ]).toEqual([name, 'nextjs', 'next build', 'apps/site']);
    const link = login.project['link'] as Record<string, unknown> | undefined;
    expect([link?.['type'], link?.['org'], link?.['repo']]).toEqual([
      'github',
      'storm-org',
      name,
    ]);
    expect(Number.isInteger(link?.['repoId'])).toBe(true);
  });

  test("a seeded user's sysToken is a token secret container.redact replaces", async ({
    container,
    seed,
  }) => {
    const before = container.factoryCalls.length;
    await seed.user();
    const userCall = container.factoryCalls
      .slice(before)
      .find(call => call.path === 'users');
    if (userCall === undefined || !userCall.outcome.ok) {
      throw new Error('the users factory call did not succeed');
    }
    const sysToken = (userCall.outcome.response as { sysToken?: unknown })
      .sysToken;
    expect(typeof sysToken).toBe('string');

    const redacted = container.redact(
      JSON.stringify(userCall.outcome.response)
    );
    // Compare as booleans so a failing matcher never prints the token.
    expect(/"sysToken":"<token>"/.test(redacted)).toBe(true);
    expect(redacted.includes(String(sysToken))).toBe(false);
    expect(container.redact(String(sysToken)) === '<token>').toBe(true);
  });
});
