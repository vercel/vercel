import type { FactoryOptions } from '#storm/testserver-sdk';
import { describe, expect, expectTypeOf, test } from 'vitest';
import { z } from 'zod';
import { build, FactoryInputError, FactoryOutputError } from './build.ts';
import {
  defineFactory,
  type FactoryInput,
  type FactoryOptionsOf,
} from './definition.ts';
import { definitions } from './definitions.ts';

// `build` and the factory definitions (`definitions.ts`) over a stub container. Ported from
// vercel-labs/cnc `libs/testserver-sdk/ts/test/unit/build-factory.test.ts`,
// without the cases that test the SDK's call recording: storm's
// `container.buildUntyped` records and sends the call.

const user = {
  id: 'u1',
  type: 'user',
  username: 'hello-whoami',
  name: 'Hello',
  email: 'hello@example.com',
  customerId: 'cus_1',
};
const token = {
  id: 'tk1',
  uid: 'u1',
  type: 'token',
  teamId: null,
  secretString: 's'.repeat(24),
  name: 'Token',
  scopes: [{ type: 'user', origin: 'email', createdAt: 1 }],
};
const team = {
  id: 'team_1',
  type: 'team',
  slug: 'acme',
  name: 'Acme',
  creatorId: 'u1',
  billing: { plan: 'hobby', period: null },
};
const project = {
  id: 'prj_1',
  name: 'web-app',
  accountId: 'team_1',
  createdAt: 1,
};

interface Built {
  readonly path: string;
  readonly data: unknown;
  readonly options?: FactoryOptions;
}

/** A stub container whose factories answer `responses[path]`, and the calls it got. */
function stub(
  responses: Readonly<Record<string, unknown>> = {
    users: user,
    teams: team,
    projects: project,
    'tokens/tokens': token,
  }
) {
  const built: Built[] = [];
  const container = {
    async buildUntyped(path: string, data: unknown, options?: FactoryOptions) {
      built.push(
        options === undefined ? { path, data } : { path, data, options }
      );
      if (!(path in responses)) throw new Error(`no factory ${path}`);
      return responses[path];
    },
  };
  return { container, built };
}

describe('build', () => {
  test('sends the checked input and returns the parsed output, undeclared fields included', async () => {
    const { container, built } = stub();
    const created = await build(container, definitions.users, {
      username: 'hello-whoami',
    });
    expect(created.username).toBe('hello-whoami');
    expect(created.id).toBe('u1');
    expect(created['customerId']).toBe('cus_1');
    const secret = await build(container, definitions.tokens.tokens, {
      uid: created.id,
    });
    expect(secret.secretString.length).toBe(24);
    expect(built).toEqual([
      { path: 'users', data: { username: 'hello-whoami' } },
      { path: 'tokens/tokens', data: { uid: 'u1' } },
    ]);
  });

  test("rejects input its definition doesn't accept, naming the factory and field, and sends nothing", async () => {
    const { container, built } = stub();
    const error = await build(container, definitions.users, {
      username: 3,
    } as unknown as { username: string }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FactoryInputError);
    expect(error).toMatchObject({ path: 'users', part: 'input' });
    expect((error as Error).message).toMatch(
      /^factory users rejected its input at username: /
    );
    await expect(
      build(container, definitions.users, { nickname: 'x' } as never)
    ).rejects.toMatchObject({
      name: 'FactoryInputError',
      message: 'factory users rejected its input: Unrecognized key: "nickname"',
    });
    await expect(
      build(container, definitions.tokens.tokens, {} as never)
    ).rejects.toThrow(/^factory tokens\/tokens rejected its input at uid: /);
    expect(built).toEqual([]);
  });

  test('checks options, then sends them', async () => {
    const { container, built } = stub();
    const options = { stripe: false, directV0UserIds: ['u1'] };
    await build(container, definitions.teams, { creatorId: 'u1' }, options);
    await build(container, definitions.teams, { creatorId: 'u1' });
    expect(built.map(entry => [entry.data, entry.options])).toEqual([
      [{ creatorId: 'u1' }, options],
      [{ creatorId: 'u1' }, undefined],
    ]);
  });

  test("refuses options a definition's options schema rejects before sending, naming the factory and field", async () => {
    const { container, built } = stub();
    const error = await build(
      container,
      definitions.teams,
      {},
      // @ts-expect-error -- `stripe` is a boolean in the teams options schema.
      { stripe: 'no' }
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FactoryInputError);
    expect(error).toMatchObject({ path: 'teams', part: 'options' });
    expect((error as FactoryInputError).message).toMatch(
      /^factory teams rejected its options at stripe: /
    );
    expect((error as FactoryInputError).issues[0]?.path[0]).toBe('stripe');
    await expect(
      // @ts-expect-error -- the teams options schema is strict.
      build(container, definitions.teams, {}, { stripe: false, persist: false })
    ).rejects.toThrow(/^factory teams rejected its options: Unrecognized key/);
    await expect(
      // @ts-expect-error -- `directV0UserIds` is a list of user ids.
      build(container, definitions.teams, {}, { directV0UserIds: [1] })
    ).rejects.toThrow(
      /^factory teams rejected its options at directV0UserIds\.0: /
    );
    expect(built).toEqual([]);
  });

  test('a definition with no options schema sends its options unchecked', async () => {
    const { container, built } = stub();
    await build(container, definitions.users, {}, { anything: [1, 'two'] });
    expect(built.map(entry => entry.options)).toEqual([
      { anything: [1, 'two'] },
    ]);
  });

  test('refuses a response that drifted from the definition, naming the factory, the field and the commit, and keeps the response', async () => {
    const drifted = { ...user, username: 7 };
    const { container } = stub({ users: drifted });
    const error = await build(container, definitions.users, {}).catch(
      (e: unknown) => e
    );
    expect(error).toBeInstanceOf(FactoryOutputError);
    const output = error as FactoryOutputError;
    expect(output.path).toBe('users');
    expect(output.checkedAgainst).toBe(definitions.users.checkedAgainst);
    expect(output.message).toMatch(
      new RegExp(
        `^factory users answered with a response its definition, checked against vercel/api ${definitions.users.checkedAgainst}, rejects at username: `
      )
    );
    expect(output.response).toEqual(drifted);
  });

  test('passes a call error from the container through', async () => {
    const failure = new Error('the container failed the call');
    const container = {
      buildUntyped: () => Promise.reject(failure),
    };
    await expect(build(container, definitions.users, {})).rejects.toBe(failure);
  });
});

