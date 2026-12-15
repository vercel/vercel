import type { FactoryOptions } from '#storm/testserver-sdk';
import { describe, expect, expectTypeOf, test } from 'vitest';
import { createFactories } from './factories.ts';
import {
  type SeededTeam,
  type SeededTeamlessUser,
  type SeededUser,
  type Seeder,
  seeder,
} from './seeder.ts';

// The seeder over the factory client of a stub container: the factory calls
// each seed call sends.
// Ported from vercel-labs/cnc `libs/testserver-sdk/ts/test/unit/seed.test.ts`,
// whose fake container storm doesn't ship. `test/seed/` checks the same calls
// against Testserver.

/** The seeder's clock in these tests. */
const NOW = 1_700_000_000_000;

function record(data: unknown): Record<string, unknown> {
  return typeof data === 'object' && data !== null ? { ...data } : {};
}

/**
 * Factories that answer with what they were sent, filled out the way
 * Testserver's defaults would. `teams` stores the members it is sent but
 * answers without them, as Testserver does since vercel/api #107539.
 */
function echoingFactories(): Record<string, (data: unknown) => unknown> {
  let ids = 0;
  const nextId = (prefix: string): string => `${prefix}${++ids}`;
  return {
    users: data => ({
      id: nextId('u'),
      type: 'user',
      username: 'generated',
      name: 'Generated',
      email: 'generated@example.com',
      ...record(data),
    }),
    teams: data => {
      const { members: _stored, ...sent } = record(data);
      return {
        id: nextId('team_'),
        type: 'team',
        slug: 'generated',
        name: 'Generated',
        creatorId: 'u0',
        ...sent,
      };
    },
    projects: data => ({
      id: nextId('prj_'),
      name: 'generated',
      accountId: 'u0',
      ...record(data),
    }),
    'tokens/tokens': data => {
      const sent = record(data);
      return {
        id: nextId('tk'),
        type: 'token',
        teamId: null,
        secretString: 's'.repeat(24),
        scopes: sent['scopes'] ?? [
          { type: 'user', origin: 'email', createdAt: 1 },
        ],
        ...sent,
      };
    },
    'oauth2/apps': data => ({ ...record(data) }),
    'oauth2/dpopTokens': () => ({
      accessToken: 'bound-access-token',
      // What the token factory answers besides: `seed.dpopToken` drops it.
      tokenType: 'DPoP',
      expiresAt: 1_700_003_600,
    }),
  };
}

interface Built {
  readonly path: string;
  readonly data: unknown;
  readonly options?: FactoryOptions;
}

/** A seeder over a stub container, and the calls it sent. */
function seeding(): { seed: Seeder; built: () => readonly Built[] } {
  const factories = echoingFactories();
  const calls: Built[] = [];
  const container = {
    async buildUntyped(path: string, data: unknown, options?: FactoryOptions) {
      calls.push(
        options === undefined ? { path, data } : { path, data, options }
      );
      const factory = factories[path];
      if (factory === undefined) throw new Error(`no factory ${path}`);
      return factory(data);
    },
  };
  return {
    seed: seeder(createFactories(container), { now: () => NOW }),
    built: () => calls,
  };
}

const pro = { plan: 'pro', period: 'monthly' };
const owner = (uid: string, at = NOW) => ({
  uid,
  role: 'OWNER',
  confirmed: true,
  created: at,
  createdAt: at,
});

