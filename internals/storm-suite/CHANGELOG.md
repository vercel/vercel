# @vercel-internals/storm-suite

## 0.0.8

### Patch Changes

- 6e20d50: Adopt Storm `0.23.1` (installed via `bin` and pinned in root `bin.toml`) with `@cnc-tools/storm-sdk@0.1.0`, and move Linux CLI unit tests (`cli-unit-test`) in CI to Storm multi-sandbox sharding across Node 20, 22, and 24.
- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.

## 0.0.7

### Patch Changes

- 833d798: Add CLI Testserver tests for `vercel ci ls` and `vercel ci inspect` on runs read from the v3 Vercel CI invocations API, and the `vercelCi/invocations` factory definition that seeds them.

## 0.0.6

### Patch Changes

- 82cc4c6: Add CLI Testserver tests for the opt-in DPoP login with a DPoP-bound token: reads and writes across services, a bound token sent as Bearer, a proof from another key, and the server's nonce challenge. `login.dpop({ token: 'bound' })` seeds the bound token and saves the DPoP login in one step, and `key: 'mismatched'` saves a key the token isn't bound to. Add the `oauth2/apps` and `oauth2/dpopTokens` factory definitions. One test names the `dpop` header in `recordHeaders` and reads the proof from the proxy record, to check that the CLI signs the proof for the address it calls.

## 0.0.5

### Patch Changes

- 4b901ea: Add CLI Testserver tests for the opt-in DPoP login (`__VERCEL_FF_DPOP=1`): which saved login the flag selects, `--token` over a DPoP login, Testserver's 401 for a classic token sent as DPoP, and the nonce and clock resends. `login.dpop(...)` saves a DPoP login for the CLI in one step, and its result's `cli` reads it. Upgrade `@cnc-tools/storm` to `0.14.1` (request records with `requestHeaders`/`responseHeaders`, `cli.withEnv`, and opt-in `proxySessionHeader`), and opt into `proxySessionHeader` (`VERCEL_CLI_SESSION_ID_HEADER`) on the suite's `test`.

## 0.0.4

### Patch Changes

- c38b42c: Make the Storm Suite a required check for pull requests into main: `test.yml` calls `storm-suite.yml`, and the `Summary` gate needs its result. Pin the Testserver build to the `stable` channel in `storm.config.ts`, and tell CLI contributors and agents in `AGENTS.md` to write and run Testserver tests for command behavior, and to get information about storm from the skills in its package (`storm skills list`, `storm skills get <name>`). `stormReporter()` records each test's final result for storm's summary. Move the Testserver factory layer (the factory definitions, the checking helper, a `factories.<name>.build()` client like vercel/front's, and the seeder) from storm into `internals/storm-suite/src/seed/`, so a factory fix no longer waits on a storm release. Add task guides in `internals/storm-suite/docs/` (write a test, seed data, a failing test, Testserver coverage, and Testserver builds), and point agents to them from `AGENTS.md`.

## 0.0.3

### Patch Changes

- 4c812ac: The Storm Suite now depends on `@cnc-tools/storm` directly, in place of the `@vercel/storm` alias to it. `#storm/*` maps to `@cnc-tools/storm/*`, so the imports don't change. The runner recipe no longer has the `STORM_NPM_TOKEN` runner secret or the npm login in its install, because every package the install gets is public. A run without `--unsandboxed` no longer needs `STORM_NPM_TOKEN` set.
- 4c812ac: The Storm Suite now uses storm `0.11.0`.

## 0.0.2

### Patch Changes

- 809e001: Renamed the Teststorm Suite to the Storm Suite, after teststorm's rename to storm: the package is `@vercel-internals/storm-suite` in `internals/storm-suite`, the script and turbo task are `test-storm`, and the workflow is `storm-suite.yml` (job "Storm Suite"). Moved the suite from the vendored `@vercel/teststorm` to `@vercel/storm` `0.10.0` (teststorm renamed to storm, with the `--testserver-*` flags, `storm exec` and `storm vitest`), imported through a `#storm/*` alias in `package.json` `imports`. `@vercel/storm` is restricted on npm, so the runner recipe's install gets an npm token from the runner secret `STORM_NPM_TOKEN`, and the recipe's `snapshot.warm` is now `snapshot.prebuild`. The tests use the driver's `run` and `interact` with `terminal` in place of `start`, `spawn` and `done()`, and the `cli` fixture seeds `usedBefore: true`, so a terminal run doesn't get the first-run plugin offer. `storm.config.ts` (formerly `teststorm.config.ts`) declares `resources.testserverPool`. `pnpm test-storm` is now `tsc --noEmit && storm vitest`, which counts the tests and sizes the run in place of `src/test-teststorm.ts`: storm's flags, such as `--unsandboxed` or `--testserver-sandboxes 2`, go straight to it in place of `TESTSTORM_RUN_ARGS` and `TESTSTORM_SANDBOXES`, and CI passes `--testserver-sandboxes`, `--testserver-ttl` and `--testserver-min-time-left` in place of `--sandboxes`, `--ttl` and `--min-time-left`. A run that holds no Testserver sandbox stops with one error before any test. The suite imports the Testserver SDK, Vitest adapter and Vercel CLI driver from storm's Testserver extension, reads the run payload's Testserver pool through `testserverConnection`, sizes the runner with `run.get(testserverPool)`, and lists `stormReporter()` so a run's summary counts its tests. CI passes `--unsandboxed` in place of `--local`.
- 3907883: Retry a Storm Suite test once, on a new container, when a Testserver call's connection drops or never connects, with storm's `testserverTransientRetry` (`testserverConnectionRetry` before vercel-labs/cnc#843), which also retries a call to a container Testserver had stopped. Add a Vitest reporter that keeps every attempt's errors in the job log.
- f942cae: Port the core `vercel project` unit tests (help, `create`, `rename`, `ls`, `inspect`, `delete` and `token`) to Testserver tests, one file per action.
- a7ad59c: Add a quarantine list to the Storm Suite. A quarantined test still runs, and its failure is listed at the end of the run and annotated on GitHub Actions, but it doesn't fail the run. Quarantine the `link with a TTY` picker tests (#2618).
- cc9d751: Retry a failed Storm Suite test once, whatever the failure, in place of only a dropped Testserver connection. The attempts reporter keeps the errors of the attempt a retry hid in the job log.
- 232359d: Add Testserver tests for `vercel teams`, `vercel tokens` and `vercel whoami`, ported from their unit tests. Move the saved-team and stub-opener helpers into `src/` so several commands can share them.
- b657569: Add `src/telemetry.ts` to the Storm Suite. It reads the telemetry events a `vercel` run prints under `VERCEL_TELEMETRY_DEBUG=1`, and `expectTelemetryEvents` asserts a command's own events, as the unit tier's `toHaveTelemetryEvents` does.

## 0.0.1

### Patch Changes

- 4ee6740: Remove the `packages/cli` Testserver lane, its harness, scripts, unit tests, CI workflow and the `@vercel/sandbox` devDependency. The tests run in `internals/teststorm-suite`.
- 48b8878: Add the CLI Testserver tests as a teststorm suite in `internals/teststorm-suite`, on teststorm vendored from vercel-labs/cnc `main`, with a non-blocking CI workflow that runs 4 Testserver sandboxes on a 32-core runner. It runs alongside the `packages/cli` Testserver lane until that lane is removed.
