import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type TestserverTest,
  test as stormTest,
} from '#storm/testserver/vitest';
import {
  VERCEL_CLI_SESSION_ID_HEADER,
  type VercelCli,
} from '#storm/testserver/vercel-cli';
import type { Container } from '#storm/testserver-sdk';
import { type Api, createApi } from './api.ts';
import { startCli } from './cli.ts';
import { createLogin, type LoginFixture } from './login.ts';
import { createFactories, type Factories } from './seed/factories.ts';
import { type Seeder, seeder } from './seed/seeder.ts';

/** The vercel-internal fixtures the package's `test` adds to the adapter's, all per test. */
export interface CliTestFixtures {
  /**
   * The factory client over `container`: `factories.teams.build(data,
   * options)`. Each call is checked against its definition
   * (`src/seed/definitions.ts`).
   */
  factories: Factories;
  /** The seeder over `factories` (`src/seed/seeder.ts`). */
  seed: Seeder;
  /** A fresh directory under the OS temp dir per call, removed after the test. */
  tmpDir: () => string;
  /**
   * storm's Vercel CLI driver through `proxy`, acting as the current
   * login; prints its invocations when the test fails.
   */
  cli: VercelCli;
  /**
   * `seed.login`, which also logs `cli` in as the login and makes it `api`'s
   * identity. `login.dpop(...)` saves a DPoP login instead, and returns a
   * `cli` that reads it. This `cli` runs with the DPoP flag off.
   */
  login: LoginFixture;
  /** Reads from the container as the current login, bypassing the CLI. */
  api: Api;
}

/**
 * The Testserver services nearly every test reaches, warmed in each new
 * container before a test gets it: `/v2/user` (`api-user`), the team lookup
 * for `--scope` and the team pickers (`api-teams`), project reads and the
 * `repoUrl` search (`api-projects`), and env vars and `env pull`
 * (`api-environment`).
 */
const WARM_SERVICES = [
  'api-user',
  'api-teams',
  'api-projects',
  'api-environment',
] as const;

/** The package `test`'s type: storm's adapter, with this package's fixtures. */
export type CliTest = TestserverTest<{ $test: CliTestFixtures }>;

/**
 * `container`, or a clear error when this attempt has none. Vitest before
 * 5.0.4 never sets up again a fixture whose setup threw, and hands its
 * dependents `undefined` in every later attempt (vitest-dev/vitest#11237).
 * storm's adapter sets a container up again for one retry only; when that
 * fails too, a later attempt has none, and this says so in place of a
 * `TypeError` from the first read of it.
 */
function startedContainer(container: Container | undefined): Container {
  if (container === undefined) {
    throw new Error(
      'storm-suite: this attempt at the test has no container. Setting it up failed in each earlier attempt, whose errors say why. ' +
        "Vitest before 5.0.4 doesn't set a fixture up again after its setup throws (vitest-dev/vitest#11237), " +
        'so the adapter can set a container up again for one retry only.'
    );
  }
  return container;
}

/**
 * The CLI Testserver lane's `test`: the storm Vitest adapter's, with this
 * package's `factories`, `seed`, `tmpDir`, `cli`, `login` and `api`, and
 * `WARM_SERVICES` warmed in each new container. `factories` is the factory
 * client over the container, and `seed` is the seeder over it; this
 * repository owns the factory layer (`src/seed/`, see "Factory layer" in the
 * README).
 */
export const test: CliTest = stormTest
  // `container` is `undefined` in an attempt whose container failed to start
  // in each earlier attempt, whatever its type says; see `startedContainer`.
  .extend('factories', ({ container }) =>
    createFactories(startedContainer(container as Container | undefined))
  )
  .extend('seed', ({ factories }) => seeder(factories))
  // biome-ignore lint/correctness/noEmptyPattern: Vitest requires object destructuring for fixtures
  .extend('tmpDir', ({}, { onCleanup }) => {
    const dirs: string[] = [];
    onCleanup(() => {
      for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    });
    return () => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cli-testserver-')));
      dirs.push(dir);
      return dir;
    };
  })
  .extend('cli', ({ proxy, tmpDir, signal, onTestFailed }, { onCleanup }) =>
    startCli({ home: tmpDir(), proxy, signal }, { onCleanup, onTestFailed })
  )
  .extend('login', ({ seed, cli }) => createLogin(seed, cli))
  // Pass the container itself: `container.fetch` is a method, and loses
  // `this` if detached.
  .extend('api', ({ container, login }) =>
    createApi(container, () => login.current)
  )
  // On this `test`, never the adapter's, which every importer shares.
  .override('warmServices', WARM_SERVICES)
  .override('proxySessionHeader', VERCEL_CLI_SESSION_ID_HEADER);

export { expect } from 'vitest';
export type { Api, ApiIdentity } from './api.ts';
export type {
  DpopLogin,
  LoginDpopOption,
  DpopPrivateKey,
} from './dpop-login.ts';
export type { DpopLoginResult, LoginFixture } from './login.ts';
export type { ProxyRequestRecord } from '#storm/testserver-sdk';
export type {
  Login,
  LoginOptions,
  LoginTeamOptions,
  SeededProject,
  SeededTeam,
  SeededToken,
  SeededUser,
  Seeder,
} from './seed/seeder.ts';
export type {
  InteractBlock,
  InteractiveInvocation,
  TerminalInvocation,
  VercelCallOptions,
  VercelCli,
  VercelIdentity,
  VercelInvocation,
  VercelKey,
  VercelResult,
  VercelRunOptions,
} from '#storm/testserver/vercel-cli';