describe('factory definitions', () => {
  test("a definition's options type is its options schema's input, or FactoryOptions without one", () => {
    expectTypeOf<FactoryOptionsOf<typeof definitions.teams>>().toEqualTypeOf<{
      stripe?: boolean | undefined;
      directV0UserIds?: string[] | undefined;
    }>();
    expectTypeOf<
      FactoryOptionsOf<typeof definitions.users>
    >().toEqualTypeOf<FactoryOptions>();
  });

  test("defineFactory keeps an options schema, which its definition's calls check", async () => {
    const widgets = defineFactory({
      path: 'widgets',
      checkedAgainst: 'abc',
      input: z.strictObject({}),
      output: z.looseObject({ id: z.string() }),
      options: z.strictObject({ size: z.number().int().optional() }),
    });
    const { container, built } = stub({ widgets: { id: 'w1' } });
    expect(await build(container, widgets, {}, { size: 2 })).toEqual({
      id: 'w1',
    });
    await expect(build(container, widgets, {}, { size: 2.5 })).rejects.toThrow(
      /^factory widgets rejected its options at size: /
    );
    expect(built.map(entry => entry.options)).toEqual([{ size: 2 }]);
  });

  test('defineFactory refuses a malformed path', () => {
    expect(() =>
      defineFactory({
        path: '/users',
        checkedAgainst: 'abc',
        input: z.strictObject({}),
        output: z.looseObject({}),
      })
    ).toThrow(TypeError);
  });

  test('every definition records the same vercel/api commit it was checked against', () => {
    const commits = [
      definitions.users,
      definitions.teams,
      definitions.projects,
      definitions.tokens.tokens,
    ].map(each => each.checkedAgainst);
    expect(new Set(commits).size).toBe(1);
    expect(commits[0]).toMatch(/^[0-9a-f]{7,40}$/);
  });

  test("fields the output doesn't declare pass through unchecked, members, saml and policies among them", async () => {
    const undeclared = {
      members: [{ uid: 'u1' }],
      saml: { connection: { state: 'active' } },
      disjunctiveProductionSecretPolicy: true,
    };
    const { container } = stub({ teams: { ...team, ...undeclared } });
    const created = await build(container, definitions.teams, {});
    expect([
      created['members'],
      created['saml'],
      created['disjunctiveProductionSecretPolicy'],
    ]).toEqual([undeclared.members, undeclared.saml, true]);
    const drifted = stub({ teams: { ...team, slug: undefined } });
    await expect(
      build(drifted.container, definitions.teams, {})
    ).rejects.toMatchObject({
      name: 'FactoryOutputError',
      message: expect.stringMatching(/rejects at slug: /),
    });
  });

  test('a team takes saml, pending members, access requests, policies, billing with no plan and an invoice recipient, as given', async () => {
    const { container, built } = stub();
    const input: FactoryInput<typeof definitions.teams> = {
      members: [
        { uid: 'u1', role: 'OWNER', confirmed: true, created: 1, createdAt: 1 },
        {
          uid: 'u2',
          role: 'DEVELOPER',
          confirmed: false,
          created: 2,
          createdAt: 2,
        },
        {
          uid: 'u3',
          role: 'MEMBER',
          confirmed: false,
          accessRequestedAt: 3,
          joinedFrom: {
            origin: 'github',
            gitUserLogin: 'octocat',
            repoId: 'r1',
          },
        },
      ],
      billing: { plan: null, period: null, email: 'invoices@example.com' },
      saml: {
        enforced: true,
        connection: {
          id: 'scim_1',
          type: 'OktaSAML',
          state: 'active',
          connectedAt: 1,
        },
      },
      sensitiveEnvironmentVariablePolicy: 'on',
      disjunctiveProductionSecretPolicy: 'off',
    };
    await build(container, definitions.teams, input);
    expect(built.at(-1)?.data).toEqual(input);
  });

  test.each([
    [
      'teams',
      { members: [{ uid: 'u1', role: 'OWNER', confirmed: 'false' }] },
      /^factory teams rejected its input at members\.0\.confirmed: /,
    ],
    [
      'teams',
      {
        members: [
          {
            uid: 'u1',
            role: 'MEMBER',
            confirmed: false,
            joinedFrom: { gitUserLogin: 'octocat' },
          },
        ],
      },
      /^factory teams rejected its input at members\.0\.joinedFrom\.origin: /,
    ],
    [
      'teams',
      { billing: { plan: 'free', period: null } },
      /^factory teams rejected its input at billing\.plan: /,
    ],
    [
      'teams',
      { members: [{ uid: 'u1', role: 'ADMIN', confirmed: true }] },
      /^factory teams rejected its input at members\.0\.role: /,
    ],
    [
      'teams',
      {
        members: [{ uid: 'u1', role: 'OWNER', confirmed: true, teamRoles: [] }],
      },
      /^factory teams rejected its input at members\.0: Unrecognized key/,
    ],
    [
      'teams',
      { billing: { plan: 'pro', period: null, address: {} } },
      /^factory teams rejected its input at billing: Unrecognized key/,
    ],
    [
      'teams',
      { saml: { connection: { id: 'scim_1' } } },
      /^factory teams rejected its input at saml\.enforced: /,
    ],
    [
      'teams',
      { saml: { enforced: true, orgId: 'org_1' } },
      /^factory teams rejected its input at saml: Unrecognized key/,
    ],
    [
      'teams',
      { sensitiveEnvironmentVariablePolicy: 'enabled' },
      /^factory teams rejected its input at sensitiveEnvironmentVariablePolicy: /,
    ],
    [
      'projects',
      { ownerId: 'u1' },
      /^factory projects rejected its input: Unrecognized key/,
    ],
    [
      'projects',
      { link: { type: 'gitlab', org: 'acme', repo: 'web', repoId: 1 } },
      /^factory projects rejected its input at link\.type: /,
    ],
    [
      'projects',
      { link: { type: 'github', org: 'acme', repo: 'web', repoId: 1.5 } },
      /^factory projects rejected its input at link\.repoId: /,
    ],
    [
      'tokens/tokens',
      { uid: 'u1', scopes: [{ type: 'team', createdAt: 1 }] },
      /^factory tokens\/tokens rejected its input at scopes\.0\.teamId: /,
    ],
    [
      'tokens/tokens',
      { uid: 'u1', projectScope: 'team' },
      /^factory tokens\/tokens rejected its input at projectScope: /,
    ],
  ] as const)('%s refuses nested input it does not accept, before sending: %j', async (path, data, message) => {
    const definition = {
      teams: definitions.teams,
      projects: definitions.projects,
      'tokens/tokens': definitions.tokens.tokens,
    }[path];
    const { container, built } = stub();
    await expect(
      build(container, definition, data as never)
    ).rejects.toMatchObject({
      name: 'FactoryInputError',
      message: expect.stringMatching(message),
    });
    expect(built).toEqual([]);
  });
});