describe('seed.user and seed.teamlessUser', () => {
  test('a seeded user is built before its default team, which it names and owns', async () => {
    const { seed, built } = seeding();
    const user = await seed.user({ username: 'who' });

    expect(built().map(call => call.path)).toEqual(['users', 'teams']);
    const [userCall, teamCall] = built();
    const teamId = record(userCall?.data)['defaultTeamId'];
    expect(String(teamId)).toMatch(/^team_[0-9a-f]{24}$/);
    expect(userCall?.data).toEqual({ username: 'who', defaultTeamId: teamId });
    const teamData = record(teamCall?.data);
    expect(teamData['id']).toBe(teamId);
    expect(String(teamData['slug'])).toMatch(/^team-[0-9a-f]{8}$/);
    expect(teamData['name']).toBe(teamData['slug']);
    expect(teamData['creatorId']).toBe(user.id);
    expect(teamData['members']).toEqual([owner(user.id)]);
    expect(teamData['billing']).toEqual(pro);

    expect(user.username).toBe('who');
    expect(user['defaultTeamId']).toBe(teamId);
    expect(user.defaultTeam.id).toBe(teamId);
  });

  test('a teamless user is the user alone, with no defaultTeamId and no team built', async () => {
    const { seed, built } = seeding();
    const user = await seed.teamlessUser({ username: 'loner' });
    expect(built()).toEqual([{ path: 'users', data: { username: 'loner' } }]);
    expect(user.username).toBe('loner');
    expect(user['defaultTeamId']).toBeUndefined();
    expect('defaultTeam' in user).toBe(false);
    expectTypeOf<SeededTeamlessUser>().not.toMatchTypeOf<SeededUser>();
  });

  test('a seeded user sends only the fields given, besides its default team', async () => {
    const { seed, built } = seeding();
    await seed.user();
    expect(Object.keys(record(built()[0]?.data))).toEqual(['defaultTeamId']);
  });

  test("a user's default team and a team take the slug given, and are named for it", async () => {
    const { seed, built } = seeding();
    const user = await seed.user({ username: 'acme', team: { slug: 'acme' } });
    expect(user.defaultTeam.slug).toBe('acme');
    expect(user.defaultTeam.name).toBe('acme');
    const team = await seed.team({ owner: user, slug: 'acme-2' });
    expect([record(built().at(-1)?.data)['slug'], team.name]).toEqual([
      'acme-2',
      'acme-2',
    ]);

    await seed.user({ team: {} });
    expect(String(record(built().at(-1)?.data)['slug'])).toMatch(
      /^team-[0-9a-f]{8}$/
    );
  });

  test("seed.user and seed.login set their team's env var policies on the default team only when given", async () => {
    const { seed, built } = seeding();
    const user = await seed.user({
      team: { slug: 'acme', sensitiveEnvironmentVariablePolicy: 'on' },
    });
    const sent = record(built().at(-1)?.data);
    expect(sent['slug']).toBe('acme');
    expect(sent['sensitiveEnvironmentVariablePolicy']).toBe('on');
    expect('disjunctiveProductionSecretPolicy' in sent).toBe(false);
    expect(user.defaultTeam['sensitiveEnvironmentVariablePolicy']).toBe('on');

    const login = await seed.login({
      team: {
        sensitiveEnvironmentVariablePolicy: 'on',
        disjunctiveProductionSecretPolicy: 'on',
      },
    });
    const loginTeam = record(
      built().find(
        call =>
          call.path === 'teams' && record(call.data)['id'] === login.team.id
      )?.data
    );
    expect(loginTeam['sensitiveEnvironmentVariablePolicy']).toBe('on');
    expect(loginTeam['disjunctiveProductionSecretPolicy']).toBe('on');

    await seed.user();
    const neither = record(built().at(-1)?.data);
    expect('sensitiveEnvironmentVariablePolicy' in neither).toBe(false);
    expect('disjunctiveProductionSecretPolicy' in neither).toBe(false);
  });
});

