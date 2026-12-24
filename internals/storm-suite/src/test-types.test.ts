import type {
  Container,
  ContainerProxy,
  TestserverServiceId,
} from '#storm/testserver-sdk';
import type {
  InteractiveInvocation,
  TerminalInvocation,
  VercelCli,
  VercelResult,
} from '#storm/testserver/vercel-cli';
import type { ContainerScope } from '#storm/testserver/vitest';
import {
  describe,
  expectTypeOf,
  type TestAPI,
  test as vitestTest,
} from 'vitest';
import type { Api } from './api.ts';
import type { DpopLogin } from './dpop-login.ts';
import type { LoginFixture } from './login.ts';
import type { Factories } from './seed/factories.ts';
import type { SeededProject, SeededTeam, Seeder } from './seed/seeder.ts';
import { test } from './test.ts';

// Compile-time checks of the package `test`'s fixture types; checked by
// `tsc --noEmit`. The assertions do nothing at runtime.

type Context<T> = T extends TestAPI<infer C> ? C : never;

describe('the package test', () => {
  vitestTest('types its fixtures precisely', () => {
    type Ctx = Context<typeof test>;
    expectTypeOf<Ctx['testserverUrl']>().toEqualTypeOf<string>();
    expectTypeOf<Ctx['verbose']>().toEqualTypeOf<boolean>();
    expectTypeOf<Ctx['warmServices']>().toEqualTypeOf<
      readonly TestserverServiceId[]
    >();
    expectTypeOf<Ctx['proxySessionHeader']>().toEqualTypeOf<
      string | undefined
    >();
    expectTypeOf<Ctx['container']>().toEqualTypeOf<Container>();
    expectTypeOf<Ctx['containerScope']>().toEqualTypeOf<ContainerScope>();
    expectTypeOf<Ctx['proxy']>().toEqualTypeOf<ContainerProxy>();
    expectTypeOf<Ctx['factories']>().toEqualTypeOf<Factories>();
    // This package's `Seeder` (`src/seed/seeder.ts`), not storm's.
    expectTypeOf<Ctx['seed']>().toEqualTypeOf<Seeder>();
    expectTypeOf<Ctx['tmpDir']>().toEqualTypeOf<() => string>();
    expectTypeOf<Ctx['login']>().toEqualTypeOf<LoginFixture>();
    expectTypeOf<Ctx['cli']>().toEqualTypeOf<VercelCli>();
    expectTypeOf<Ctx['api']>().toEqualTypeOf<Api>();
  });

  vitestTest('types login() results from its options', () => {
    // Never called: only its body's types are checked.
    const check = async (login: Context<typeof test>['login']) => {
      const { teams, project } = await login({
        project: true,
        teams: [{ prefix: 'open' }, { prefix: 'sso', saml: true }],
      });
      expectTypeOf(teams).toEqualTypeOf<readonly [SeededTeam, SeededTeam]>();
      expectTypeOf(project).toEqualTypeOf<SeededProject>();
      const plain = await login();
      expectTypeOf(plain.teams).toEqualTypeOf<readonly []>();
      expectTypeOf(plain.project).toEqualTypeOf<undefined>();
      const dpop = await login.dpop({ token: 'unbound' }, { project: true });
      expectTypeOf(dpop.dpop).toEqualTypeOf<DpopLogin>();
      expectTypeOf(dpop.cli).toEqualTypeOf<VercelCli>();
      expectTypeOf(dpop.project).toEqualTypeOf<SeededProject>();
      const plainDpop = await login.dpop({
        token: 'bound',
        key: 'mismatched',
      });
      expectTypeOf(plainDpop.dpop).toEqualTypeOf<DpopLogin>();
      expectTypeOf(plainDpop.cli).toEqualTypeOf<VercelCli>();
      expectTypeOf(plainDpop.project).toEqualTypeOf<undefined>();
      // @ts-expect-error: only a bound token's login can save another key
      await login.dpop({ token: 'unbound', key: 'mismatched' });
      // @ts-expect-error: `token` is one of the DPoP login's variants
      await login.dpop({ token: 'classic' });
    };
    expectTypeOf(check).toBeFunction();
  });

  vitestTest('types interact blocks by terminal', () => {
    // Never called: only its body's types are checked.
    const check = async (cli: VercelCli) => {
      const atTerminal = await cli.interact(
        ['link'],
        { terminal: true },
        async s => {
          expectTypeOf(s).toEqualTypeOf<TerminalInvocation>();
          s.press('enter');
        }
      );
      expectTypeOf(atTerminal).toEqualTypeOf<VercelResult>();
      await cli.interact(['dev'], {}, async s => {
        expectTypeOf(s).toEqualTypeOf<InteractiveInvocation>();
        // @ts-expect-error: without a terminal there is no stdin to type into
        s.press('enter');
        await s.stop();
      });
      expectTypeOf(
        cli.withEnv({ __VERCEL_FF_DPOP: '1', OTHER: null })
      ).toEqualTypeOf<VercelCli>();
      await cli.run(['whoami'], { auth: 'saved', terminal: true });
      // @ts-expect-error: `auth` is one of the driver's modes
      await cli.run(['whoami'], { auth: 'env' });
    };
    expectTypeOf(check).toBeFunction();
  });
});
