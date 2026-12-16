import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { TestserverCallError } from '#storm/testserver-sdk';
import { describe } from 'vitest';
import { uniqueName } from '../../src/names.ts';
import { VERCEL_CLI_CLIENT_ID } from '../../src/seed/seeder.ts';
import { expect, test } from '../../src/test.ts';
import { readAs, readTeamMembers, scopesOf } from './setup.ts';

// This package's `users`, `teams`, `projects`, `tokens/tokens`, `oauth2/apps`,
// `oauth2/dpopTokens` and `vercelCi/invocations` definitions (`src/seed/definitions.ts`), through the `factories` client
// (`src/seed/factories.ts`), against Testserver: one contract test
// per definition, the `teams` options, and what Testserver does with seed
// data that names something it never seeded. Ported from vercel-labs/cnc
// `libs/testserver-sdk/ts/test/testserver/teams-and-projects.test.ts`. They
// seed with direct `factories` calls because they test the definitions.
//
// The file's tests share one container, so ids and names they choose are
// unique per run.

/** A user id, in the factory's 24-character shape, that no test seeds. */
const UNSEEDED_USER_ID = 'stormnosuchuser00000';

/** A team id no test seeds. */
const UNSEEDED_TEAM_ID = 'team_stormnosuchteam0';

function hex(bytes: number): string {
  return randomBytes(bytes).toString('hex');
}