describe('seed.team', () => {
  test('a seeded team has its owner as owner and each member as member, all confirmed, joined in order', async () => {
    const { seed, built } = seeding();
    const first = await seed.user();
    const member = await seed.user();
    const second = await seed.user();
    const team = await seed.team({
      owner: first,
      members: [{ user: member }, { user: second }],
    });

    const teamData = record(built().at(-1)?.data);
    expect(Object.keys(teamData).sort()).toEqual([
      'billing',
      'creatorId',
      'members',
      'name',
      'slug',
    ]);
    expect(teamData['creatorId']).toBe(first.id);
    expect(String(teamData['slug'])).toMatch(/^team-[0-9a-f]{8}$/);
    expect(teamData['name']).toBe(teamData['slug']);
    expect(teamData['billing']).toEqual(pro);
    // Each member joined at its own time, in the order given, after the owner at the seeder's clock.
    expect(teamData['members']).toEqual([
      owner(first.id),
      {
        uid: member.id,
        role: 'MEMBER',
        confirmed: true,
        created: NOW + 1,
        createdAt: NOW + 1,
      },
      {
        uid: second.id,
        role: 'MEMBER',
        confirmed: true,
        created: NOW + 2,
        createdAt: NOW + 2,
      },
    ]);
    // The response has no members.
    expect(team['members']).toBeUndefined();
  });

  test("a seeded team's members take a role, pending, and an access request, which implies pending", async () => {
    const { seed, built } = seeding();
    const teamOwner = await seed.user();
    const developer = await seed.user();
    const pending = await seed.user();
    const requester = await seed.user();
    const invitedRequester = await seed.user();
    const joinedFrom = { origin: 'github', gitUserLogin: 'octocat' };
    await seed.team({
      owner: teamOwner,
      members: [
        { user: developer, role: 'DEVELOPER' },
        { user: pending, confirmed: false },
        { user: requester, accessRequest: { at: 42, joinedFrom } },
        {
          user: invitedRequester,
          role: 'VIEWER',
          confirmed: false,
          accessRequest: { at: 43, joinedFrom },
        },
      ],
    });
    expect(record(built().at(-1)?.data)['members']).toEqual([
      owner(teamOwner.id),
      {
        uid: developer.id,
        role: 'DEVELOPER',
        confirmed: true,
        created: NOW + 1,
        createdAt: NOW + 1,
      },
      {
        uid: pending.id,
        role: 'MEMBER',
        confirmed: false,
        created: NOW + 2,
        createdAt: NOW + 2,
      },
      {
        uid: requester.id,
        role: 'MEMBER',
        confirmed: false,
        created: NOW + 3,
        createdAt: NOW + 3,
        accessRequestedAt: 42,
        joinedFrom,
      },
      {
        uid: invitedRequester.id,
        role: 'VIEWER',
        confirmed: false,
        created: NOW + 4,
        createdAt: NOW + 4,
        accessRequestedAt: 43,
        joinedFrom,
      },
    ]);
  });

  test('a member with an access request and confirmed: true is a TypeError, and nothing is seeded', async () => {
    const { seed, built } = seeding();
    const teamOwner = await seed.user();
    const member = await seed.user();
    const before = built().length;
    expect(() =>
      seed.team({
        owner: teamOwner,
        members: [
          { user: member },
          {
            user: member,
            confirmed: true,
            accessRequest: { at: 1, joinedFrom: { origin: 'github' } },
          },
        ],
      })
    ).toThrow(
      new TypeError(
        'seed.team: members[1] has an access request, so it is pending; leave out confirmed: true'
      )
    );
    expect(built().length).toBe(before);
  });

  test("a SAML-enforced team has an active Okta connection, connected at the seeder's clock", async () => {
    const { seed, built } = seeding();
    const teamOwner = await seed.user();
    const team = await seed.team({ owner: teamOwner, saml: true });

    const saml = record(built().at(-1)?.data)['saml'];
    const connectionId = String(record(record(saml)['connection'])['id']);
    expect(connectionId).toMatch(/^scim_[0-9a-f]{24}$/);
    expect(saml).toEqual({
      enforced: true,
      connection: {
        id: connectionId,
        type: 'OktaSAML',
        state: 'active',
        connectedAt: NOW,
      },
    });
    expect(team['saml']).toEqual(saml);

    await seed.team({ owner: teamOwner, saml: false });
    expect('saml' in record(built().at(-1)?.data)).toBe(false);
  });

  test('seed.team passes its env var policies on only when given', async () => {
    const { seed, built } = seeding();
    const teamOwner = await seed.user();
    await seed.team({
      owner: teamOwner,
      sensitiveEnvironmentVariablePolicy: 'on',
      disjunctiveProductionSecretPolicy: 'default',
    });
    const sent = record(built().at(-1)?.data);
    expect(sent['sensitiveEnvironmentVariablePolicy']).toBe('on');
    expect(sent['disjunctiveProductionSecretPolicy']).toBe('default');

    await seed.team({
      owner: teamOwner,
      disjunctiveProductionSecretPolicy: 'off',
    });
    const only = record(built().at(-1)?.data);
    expect('sensitiveEnvironmentVariablePolicy' in only).toBe(false);
    expect(only['disjunctiveProductionSecretPolicy']).toBe('off');
  });

  test('seed.team refuses an env var policy other than default, on or off, seeding nothing', async () => {
    const { seed, built } = seeding();
    const teamOwner = await seed.user();
    const before = built().length;
    await expect(
      seed.team({
        owner: teamOwner,
        disjunctiveProductionSecretPolicy: 'yes' as never,
      })
    ).rejects.toMatchObject({
      name: 'FactoryInputError',
      message: expect.stringMatching(/disjunctiveProductionSecretPolicy/),
    });
    expect(built().length).toBe(before);
  });
});

