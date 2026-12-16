import type { FactoryOptions } from '#storm/testserver-sdk';
import { describe, expect, expectTypeOf, test } from 'vitest';
import { z } from 'zod';
import { FactoryInputError } from './build.ts';
import { defineFactory, type FactoryOutput } from './definition.ts';
import { definitions } from './definitions.ts';
import { createFactories, factoriesFor } from './factories.ts';

// The factory client (`factories.ts`) over a stub container: each factory's
// `build` reaches its path, checks its call, and sends it through
// `buildUntyped`. `build.test.ts` covers the checks themselves.

interface Built {
  readonly path: string;
  readonly data: unknown;
  readonly options?: FactoryOptions;
}

const responses: Readonly<Record<string, unknown>> = {
  users: { id: 'u1', username: 'who', name: 'Who', email: 'who@example.com' },
  teams: { id: 'team_1', slug: 'acme', name: 'Acme' },
  projects: { id: 'prj_1', name: 'web' },
  'tokens/tokens': { id: 'tk1', secretString: 's'.repeat(24) },
  widgets: { id: 'w1' },
};

function stub() {
  const built: Built[] = [];
  const container = {
    async buildUntyped(path: string, data: unknown, options?: FactoryOptions) {
      built.push(
        options === undefined ? { path, data } : { path, data, options }
      );
      return responses[path];
    },
  };
  return { container, built };
}

describe('createFactories', () => {
  test("reaches each factory at its definition's path, nested ones included", async () => {
    const { container, built } = stub();
    const factories = createFactories(container);
    await factories.users.build({ username: 'who' });
    await factories.teams.build({ creatorId: 'u1' });
    await factories.projects.build({ accountId: 'team_1' });
    await factories.tokens.tokens.build({ uid: 'u1' });
    expect(built.map(call => call.path)).toEqual([
      'users',
      'teams',
      'projects',
      'tokens/tokens',
    ]);
  });

  test('sends {} when a factory that needs no field is called without data', async () => {
    const { container, built } = stub();
    await createFactories(container).users.build();
    expect(built).toEqual([{ path: 'users', data: {} }]);
  });

  test('sends options, checked against the definition', async () => {
    const { container, built } = stub();
    const factories = createFactories(container);
    await factories.teams.build({ creatorId: 'u1' }, { stripe: false });
    expect(built).toEqual([
      { path: 'teams', data: { creatorId: 'u1' }, options: { stripe: false } },
    ]);
    await expect(
      // @ts-expect-error -- `stripe` is a boolean in the teams options schema.
      factories.teams.build({}, { stripe: 'no' })
    ).rejects.toBeInstanceOf(FactoryInputError);
    expect(built).toHaveLength(1);
  });

  test('refuses input its definition rejects before sending', async () => {
    const { container, built } = stub();
    await expect(
      // @ts-expect-error -- `nickname` is no `users` field.
      createFactories(container).users.build({ nickname: 'x' })
    ).rejects.toThrow(
      'factory users rejected its input: Unrecognized key: "nickname"'
    );
    expect(built).toEqual([]);
  });

  test('types each call from its definition', () => {
    // Never called: only its body's types are checked.
    const check = async (factories: ReturnType<typeof createFactories>) => {
      expectTypeOf(await factories.teams.build()).toEqualTypeOf<
        FactoryOutput<typeof definitions.teams>
      >();
      expectTypeOf(
        await factories.tokens.tokens.build({ uid: 'u1' })
      ).toEqualTypeOf<FactoryOutput<typeof definitions.tokens.tokens>>();
      // @ts-expect-error -- a token needs `uid`.
      await factories.tokens.tokens.build();
    };
    expectTypeOf(check).toBeFunction();
  });
});

describe('factoriesFor', () => {
  test('builds a client for any tree of definitions', async () => {
    const widgets = defineFactory({
      path: 'widgets',
      checkedAgainst: 'abc',
      input: z.strictObject({ size: z.number().optional() }),
      output: z.looseObject({ id: z.string() }),
    });
    const { container, built } = stub();
    const client = factoriesFor(container, { shop: { widgets } });
    expect(await client.shop.widgets.build({ size: 2 })).toEqual({ id: 'w1' });
    expect(built).toEqual([{ path: 'widgets', data: { size: 2 } }]);
  });
});