describe('factories', () => {
  test('users builds a user from no input, and keeps an id and default team passed to it', async ({
    factories,
  }) => {
    const generated = await factories.users.build();
    expect(generated.id).not.toBe('');
    expect(generated['defaultTeamId']).toBeUndefined();

    const id = `stormexplicit${hex(5)}0`;
    const defaultTeamId = `team_stormexplicit${hex(3)}`;
    const explicit = await factories.users.build({
      id,
      defaultTeamId,
    });
    expect(explicit.id).toBe(id);
    expect(explicit['defaultTeamId']).toBe(defaultTeamId);
  });

  test("teams makes its creator the team's one confirmed owner by default", async ({
    container,
    factories,
  }) => {
    const user = await factories.users.build({});
    const team = await factories.teams.build({
      creatorId: user.id,
    });
    expect(team['creatorId']).toBe(user.id);
    // The factory stores the members but answers without them (vercel/api #107539).
    expect(team['members']).toBeUndefined();
    const token = await factories.tokens.tokens.build({
      uid: user.id,
    });
    expect(await readTeamMembers(container, team.id, token)).toEqual([
      [user.id, 'OWNER', true],
    ]);
  });

  test('teams keeps billing with no plan, which GET /v2/teams lists with plan null', async ({
    container,
    factories,
  }) => {
    const user = await factories.users.build({});
    const team = await factories.teams.build({
      creatorId: user.id,
      members: [{ uid: user.id, role: 'OWNER', confirmed: true }],
      billing: { plan: null, period: null },
    });
    expect(team['billing']).toEqual({ plan: null, period: null });
    const token = await factories.tokens.tokens.build({
      uid: user.id,
    });

    const read = await readAs(container, '/v2/teams', token);
    expect(read.status).toBe(200);
    const teams = read.body['teams'] as {
      id: string;
      billing?: { plan?: unknown };
    }[];
    const listed = teams.find(each => each.id === team.id);
    expect(listed, 'GET /v2/teams lists the team').toBeDefined();
    expect(listed?.billing?.plan).toBeNull();
  });

  test("teams keeps billing's invoice recipient", async ({ factories }) => {
    const user = await factories.users.build({});
    const billing = {
      plan: 'pro',
      period: 'monthly',
      email: 'invoices@storm.example',
    } as const;
    const team = await factories.teams.build({
      creatorId: user.id,
      billing,
    });
    expect(team['billing']).toEqual(billing);
  });

  test('projects builds a project owned by the account passed to it', async ({
    factories,
  }) => {
    const user = await factories.users.build({});
    const team = await factories.teams.build({
      creatorId: user.id,
    });
    const project = await factories.projects.build({
      accountId: team.id,
    });
    expect(project['accountId']).toBe(team.id);
    expect(project.id).not.toBe('');
    expect(project.name).not.toBe('');
  });

  test('projects keeps a framework, build command, root directory and GitHub link, and the API reads them back', async ({
    container,
    factories,
  }) => {
    const user = await factories.users.build({});
    const team = await factories.teams.build({
      creatorId: user.id,
    });
    const token = await factories.tokens.tokens.build({
      uid: user.id,
    });
    const link = {
      type: 'github',
      org: 'storm-org',
      repo: uniqueName('storm-repo'),
      repoId: 4242,
    } as const;
    const project = await factories.projects.build({
      accountId: team.id,
      framework: null,
      buildCommand: 'pnpm run build:web',
      rootDirectory: 'apps/web',
      link,
    });

    const read = await readAs(
      container,
      `/v9/projects/${project.id}?teamId=${team.id}`,
      token
    );
    expect(read.status).toBe(200);
    expect([
      read.body['id'],
      read.body['framework'],
      read.body['buildCommand'],
      read.body['rootDirectory'],
    ]).toEqual([project.id, null, 'pnpm run build:web', 'apps/web']);
    const readLink = read.body['link'] as Record<string, unknown> | undefined;
    expect([readLink?.['type'], readLink?.['org'], readLink?.['repo']]).toEqual(
      ['github', link.org, link.repo]
    );
  });

  test('tokens builds a user-wide token by default, and keeps the scopes passed to it', async ({
    factories,
  }) => {
    const user = await factories.users.build({});
    const team = await factories.teams.build({
      creatorId: user.id,
    });
    const userWide = await factories.tokens.tokens.build({
      uid: user.id,
    });
    expect(userWide['teamId']).toBeNull();
    expect(scopesOf(userWide).map(scope => scope['type'])).toEqual(['user']);

    const createdAt = Date.now();
    const scoped = await factories.tokens.tokens.build({
      uid: user.id,
      scopes: [
        { type: 'user', origin: 'email', createdAt },
        { type: 'team', teamId: team.id, origin: 'saml', createdAt },
      ],
    });
    expect(
      scopesOf(scoped).map(scope => [scope['type'], scope['teamId']])
    ).toEqual([
      ['user', undefined],
      ['team', team.id],
    ]);
  });

  test('a team naming a member that was never seeded fails with HTTP 500, naming the missing record', async ({
    container,
    factories,
  }) => {
    const before = container.factoryCalls.length;
    const user = await factories.users.build({});
    const error = await factories.teams
      .build({
        creatorId: user.id,
        members: [
          { uid: user.id, role: 'OWNER', confirmed: true },
          { uid: UNSEEDED_USER_ID, role: 'MEMBER', confirmed: true },
        ],
      })
      .then(
        () => undefined,
        (caught: unknown) => caught
      );
    if (!(error instanceof TestserverCallError)) {
      throw new Error(`expected a TestserverCallError, got ${String(error)}`);
    }
    expect(error.call.path).toBe('/_/factories/teams');
    const { failure } = error;
    if (failure.kind !== 'http-error') {
      throw new Error(`expected an HTTP error: ${error.message}`);
    }
    expect(failure.status, error.message).toBe(500);
    // The body wraps Cosmos's 404 for the member's user record, which the membership write could not find.
    expect(failure.body, error.message).toMatch(/"statusCode":404.*NotFound/);
    expect(
      container.factoryCalls
        .slice(before)
        .map(call => [call.path, call.outcome.ok])
    ).toEqual([
      ['users', true],
      ['teams', false],
    ]);
  });

  test('a project owned by a team that was never seeded is built', async ({
    factories,
  }) => {
    const project = await factories.projects.build({
      accountId: UNSEEDED_TEAM_ID,
    });
    expect(project['accountId']).toBe(UNSEEDED_TEAM_ID);
  });
});