describe('seed.project', () => {
  test('a seeded project is owned by its team, and sends only the fields given', async () => {
    const { seed, built } = seeding();
    const user = await seed.user();
    const project = await seed.project({ team: user.defaultTeam, name: 'web' });
    expect(built().at(-1)).toEqual({
      path: 'projects',
      data: { accountId: user.defaultTeam.id, name: 'web' },
    });
    expect(project['accountId']).toBe(user.defaultTeam.id);

    await seed.project({ team: user.defaultTeam });
    expect(built().at(-1)?.data).toEqual({ accountId: user.defaultTeam.id });
  });

  test('a seeded project sends the fields given, and links a GitHub repository from git', async () => {
    const { seed, built } = seeding();
    const user = await seed.user();
    const link = { type: 'github', org: 'acme', repo: 'web', repoId: 42 };
    const project = await seed.project({
      team: user.defaultTeam,
      name: 'web',
      framework: null,
      buildCommand: 'pnpm build',
      rootDirectory: 'apps/web',
      git: { org: 'acme', repo: 'web', repoId: 42 },
    });
    expect(built().at(-1)?.data).toEqual({
      accountId: user.defaultTeam.id,
      name: 'web',
      framework: null,
      buildCommand: 'pnpm build',
      rootDirectory: 'apps/web',
      link,
    });
    expect(project['link']).toEqual(link);
  });

  test("a seeded project's git link draws a random positive integer repoId when none is given", async () => {
    const { seed, built } = seeding();
    const user = await seed.user();
    await seed.project({
      team: user.defaultTeam,
      git: { org: 'acme', repo: 'web' },
    });
    const link = record(record(built().at(-1)?.data)['link']);
    expect(Object.keys(link)).toEqual(['type', 'org', 'repo', 'repoId']);
    const repoId = link['repoId'];
    expect(
      typeof repoId === 'number' && Number.isInteger(repoId) && repoId > 0,
      `repoId ${String(repoId)}`
    ).toBe(true);
  });
});

describe('seed.token', () => {
  test('a seeded token keeps the default user scope unless teams are given, then has only their scopes', async () => {
    const { seed, built } = seeding();
    const user = await seed.user();
    const other = await seed.team({ owner: user });

    await seed.token({ user });
    expect(built().at(-1)).toEqual({
      path: 'tokens/tokens',
      data: { uid: user.id },
    });

    const scoped = await seed.token({ user, teams: [user.defaultTeam, other] });
    expect(built().at(-1)?.data).toEqual({
      uid: user.id,
      scopes: [
        {
          type: 'team',
          teamId: user.defaultTeam.id,
          origin: 'manual',
          createdAt: NOW,
        },
        { type: 'team', teamId: other.id, origin: 'manual', createdAt: NOW },
      ],
    });
    expect(scoped.secretString.length).toBe(24);
  });

  test("a token's team sets its teamId and keeps the default user scope", async () => {
    const { seed, built } = seeding();
    const user = await seed.user();
    await seed.token({ user, team: user.defaultTeam });
    expect(built().at(-1)?.data).toEqual({
      uid: user.id,
      teamId: user.defaultTeam.id,
    });
  });

  test("a token's samlTeams add a SAML scope for each after the user scope", async () => {
    const { seed, built } = seeding();
    const user = await seed.user();
    const sso = await seed.team({ owner: user, saml: true });
    const other = await seed.team({ owner: user, saml: true });

    await seed.token({ user, samlTeams: [sso, other] });
    expect(built().at(-1)?.data).toEqual({
      uid: user.id,
      scopes: [
        { type: 'user', origin: 'email', createdAt: NOW },
        { type: 'team', teamId: sso.id, origin: 'saml', createdAt: NOW },
        { type: 'team', teamId: other.id, origin: 'saml', createdAt: NOW },
      ],
    });

    await seed.token({ user, samlTeams: [] });
    expect(built().at(-1)?.data).toEqual({ uid: user.id });
  });

  test('a project-scoped token names its project, and sends projectScope only when given', async () => {
    const { seed, built } = seeding();
    const login = await seed.login({ project: true });

    await seed.token({
      user: login.user,
      team: login.team,
      project: login.project,
      projectScope: 'project-only',
    });
    expect(built().at(-1)?.data).toEqual({
      uid: login.user.id,
      teamId: login.team.id,
      projectId: login.project.id,
      projectScope: 'project-only',
    });

    await seed.token({ user: login.user, project: login.project });
    expect(built().at(-1)?.data).toEqual({
      uid: login.user.id,
      projectId: login.project.id,
    });
  });

  test('a token given both teams and samlTeams is a TypeError, and nothing is seeded', async () => {
    const { seed, built } = seeding();
    const user = await seed.user();
    const before = built().length;
    expect(() =>
      seed.token({
        user,
        teams: [user.defaultTeam],
        samlTeams: [user.defaultTeam],
      })
    ).toThrow(
      new TypeError(
        'seed.token: teams replaces the user scope and samlTeams adds to it; pass one, not both'
      )
    );
    expect(() => seed.token({ user, teams: [], samlTeams: [] })).toThrow(
      TypeError
    );
    expect(built().length).toBe(before);
  });

  test('a token given projectScope without project is a TypeError, and nothing is seeded', async () => {
    const { seed, built } = seeding();
    const user = await seed.user();
    const before = built().length;
    expect(() => seed.token({ user, projectScope: 'account' })).toThrow(
      new TypeError(
        'seed.token: projectScope needs project, the project the token is scoped to'
      )
    );
    expect(built().length).toBe(before);
  });
});

describe('seed.dpopToken', () => {
  test("seeds the Vercel CLI's app under its own owner, then a token bound to the public key", async () => {
    const { seed, built } = seeding();
    const user = await seed.user();
    const sentBefore = built().length;
    // A private key, as `login.dpop(...)` passes it: only `x` and `y` are sent.
    const key = { x: 'key-x', y: 'key-y', d: 'key-d' };

    const token = await seed.dpopToken({ user, key });
    const sent = built().slice(sentBefore);
    // The app's owner: a user and team seeded only for the app.
    expect(sent.map(call => call.path)).toEqual([
      'users',
      'teams',
      'oauth2/apps',
      'oauth2/dpopTokens',
    ]);
    const ownerTeam = record(sent[1]?.data);
    expect(ownerTeam['slug']).toMatch(/^cli-app-[0-9a-f]{8}$/);
    expect(ownerTeam['creatorId']).not.toBe(user.id);
    expect(sent.slice(2)).toEqual([
      {
        path: 'oauth2/apps',
        data: {
          id: 'cl_HYyOPBNtFMfHhaUn9L4QPfTZz6TP47bp',
          teamId: ownerTeam['id'],
          slug: 'vercel-cli',
          name: 'Vercel CLI',
          scopes: ['openid', 'offline_access'],
          clientAuthenticationMethods: { none: true },
          grantTypes: { device_code: true, refresh_token: true },
        },
      },
      {
        path: 'oauth2/dpopTokens',
        // No `refreshToken`: a refresh would reach production.
        data: {
          userId: user.id,
          jwk: { kty: 'EC', crv: 'P-256', x: 'key-x', y: 'key-y' },
        },
      },
    ]);
    expect(token).toEqual({
      token: 'bound-access-token',
      expiresAt: 1_700_003_600,
    });
  });
});