describe('teams options', () => {
  test('teams with { stripe: false } creates no Stripe customer, which a team built without it does', async ({
    container,
    factories,
  }) => {
    const user = await factories.users.build({});
    const token = await factories.tokens.tokens.build({
      uid: user.id,
    });
    const stripeRecords = async () =>
      (await container.log({ internal: true })).filter(
        record => record.serviceId === '@testserver/stripe'
      );
    // The Stripe records written after `seen`. The `users` factory creates the
    // user's Stripe customer too, and earlier tests in the file seed teams, so
    // only the records a team call adds count.
    const recordsSince = async (seen: ReadonlySet<string>) =>
      (await stripeRecords()).filter(record => !seen.has(record.id));
    const idsOf = async () =>
      new Set((await stripeRecords()).map(record => record.id));

    const beforeUnbilled = await idsOf();
    const unbilled = await factories.teams.build(
      { creatorId: user.id },
      { stripe: false }
    );
    expect(container.factoryCalls.at(-1)?.options).toEqual({ stripe: false });
    const read = await readAs(container, `/v2/teams/${unbilled.id}`, token);
    expect(read.status).toBe(200);
    expect(read.body['slug']).toBe(unbilled.slug);
    // The team's factory call reached no Stripe factory.
    expect(await recordsSince(beforeUnbilled)).toEqual([]);

    const beforeBilled = await idsOf();
    await factories.teams.build({ creatorId: user.id });
    const records = await recordsSince(beforeBilled);
    expect(
      records.some(record => record.message.includes('/_/factories/customers')),
      `a team built without options creates its Stripe customer: ${JSON.stringify(records.map(r => r.message))}`
    ).toBe(true);
  });
});

describe('oauth2 factories', () => {
  test('oauth2/apps keeps the id passed to it, and returns that app unchanged when asked again from another team', async ({
    factories,
  }) => {
    const user = await factories.users.build({});
    const first = await factories.teams.build({ creatorId: user.id });
    const second = await factories.teams.build({ creatorId: user.id });
    const id = `cl_storm${hex(12)}`;

    const app = await factories.oauth2.apps.build({
      id,
      teamId: first.id,
      slug: uniqueName('storm-app'),
    });
    expect(app.id).toBe(id);

    const again = await factories.oauth2.apps.build({
      id,
      teamId: second.id,
      slug: uniqueName('storm-app-again'),
    });
    expect(again).toEqual(app);
  });

  test("oauth2/dpopTokens mints a token for a user and a key, once the CLI's app exists", async ({
    factories,
  }) => {
    const owner = await factories.users.build({});
    const team = await factories.teams.build({ creatorId: owner.id });
    // The factory records the app authorization for the CLI's client id.
    await factories.oauth2.apps.build({
      id: VERCEL_CLI_CLIENT_ID,
      teamId: team.id,
      slug: 'vercel-cli',
    });
    const user = await factories.users.build({});
    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const { x, y } = publicKey.export({ format: 'jwk' });
    if (!x || !y) throw new Error('P-256 JWK export lacks x or y');
    const before = Math.floor(Date.now() / 1000);

    const token = await factories.oauth2.dpopTokens.build({
      userId: user.id,
      jwk: { kty: 'EC', crv: 'P-256', x, y },
    });
    expect(token.accessToken).not.toBe('');
    // Seconds since the epoch, in the future.
    expect(token.expiresAt).toBeGreaterThan(before);
    expect(token.expiresAt).toBeLessThan(before + 24 * 60 * 60);
  });
});

describe('vercelCi factories', () => {
  test('vercelCi/invocations builds a run with its tasks, and the v3 invocations API reads it back', async ({
    container,
    factories,
  }) => {
    const user = await factories.users.build({});
    const team = await factories.teams.build({ creatorId: user.id });
    const token = await factories.tokens.tokens.build({ uid: user.id });
    const sha = hex(20);
    const run = await factories.vercelCi.invocations.build({
      teamId: team.id,
      owner: 'storm-org',
      repository: uniqueName('storm-repo'),
      branch: 'main',
      sha,
      conclusion: 'failed',
      tasks: [{ name: 'web#build', status: 'failed' }, { name: 'web#test' }],
    });

    const read = await readAs(
      container,
      `/v3/vercel-ci/invocations/${run.invocationId}?teamId=${team.id}`,
      token
    );
    expect(read.status).toBe(200);
    expect([
      read.body['id'],
      read.body['status'],
      read.body['commitSha'],
    ]).toEqual([run.invocationId, 'failed', sha]);
    const [job] = read.body['jobs'] as Array<{
      tasks: Array<{ name: string; status: string }>;
    }>;
    expect(job?.tasks.map(task => [task.name, task.status])).toEqual([
      ['web#build', 'failed'],
      ['web#test', 'succeeded'],
    ]);
  });
});