describe('seed.login', () => {
  test('a login is a user, its default team and a team token, built through the other calls', async () => {
    const { seed, built } = seeding();
    const login = await seed.login();

    expect(built().map(call => call.path)).toEqual([
      'users',
      'teams',
      'tokens/tokens',
    ]);
    expect(login.team).toBe(login.user.defaultTeam);
    expect(login.teams).toEqual([]);
    expect('project' in login).toBe(false);
    expect(built().at(-1)?.data).toEqual({
      uid: login.user.id,
      teamId: login.team.id,
    });
  });

  test("a user login's token has no teamId", async () => {
    const { seed, built } = seeding();
    const login = await seed.login({ token: 'user' });
    expect(built().at(-1)?.data).toEqual({ uid: login.user.id });
  });

  test("a login's project takes the fields seed.project takes, owned by the default team", async () => {
    const { seed, built } = seeding();
    const login = await seed.login({
      project: {
        name: 'web',
        framework: 'nextjs',
        rootDirectory: 'apps/web',
        git: { org: 'acme', repo: 'web', repoId: 7 },
      },
    });
    expect(built().find(call => call.path === 'projects')?.data).toEqual({
      name: 'web',
      framework: 'nextjs',
      rootDirectory: 'apps/web',
      link: { type: 'github', org: 'acme', repo: 'web', repoId: 7 },
      accountId: login.team.id,
    });
    expect(login.project['accountId']).toBe(login.team.id);
  });

  test("a login's extra teams are Pro teams the user owns, one per entry in order, with SAML scopes as asked", async () => {
    const { seed, built } = seeding();
    const login = await seed.login({
      project: true,
      teams: [
        { prefix: 'sso', saml: true, samlScope: true },
        { saml: true },
        {},
      ],
    });

    const [sso, locked, plain] = login.teams;
    expectTypeOf(login.teams).toEqualTypeOf<
      readonly [SeededTeam, SeededTeam, SeededTeam]
    >();
    expect(sso.slug).toMatch(/^sso-[0-9a-f]{8}$/);
    expect(sso.name).toBe(sso.slug);
    expect(locked.slug).toMatch(/^team-[0-9a-f]{8}$/);
    expect(plain.slug).toMatch(/^team-[0-9a-f]{8}$/);
    for (const team of login.teams) {
      expect(team['creatorId']).toBe(login.user.id);
      expect(team['billing']).toEqual(pro);
    }
    const extra = built().slice(2, 5);
    for (const call of extra) {
      expect(record(call.data)['members']).toEqual([owner(login.user.id)]);
    }
    expect(
      extra.map(
        call =>
          (record(call.data)['saml'] as { enforced?: unknown } | undefined)
            ?.enforced
      )
    ).toEqual([true, true, undefined]);

    expect(built().map(call => call.path)).toEqual([
      'users',
      'teams',
      'teams',
      'teams',
      'teams',
      'projects',
      'tokens/tokens',
    ]);
    expect(built().at(-1)?.data).toEqual({
      uid: login.user.id,
      teamId: login.team.id,
      scopes: [
        { type: 'user', origin: 'email', createdAt: NOW },
        { type: 'team', teamId: sso.id, origin: 'saml', createdAt: NOW },
      ],
    });
  });

  test('samlScope without saml: true is a TypeError, and nothing is seeded', async () => {
    const { seed, built } = seeding();
    await expect(
      seed.login({ teams: [{ saml: true }, { samlScope: true }] })
    ).rejects.toThrow(
      new TypeError(
        'seed.login: teams[1] asks for samlScope without saml: true'
      )
    );
    await expect(
      seed.login({ teams: [{ saml: false, samlScope: true }] })
    ).rejects.toThrow(TypeError);
    expect(built()).toEqual([]);
  });
});
