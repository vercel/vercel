# @vercel-internals/storm-suite

vercel-internal's CLI Testserver tests, run on `storm` (pinned in the root `bin.toml`, with companion SDK `@cnc-tools/storm-sdk`; see "storm version") and its Vitest adapter. The tests run in parallel across N leased Testserver sandboxes. By default the CLI is built and run in a runner sandbox that `storm test` starts, not on your machine; `--suite unsandboxed` runs it here. CI runs it (see "CI").

To write a test, seed data, handle a failing test, test what Testserver doesn't serve, or run against a vercel/api pull request, start with the guides in `docs/`: [`write-a-test.md`](docs/write-a-test.md), [`seed-data.md`](docs/seed-data.md), [`failing-test.md`](docs/failing-test.md), [`testserver-coverage.md`](docs/testserver-coverage.md), and [`testserver-builds.md`](docs/testserver-builds.md). This README is the full reference.

It replaced the `internals/cli-core/test/testserver` lane, with the same 160 tests in 27 files instead of 31.

Each test file starts its own Testserver container, and the first test in a file pays about 10s while the container's services start cold. So a small file joins a neighbor in its command's directory when the merged file stays well under the longest file (about 42s in CI).

## Running

From this directory:

```sh
pnpm test-storm
```

That type-checks the package with `tsc --noEmit` (a few seconds), because Vitest strips types without checking them: a type error stops the run there, before any sandbox is leased. Then it runs `storm test`. storm counts the tests with `vitest list` on your machine and prints `Running 160 tests in 27 files on 7 Testserver sandboxes (one per 4 files, at most 8)` before it leases anything, so a filter that matches nothing fails with `no_matching_tests` and creates no sandbox. The count also sizes the run: one sandbox per 4 test files, so every file can run at once, up to 8. Then it runs `vitest run`. Vitest finds `vitest.config.mts` by itself.

`storm.config.ts` in this directory gives `storm test` its team (`vercel-internal-playground`), project (`vercel-internal-storm`), the Testserver pool resource (`resources.testserverPool`, with `minTimeLeft` 75m), the `runner` recipe, and the `unsandboxed` suite (`launchMachine()`). Without `resources.testserverPool` a run holds no Testserver sandbox. A `--testserver-<option>` flag, such as `--testserver-ttl 2h`, overrides the file's Testserver pool option, and the run prints `config <path>`. storm finds the file only from this directory or below it, so run storm commands from here: from the repo root it finds none and refuses with `missing_target`. storm's version line shows the commit it was built from, such as `storm 0.23.1 (f3d318c15426)`.

1. `storm test` leases N Testserver sandboxes from the pool, creating the ones it can't lease. Meanwhile it readies a runner sandbox from a runner snapshot of HEAD's merge-base with `main` or `origin/main` (a `runner` line `base <sha>`), and builds that snapshot first when none fits (`building a runner snapshot`, about 2–3 minutes). When an earlier run on this branch saved a branch snapshot at that base (step 4), the runner starts from it instead: `reusing runner snapshot <id> of base <sha> (branch <branch> at <sha>)`.
2. It uploads your checkout's changes from the merge-base, then runs `pnpm install` (when manifests or the lockfile changed) and the CLI build there with turbo. From a branch snapshot, they start from the branch's last saved install and build outputs.
3. Vitest runs in the runner, in this directory, with `STORM_RUN` set. Its output streams back, and the command exits with Vitest's code.
4. When Vitest exits 0, storm saves the runner sandbox as this branch's branch snapshot, once per commit (`saved branch snapshot <id> for <branch> at <sha>`), and then deletes the runner sandbox. A run that fails saves none unless `--keep-sandbox` is passed, which keeps its runner sandbox so you can connect to it from its page in the Vercel dashboard.

storm prefixes each step's line with the time since the run started, and ends with a waterfall of the run that names its critical path. `stormVitestReporter()` in `vitest.config.mts` records each test's final result, so the summary's `tests` line shows totals. A `--reporter` passed through `pnpm test-storm --` replaces the config's reporters, this one included. It keeps each run's events, step output, and timeline in a directory under `${XDG_STATE_HOME:-~/.local/state}/storm/runs/`, and prints its path on the `logs` line.

Options. storm's own flags come first. Every other argument goes to `vitest run`, and to `vitest list` when it counts, unchanged. Put Vitest's own dash options, such as `-t`, after `--`. A storm flag after `--`, such as `pnpm test-storm -- --suite unsandboxed`, goes to Vitest, and `vitest list` refuses it.

- `pnpm test-storm test/commands/whoami` runs only those files. `pnpm test-storm -- test/commands/whoami` works too.
- `pnpm test-storm -- -t "creates the project"` passes `-t` to Vitest.
- `pnpm test-storm --testserver-sandboxes 2` sets the sandbox count, instead of one per 4 test files. Fewer sandboxes means fewer to create, and a longer run. The plan line then ends `(--testserver-sandboxes)`.
- `pnpm test-storm --testserver-create=false` runs only on free pool sandboxes with at least 75m left, and never mints or creates one. With fewer than the planned count it runs on fewer, so the run is slower, and storm warns `sandboxes_not_created`. With none it exits 1 (`no_usable_sandboxes`) before Vitest runs. Check what's free with `storm ext testserver pool list --json`.
- `pnpm test-storm --suite unsandboxed` runs Vitest on this machine, against a locally built CLI (`pnpm turbo run build:package --filter=vercel` from the repo root), instead of in a runner sandbox.
- `pnpm test-storm --keep-sandbox 30m` keeps the runner sandbox for 30 minutes and saves no branch snapshot, because a save stops the sandbox. It doesn't combine with `--suite unsandboxed`.
- Any other `storm test` flag works the same way, such as `--testserver-build <build name>` or `--testserver-ttl 2h`. `storm test --help` lists them.
- `storm test` takes the same arguments and skips the type-check.

**Pool sandboxes.** `storm ext testserver pool create`, run from this directory, needs no flags: the team and project come from `storm.config.ts`. It takes `--ttl` too, such as `storm ext testserver pool create --ttl 2h`. `pool list` doesn't read the config.

**Cost.** A Testserver sandbox that `storm test` creates lives 5 hours unless `ttl` says otherwise (`pnpm test-storm --testserver-ttl 2h`), from 10m to 5h. Nothing can delete it early.

- The `ttl` must be longer than the 75m `minTimeLeft`, or the run stops with `invalid_resource_options` before it leases or creates anything.
- 5h stays the default on a laptop, because longer-lived sandboxes get reused more. CI runs with `ttl` 30m and `minTimeLeft` 25m (see "CI").
- `--testserver-ttl` doesn't combine with `--testserver-create=false` or the file's `create: false`.
- Reuse free pool sandboxes when you can.

**Errors.** storm's reasons for refusing a run, and what to do:

- `invalid_config` (exit 2): `storm.config.ts` can't be imported, has an unknown key, or a bad value. Fix the file; the message names the key.
- `missing_target` (exit 2): no team or project. Run from this directory, or pass `--scope`/`--project`.
- `invalid_resource_options` (exit 2): the merged Testserver pool options don't fit together, such as a `ttl` not longer than 75m. The message names where each value came from.
- `no_matching_tests` (exit 1): `vitest list` found no test for the arguments. Nothing was leased.
- `driver_plan_failed` (exit 1, with `driver: "vitest"` in its data): `vitest list` couldn't count the tests. vitest wasn't found or failed to start, didn't finish within 60s, exited other than 0 (the message ends with vitest's last stderr line, such as for an option only `vitest run` takes), or printed something other than a list of tests. Nothing was leased.
- `no_usable_sandboxes` (exit 1, `create: false` only): the pool has no usable sandbox on the build. Drop `create: false`, or check `pool list`.
- `sandboxes_not_created` (a warning): `create: false` ran on fewer sandboxes than planned.

### Prerequisites

- `bin sync` at the repo root (installs the pinned `storm` binary from `bin.toml`).
- `vercel login` with an account on the `vercel` team. storm mints `vercel/vercel` development OIDC tokens, for the pool and the runner, with the `vercel` on `PATH` (53.3.0 or newer).
- The base is HEAD's merge-base with local `main` or `origin/main`; storm never fetches.

### Runner

- The recipe is the `runner` key in `storm.config.ts`. Its scripts (toolchains, install, the turbo build of `vercel`) are in `src/runner-recipe/scripts.ts`.
- The recipe has no runner credentials. The install needs no npm login, because every package it installs is public.
- Runner snapshots are cached on this machine in `${XDG_STATE_HOME:-~/.local/state}/storm/runner/snapshots/` and kept for 7 days. Warm one with `storm snapshots build`.
- A sandboxed run saves a branch snapshot by default, because the recipe names no runner credential (see "Running", step 4). Only a later run on the same branch in the same checkout starts from it. The save resets the working tree to the base and empties `/tmp`, but keeps `.git`, ignored files such as `node_modules`, build outputs and the turbo cache, and whatever the run wrote to `$HOME`. A run under CI saves none.
- The runner sandbox is minted with the `scope` and `project` from `storm.config.ts`.
- `run.install` runs `pnpm install` only when `**/package.json`, `pnpm-lock.yaml`, or `pnpm-workspace.yaml` changed.

Running Vitest on this machine needs a locally built CLI (`pnpm turbo run build:package --filter=vercel`) and storm around it: `storm test --suite unsandboxed`. Plain `pnpm exec vitest run` has no run payload. Outside one, tests fail with `STORM_RUN is not set`.

## CI

`.github/workflows/storm-suite.yml` (job "Storm Suite") runs the lane on every pull request the lane's turbo task `test-storm` is affected by when its PR CI switch (`if:` on `jobs.changes`) is set to `true`, and always on manual `workflow_dispatch`. Flipping `true` ↔ `false` on that single line enables or disables pull request runs without changing `test.yml` (`Summary` allows skipped jobs).

- **When enabled on pull requests into main (required).** `test.yml` calls the workflow (`workflow_call`), and its required `Summary` gate needs the result. A failed test fails the pull request.
- **When enabled on other pull requests (not required).** `test.yml` runs only for pull requests into main. The workflow runs by itself for every other pull request, such as a stacked PR that targets its parent branch, and its result shows on the PR.
- A test that fails for a cause that isn't the pull request's change goes on the quarantine list (see "Quarantine").
- The Testserver build is the `stable` channel (`build` in `storm.config.ts`), not the newest build. vercel/front's "Cron - Promote Stable Testserver" workflow runs front's Testserver tests on the newest `main` build every 20 minutes, and promotes it to `stable` when they pass. This suite's tests don't decide the promotion, so a new `stable` build can still break them.

- It installs `storm` via `bin sync` (pinned in the root `bin.toml`, authenticated with GitHub Actions OIDC), builds the CLI on the GitHub runner, then runs `turbo run test-storm --filter=@vercel-internals/storm-suite -- --suite unsandboxed --credential github-actions --testserver-sandboxes 4 --testserver-ttl 30m --testserver-min-time-left 25m`. Turbo hands the arguments after `--` to the package script, and pnpm hands them to `storm test`:
  - `--suite unsandboxed`: Vitest runs on the GitHub runner (`launchMachine()`), not in a runner sandbox. `--credential github-actions` with the Vercel Sandbox runner is a usage error (exit 2).
  - `--credential github-actions`: storm requests the job's GitHub Actions OIDC token (the job has `id-token: write`), which Testserver trusts from this repository, and sends it as `x-vercel-trusted-oidc-idp-token`. It ignores `scope` and `project` from `storm.config.ts`.
- The job runs on `ubuntu-latest-32-core`, because Vitest and every `vercel` process run on the runner. CI passes `--testserver-sandboxes 4`, so each run uses 4 Testserver sandboxes and 16 Vitest workers, and the plan line ends `(--testserver-sandboxes)`. At 16 workers the longest test files (about 42s) set the run's length, so more sandboxes save little. The 2-vCPU `ubuntu-latest` starved at 32 workers: the first prompts timed out. storm creates each sandbox with a 30-minute TTL unless the pool has one with 25 minutes left. A laptop run still uses one sandbox per 4 test files, at most 8.
- Failure reports print inline in the job log; there are no artifacts. On GitHub Actions, Vitest's `github-actions` reporter also annotates failures.
- A failed test is retried once, whatever the failure (`retry: 1` in `vitest.config.mts`). The adapter ends a file's container only when the failure may come from Testserver, such as a failed factory call or API request, or a timeout; that retry runs on a new container. After any other failure, such as a failed assertion, the retry reuses the file's container. When the first attempt failed to start a container, the retry starts one again. Vitest's output marks a rescued test `(retry x1)`.
- `src/attempts-reporter.ts`, a Vitest reporter, prints a `storm-suite attempts {…}` JSON line for each test that failed or was retried, with every attempt's errors, so a failure a retry hid stays in the job log.

## Quarantine

`quarantine.ts` lists the tests whose failures don't fail the run. Use it for a test that fails for a cause that isn't the pull request's change, such as a flaky test, while someone fixes it.

- A quarantined test still runs, and is retried as any test is. When it fails, Vitest shows it as passed, and the run doesn't fail.
- The failure stays visible:
  - At the end of the run, `src/quarantine-reporter.ts` prints `Quarantined tests that failed: <n>`, with each test, its issue and its first error. On GitHub Actions it also writes a warning annotation for each test.
  - The test's `storm-suite attempts` line says `"state":"failed"` and names the issue in `quarantine`, with every attempt's errors.
- An entry names the test file (relative to this directory), and optionally a test or `describe` name with its suites', joined by a `>` with a space on each side. Without a name, the entry quarantines the whole file. Each entry also needs the GitHub issue that tracks the fix and the day it was added. `src/quarantine.test.ts` checks that each file and name exist.
- Add an entry in its own pull request, with the issue. Remove it in the pull request that fixes the test.
- The quarantine is in `src/quarantine-runner.ts`, Vitest's runner with one change: after a test's last attempt, a failure that `quarantine.ts` covers moves into the test's meta, and the test passes.

## Writing a test

Tests go in `test/commands/<name>/<action>.test.ts`, mirroring `internals/cli-core/test/unit/commands/<name>/`. Shared helpers go in `src/`, command-local ones in `test/commands/<name>/setup.ts`.

```ts
import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';

describe('project create', () => {
  test('creates the project on the server', async ({ login, cli, api }) => {
    const { team } = await login();
    const name = uniqueName('created');
    const r = await cli.run(['project', 'create', name]);
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v1/projects',
        query: { teamId: team.id },
        body: { name },
      },
    ]);
    const project = await api<{ accountId: string }>(`/v9/projects/${name}`);
    expect(project.accountId).toBe(team.id);
  });
});
```

- Call `login()` first. It seeds a user, a Pro team and a token (`seed.login`), and makes them the defaults for `cli` and `api`. `login({ project: { name, framework: null } })` adds a project with the fields `seed.project` takes, and `login({ team: { slug } })` fixes the team's slug. Seed anything else with `seed.user`, `seed.team`, `seed.project` and `seed.token`. `seed` is this package's seeder (`src/seed/seeder.ts`; see "Factory layer"):
  - `seed.project({ team, name, framework, buildCommand, rootDirectory, git: { org, repo } })`: `framework`, `buildCommand` and `rootDirectory` take a string or `null`; `git` links the project to a GitHub repository, with a random `repoId`.
  - `seed.token({ user, team, project, projectScope: 'project-only' })` seeds a project-scoped token, which gets 404 from `GET /v2/user`. Run as it with `as: token`.
  - For an entity `seed` can't make, such as a team on another plan, call a factory directly through the `factories` fixture: `factories.teams.build({...}, { stripe: false })`, as `seedTeamWithBilling` in `test/commands/teams/setup.ts` does. A factory that needs no field takes no argument: `factories.users.build()`. Don't call storm's `container.build`; `src/seed/ownership.test.ts` fails on it.
  - Vitest sets up only the fixtures a test destructures.
- `cli.run(args, opts?)` adds `--api`, `--token`, `--global-config` and `--scope <team slug>`. Pass `scope: null` to drop `--scope`; the default scope also steps aside when the arguments name `--scope`. `as` runs as another token. Check the exit code first, with stderr as the message: `expect(r.exitCode, r.stderr).toBe(0)`. `r.stdout` and `r.stderr` have ANSI codes removed, so assert on them directly; `r.rawStdout` and `r.rawStderr` keep the codes.
- `cli.globalConfigDir` is the `--global-config` directory, shared by every run in the test. The `cli` fixture writes `usedBefore: true` to its `config.json` before the test runs (`src/cli.ts`), so the CLI doesn't treat the user as new and offer the Vercel plugin, which waits up to 30s at a terminal. Read `config.json` with storm's `readGlobalConfig`, and replace it with `writeGlobalConfig`. A `config.json` without `usedBefore` also counts as used, so a test doesn't need to keep the key.
- `login.dpop({ token }, options?)` logs the CLI in with a saved DPoP login (`__VERCEL_FF_DPOP=1`, `src/dpop-login.ts`), in place of `--token`. In one step it seeds the login, writes `credentials.json` and saves the team as `currentTeam`. Later calls then default to `auth: 'none'`, so they pass no token. The result's `cli` runs with the flag on, so it reads the saved login: `const { cli } = await login.dpop(...)`. The `cli` fixture runs with the flag off, so the CLI reads only `auth.json`. Both share one session, so a later `login()` changes the identity of both. Pass `env: DPOP_ENV` on a call only to turn the flag on without a DPoP login. `token: 'bound'` seeds a CLI app token bound to the saved key (the `oauth2/*` factories), and `key: 'mismatched'` saves another key, whose proofs the server rejects (`jkt_mismatch`). `token: 'unbound'` saves the login's classic token, which Testserver rejects as DPoP, and `token: 'unknown'` saves a token Testserver doesn't know. The result's `dpop` is the saved login. `api()` still sends the classic token. `auth: 'flag'` passes the classic token with `--token` for one call, on either `cli`. `auth: 'saved'` saves it in `auth.json`, which the CLI reads only with the flag off, so use it with the `cli` fixture. Never print the saved login: `test/commands/whoami/dpop-setup.ts` has checks that don't.
- `auth` picks how a call authenticates. `'flag'`, the default, passes `--token`. `'saved'` saves the token in `<globalConfigDir>/auth.json` as `vercel login` does and passes no `--token`, so the CLI reads a saved `currentTeam`. `'none'` removes the login from `auth.json` and passes no token: a logged-out CLI. Under `'saved'` and `'none'` only the call's own `scope` sends `--scope`. Read and write the rest of `auth.json`, such as `userId` and `cachedUser`, with storm's `readAuthConfig` and `writeAuthConfig`.
- Check the writes the command sent with `expectApiWrites(r, [...])` from `src/requests.ts`. Pass `[]` for a command that shouldn't write.
  - It checks every POST, PUT, PATCH and DELETE in the run, in order, with nothing extra. Reads aren't checked: the CLI makes reads that aren't part of a command's behavior, such as extra `/v2/user` calls, and sends some of them concurrently.
  - `path` is a template without the query: a `:name` segment matches any one segment, as in `/v10/projects/:idOrName/env`. `params` checks the values of those segments.
  - `body` lists key fields and matches like `toMatchObject`: objects as a subset at every level, arrays in full. `query` checks only the keys it lists. `status` is optional.
  - On failure, the message lists the writes sent as `METHOD /path STATUS`.
- After a write, also check server state with `api(path)` (parsed JSON, throws on errors) or `api.raw(path)` (the `Response`). Both add `teamId` and the token. The request shows what the CLI asked for; server state shows what it achieved.
- `r.requests` has the proxy's records of the run, reads included, in arrival order. A request whose exchange hasn't ended is an open record (`open: true`, no status). After the CLI exits, the driver waits up to 1s for the proxy to end the invocation's open records; one still open after that stays open in the result. `requestLines(r.requests)` gives `METHOD /path STATUS` strings, with `open` for an open record and `unreachable` when Testserver couldn't be reached.
- Each record has `requestHeaders`, and `responseHeaders` once the answer's status arrived: an object of lowercase header names. A record keeps the name of every header. It shows the value of the standard headers that can't hold a secret (storm's `DEFAULT_RECORD_HEADERS`, such as `content-type`, `user-agent` and `date`), and of the CLI's `x-vercel-cli-session-id` (opted in via `proxySessionHeader` in `src/test.ts`). `authorization` shows its scheme, as `Bearer <token>` or `DPoP <token>`, and the cookie headers show cookie names. Every other value reads `<redacted>`, so a failed assertion can't print a secret from a header. To read another header's value, name the header for a file or a `describe` with `test.override({ recordHeaders: ['dpop'] })`. The list adds to the defaults, so name only the other headers the test reads. `test/commands/whoami/dpop.test.ts` checks the scheme this way. `test/commands/whoami/dpop-bound-token.test.ts` reads the `dpop` header's proof.
- Check local files with `listFiles(dir)` from `src/files.ts`: sorted relative paths, with empty directories ending in `/`. Assert the exact list with `toEqual` so unexpected writes fail, then parse the files that matter.
- Read or write `.vercel/project.json` with `readLink(dir)`/`writeLink(dir, link)` from `src/project-link.ts`. Name projects and directories with `uniqueName(prefix)` from `src/names.ts`, which is unique across containers.
- Your test shares a container with the other tests in its file. `login()` seeds a new user, team and token with random ids each time, which keeps tests apart. Don't rely on a fresh container.
- Set explicit unique names or ids on anything you read back, and on anything in a global namespace, such as domains and aliases. Factory defaults come from a fixed seed: they repeat across containers and continue in sequence within a shared one.
- By default a call runs as a script does: stdin ignored and `CI=1`, so the CLI never prompts. Pass `--yes`, or run it at a terminal.
- `terminal: true` runs the CLI as a person does: piped stdin, `FORCE_TTY=1` and no `CI`, so it prompts. With `cli.run`, stdin closes at once, so a prompt reads the end of its input. Without `CI`, spinners animate: their frames end in `\r`, not a newline, so match a spinner's text with a pattern, not a whole line.
- `await cli.interact(args, opts?, async session => { ... })` starts the CLI and hands the running invocation to the block. When the block returns, the driver closes stdin, waits for the exit, and returns the same result as `cli.run`. When the block throws, the driver kills the CLI and rethrows.
  - `await session.waitFor(text | RegExp, { timeoutMs? })` resolves with the matched text once it appears in stdout and stderr combined, ANSI stripped, after the previous match. It rejects after 10s, or when the CLI exits first.
  - With `terminal: true`, `session.press('enter' | 'down' | 'up' | 'escape' | …)` and `session.type(text)` send keys.
  - `await session.stop(signal?)` sends SIGINT (as Ctrl+C does) or SIGTERM, sends SIGKILL if the CLI is still running 10s later, and returns the result with `stopped: true`. `exitCode` is `null` when a signal ended the process, and `signal` names it.
  - Wait for each prompt before answering it, and answer every prompt. Closing stdin cancels a prompt still open: the CLI prints `Canceled.` and exits 1 (#2223).
  - A command that runs until stopped, such as `vercel dev`, needs `stop()` in the block: `waitFor` the ready line, `fetch` the URL it prints, then `stop()`. Without `terminal: true` it runs with no TTY.
- `env: { PATH }` on a call replaces the host's `PATH` for that call, as `test/commands/open/index.test.ts` does. To check a URL the CLI opens in a browser, put the stub opener of `src/opener.ts` first on that `PATH` (`stubOpener(dir)`), and read what it got with `openedUrls(stub)`. The CLI opens nothing under `CI`, so such a run may need `terminal: true`. The driver refuses the other variables it sets itself (`HOME`, `CI`, `FORCE_TTY` and so on), and `VERCEL_TOKEN`, in a call's `env`. Every invocation gets `VERCEL_TEST_KEYRING_UNAVAILABLE=1`, which keeps the CLI off the OS keyring.
- Check the command's telemetry with `src/telemetry.ts`. Run the call with `env: TELEMETRY_DEBUG_ENV`, which sets `VERCEL_TELEMETRY_DEBUG=1`, so the CLI prints its events to stderr instead of sending them. `expectTelemetryEvents(r, [{ key: 'option:format', value: 'json' }])` asserts the command's own events (subcommand, arguments, options, flags and outputs) in order, as the unit tier's `toHaveTelemetryEvents` does. The global options and the per-run events, such as `version`, aren't part of it. `withoutTelemetry(r.stderr)` gives stderr without the event lines.
- Use `env add --type config` when a test checks pulled values; the default secret type pulls as `[SENSITIVE]`.
- No sleeps. Wait on server state with `expect.poll(() => api(...))`.
- Seed inside each test, starting with `login()`. Don't share seeded data through `beforeAll`.
- When Testserver can't serve an endpoint the command needs, answer it with a `proxy.fault` rule in vercel/api's format, and say why in a comment. Check the CLI's requests, output and exit code; there is no server state to check. `test/commands/tokens/setup.ts` (token list and revoke) and `answerCreate` in `test/commands/teams/setup.ts` (team creation) do this.
- Pin what the CLI does today, even when it looks like a bug. Adding a Testserver test should add zero risk, so it never changes CLI behavior. File the suspected bug as a GitHub issue, link it from the test's comment, and decide the fix with the team in a follow-up.

Each new container warms `api-user`, `api-teams`, `api-projects` and `api-environment` (`WARM_SERVICES` in `src/test.ts`) before its first test gets it, which takes about 2s. The first CLI command in a file's container still takes about 10s while other services cold-start; commands in the file's later tests are warm. Tests time out at 120s. A single invocation is killed after 45s (`timeoutMs` overrides it), and any CLI process still running when a test times out is killed too.

### Several teams

`login({ teams: [...] })` puts the user on extra teams, each a Pro team the user owns with a `<prefix>-<8 hex>` slug, named for its slug. The result's `teams` lists them in order.

- `token: 'team'` (the default) sets the token's `teamId` to the main team; `token: 'user'` sets none, like a `vercel login` token. Either way the token keeps the user scope, which opens every team that doesn't enforce SAML. vercel/api lists the user's other ordinary teams as not limited for either: `getTeamAccessLimitedState` (`packages/user-auth/team-limited.ts`) returns early when the user can read the team, so the token's `teamId` never decides.
- The token is a classic token, not the OAuth app token `vercel login` issues (`type: 'app-token'`), which the factory can't build. vercel/api checks an app token's team access on a separate path, so these tests cover `--token` and `VERCEL_TOKEN` users, mostly CI, not people who ran `vercel login`.
- `saml: true` makes the extra team SAML-enforced, with an active Okta SAML connection, so the team shows as limited and team-scoped requests get the SAML 403. `samlScope: true` gives the token a SAML scope for it (`packages/auth/token-scope.ts`).
- The main team stays the default for `--scope`. Pass `scope: null` when the CLI should pick or ask for a team.
- The CLI drops a saved `currentTeam` whenever `--token` is passed (`src/index.ts`). A test that needs it runs with `auth: 'saved'` and `scope: null`. `src/saved-team.ts` has both: `saveCurrentTeam(cli, team)` writes the team to `config.json`, and `SAVED_TEAM` is the run options. A stale id, such as `{ id: 'team_gone' }`, seeds a team the user has left. `runFlags(cli, proxy)` gives the flags such a run repeats in a suggested command.
- `seed.user` and `seed.login` seed northstar users: there is no personal account, so team pickers list only teams. `seed.teamlessUser()` seeds a user on no team.
- Under the default `auth: 'flag'`, when the CLI needs a re-login, such as for a SAML team, it fails with `... the token provided via \`--token\` does not have access` instead of starting the device flow.

## Factory layer

The factory layer is the code that seeds Testserver containers. This repository owns it, in `src/seed/`:

- `factories.ts`: the factory client, shaped like vercel/front's `@pyra/testing-factories` client: `factories.teams.build(data, options)` and `factories.tokens.tokens.build(data)`. `createFactories(container)` makes one, and `src/test.ts` gives it to tests as the `factories` fixture. `data` is optional when the factory needs no field. Unlike front's client, each call is checked against its definition. `factoriesFor(container, tree)` makes a client for another tree of definitions.
- `definitions.ts`: the factory definitions. They are zod schemas for vercel/api Testserver factories: `users`, `teams`, `projects`, `tokens/tokens`, `oauth2/apps`, `oauth2/dpopTokens` and `vercelCi/invocations`, shaped like their paths (`definitions.tokens.tokens`). `OAUTH2_CHECKED_AGAINST` is the vercel/api commit the `oauth2/*` definitions were checked against. The doc comment on each definition says what vercel/api does with each field. `CHECKED_AGAINST` is the vercel/api commit the definitions were last checked against.
- `definition.ts`: the definition type, `defineFactory`, and the types `FactoryInput`, `FactoryOutput` and `FactoryOptionsOf`.
- `build.ts`: the checking helper under the client, `build(container, definition, data, options?)`. It checks the input and the options against the definition, sends the call, and checks the response against the definition. It throws `FactoryInputError` before it sends anything, and `FactoryOutputError` when the response doesn't match.
- `seeder.ts`: the seeder over the client: `seed.user`, `seed.teamlessUser`, `seed.team`, `seed.project`, `seed.token`, `seed.dpopToken` and `seed.login`, and their types (`Seeder`, `Login`, `SeededUser` and the rest). `seed.dpopToken` seeds the Vercel CLI's OAuth app and a DPoP-bound token (the `oauth2/*` factories). `src/test.ts` gives it to tests as the `seed` fixture, in place of storm's.

storm only carries the call. `build` sends it with storm's `container.buildUntyped`, which records it in `container.factoryCalls` for the failure report, hides its tokens, and throws storm's `TestserverCallError` when Testserver fails it. Unit tests (`src/seed/*.test.ts`) check the client and the requests the seeder sends over a stub container. The Testserver tests in `test/seed/` check what the factories and the seeder leave in a real container. They run in the required lane, so they catch a vercel/api change that breaks a factory.

**To add a field or a factory:**

1. Add the field to the definition's strict `input` in `definitions.ts`, or add a new definition with `defineFactory` to `definitions`, at the key path of its factory path. The client picks it up from there. An unknown input field is refused before anything is sent, because Testserver may ignore it.
2. Check the field against the factory's source in vercel/api, and say in the doc comment what the factory does with it.
3. If the seeder sets it, add it in `seeder.ts`, with a unit test of the request in `src/seed/seeder.test.ts`.
4. Add a test in `test/seed/` that seeds it and reads it back through the API.

**The output rule.** A definition's `output` declares only the fields that code outside the seed tests reads, such as an id or a token's secret. Other fields pass through untyped. Every declared field is one more way for a vercel/api change to fail every test. To check another field, read it back through `api()`.

**When a vercel/api change breaks a factory.** Every test that seeds fails, often with `FactoryOutputError`, which names the factory, the field and the `CHECKED_AGAINST` commit. Fix the definition or the seeder here, in one pull request, and set `CHECKED_AGAINST` to the short commit of the Testserver build the suite passed on (the end of its build name, `<UTC time>__<short commit>`).

**Why `buildUntyped` and this package's zod.** storm depends on its own zod, so two copies of zod are installed. storm's `defineFactory` and `container.build` are typed with storm's zod. A schema from this package's zod passed to them makes `tsc` compare the two zod type trees, and `tsc` runs out of memory. So the definitions use this package's zod, and only plain data goes to storm, through `container.buildUntyped`. Don't pass a definition or a schema to a storm function. `src/seed/ownership.test.ts` fails when a file imports the seeder, storm's `factories`, `defineFactory` or a seed type from `#storm/testserver-sdk`, or calls `container.build(`.

## Layout

- `src/`:
  - `attempts-reporter.ts`: the Vitest reporter that prints a line for each failed or retried test.
  - `quarantine.ts` (entry matching), `quarantine-runner.ts` and `quarantine-reporter.ts`: the quarantine (see "Quarantine"). `quarantine-fixture/` is a small Vitest project that `quarantine-runner.test.ts` runs.
  - `runner-recipe/scripts.ts`: the runner recipe's scripts: toolchains, install, the turbo build of `vercel`.
  - `seed/`: the factory layer (see "Factory layer"): `factories.ts`, `definitions.ts`, `definition.ts`, `build.ts` and `seeder.ts`.
  - `test.ts`: the package's `test`: the storm Vitest adapter's, with the vercel-internal fixtures. It adds `factories`, the factory client over `container`, and `seed`, this package's `Seeder` over `factories` (`seed/seeder.ts`). `test` is typed as `CliTest`, the adapter's type with these fixtures. It overrides the adapter's `warmServices` with `WARM_SERVICES` and `proxySessionHeader` with `VERCEL_CLI_SESSION_ID_HEADER`:
    - `cli`: storm's Vercel CLI driver (`#storm/testserver/vercel-cli`) itself. It acts as the current login through `vercel.actAs`, so it passes the login's token and `--scope <its team>`, and runs in the driver's `<home>/work` unless a call names a `cwd`. `cli-binary.ts` picks the `vercel` it runs: the workspace `vercel` package's `dist/vc.js`, or `VERCEL_CLI_TEST_BINARY`.
    - `login`: `login.ts`, the wiring: `seed.login(options)`, then `cli.actAs(result)`, and the result becomes `api()`'s current login. It takes `seed.login`'s options and returns its `Login` unchanged. `login.dpop(dpop, options?)` calls `saveDpopLogin` (`dpop-login.ts`), then `cli.actAs(result, { auth: 'none' })`, and adds the saved login to the result as `dpop` and `cli.withEnv(DPOP_ENV)` as `cli`.
    - `api`: `api.ts`, reads as the current login over `container.fetch`.
  - `cli.ts`: `startCli`, the driver the `cli` fixture starts, with `usedBefore: true` in its `config.json`.
  - `dpop-login.ts`: the DPoP login `login.dpop(...)` saves: chooses or seeds the token (`seed.dpopToken` for `token: 'bound'`), writes `credentials.json` with a software key and no refresh token, saves `currentTeam`, and exports `DPOP_ENV`, the `env` that turns the flag on: `login.dpop`'s `cli` has it, and a call can pass it without a DPoP login.
  - `requests.ts`, `files.ts`, `link.ts`, `project-link.ts`, `names.ts`, `telemetry.ts`, `saved-team.ts`, `opener.ts`: helpers the tests share.
- `storm.config.ts`: storm's settings for the lane and the runner recipe.
- `quarantine.ts`: the quarantine list.
- `test/`: the Testserver tests (`vitest.config.mts`). `test/seed/` tests the factory layer. Unit tests are `src/**/*.test.ts` (`pnpm test-unit`).

**Parallelism.** Vitest runs 4 workers per sandbox (the adapter's `testserverWorkers()`). The adapter gives each worker `sandboxes[(VITEST_POOL_ID - 1) % N]`. Tests in a file run one at a time, so with one sandbox per 4 files every file starts at once, and the run takes about as long as its slowest file.

**Container scope.** By default the adapter shares one container across a test file's tests (`CONTAINER_SCOPE = 'file'`), labeled with the file's path. The file's first test that asks for `container`, `seed` or `proxy` starts it. It's ended after a failed test that used it, so the next test starts a new one, and when the file finishes. `test.override({ containerScope: 'test' })` in a file or `describe` gives each test its own; no file needs it today. storm's `startContainer` retries a failed start once after 250ms, under a fresh test id, with 15s per attempt. It retries also when the end of the failed start's container loses its connection, such as with `ECONNRESET`. A start that still fails isn't kept, so the file's next test tries again. The test's retry tries again too: the adapter sets the container up again in a test's first retry after a failed start, which Vitest before 5.0.4 doesn't do for a fixture whose setup threw (vitest-dev/vitest#11237). A second retry would get no container, but `retry: 1` allows only one.

**Failures.** A failed test prints:

- storm's container report:
  - test id and sandbox
  - container activity: this test's factory calls and the API requests from `api()` (`container.fetch`), merged in order
  - the test's slice of the container log, at most 50 records
  - the container output URL, `<testserverUrl>/raw?testId=<id>`
  - a line about the shared container
- storm's proxy report: the requests it received
- storm's Vercel CLI driver report: each invocation, with the default identity's `--token <token>` and `--scope <slug>`, its proxy requests by session id, and its output. The header says `(interactive)`, `(terminal)`, `(saved login)` or `(logged out)` for an invocation run that way.

Tokens read `<token>` throughout, including the factories' `sysToken` and `deploymentSecret` fields.

There are no `.results` artifacts and no progress reporter yet.

## Differences from the former `packages/cli` harness

- No scope check after seeding. The harness reads `/v2/user/authenticate` after each token; if the factories' read-after-write contract broke, the test's first request fails instead, and the failure report shows it.
- Every seeded team is Pro and named for its slug.
- The CLI runs in one `<home>/work` directory per test, shared by its invocations, unless a call names a `cwd`.
- A SAML scope (`samlScope`) no longer needs a user-wide token: `seed.login` keeps the user scope either way, and `token: 'user'` only drops the token's `teamId`.

## storm version

The `storm` CLI binary (`0.23.1`) is installed from `bin` and pinned in the root `bin.toml` (not an npm dependency). The companion runtime, Vitest, and Testserver SDK is the zero-dependency public `@cnc-tools/storm-sdk` package (`0.1.0`), from `vercel-labs/cnc`.

`0.14.1` places invoker-owned flags before `--`, adds immutable default `env` handles (`VercelCliOptions.env` and `cli.withEnv`, with `null` unsets), and makes the Vitest proxy's session-id header opt-in via `proxySessionHeader` (`src/test.ts` sets `VERCEL_CLI_SESSION_ID_HEADER`) (vercel-labs/cnc#1072).

`0.14.0` replaces the `authorization`, `userAgent` and `sessionId` fields of a request record with `requestHeaders` and `responseHeaders`. A record shows header values only for a default list and the headers `recordHeaders` names. It also hides the token of a `DPoP` request in records and in `proxy.redact`, as storm did before only for `Bearer` (vercel-labs/cnc#1057).

`0.11.0` saves a branch snapshot by default after a sandboxed `storm exec` or `storm vitest` run that exits 0, once per commit. `--save-snapshot[=false]` and the runner recipe key `saveSnapshot` force the save or turn it off. A run saves nothing by default under CI, with `--keep-sandbox` above 0, with a detached HEAD, or when the recipe's install or build names a runner secret (vercel-labs/cnc#902). This suite's recipe names no runner secret, so local sandboxed runs save one. `startContainer` tries a second start when the end of a failed start's container loses its connection, and the Vitest adapter starts a container again in a test's first retry after a failed start (vercel-labs/cnc#908). That works with any `retry`, so it covers this suite's `retry: 1`, not only `testserverTransientRetry`. `0.11.0` also adds `storm story run` (vercel-labs/cnc#877), which this suite doesn't use.

`0.10.0` moves the Testserver parts of storm into its Testserver extension. The Testserver SDK types (`Container`, `Seeder`, `Login`, `ContainerProxy`, `ProxyRequestRecord` and the rest) move from `#storm/sdk` to `#storm/testserver-sdk` (vercel-labs/cnc#843). The Vitest adapter moves from `#storm/vitest` to `#storm/testserver/vitest`, and `testserverWorkers` to `#storm/testserver/vitest/config`. The Vercel CLI driver moves from `#storm/vercel-cli` to `#storm/testserver/vercel-cli` (vercel-labs/cnc#875). The run payload is version 3: a command reads the Testserver pool's section with `readRunPayload().get(testserverConnection)` from `#storm/testserver/connection`, and a runner recipe's `vcpus` reads its options with `run.get(testserverPool)` (vercel-labs/cnc#817, #818, #872). The run's test summary counts only results from `stormReporter()` (`#storm/vitest/config`), so `vitest.config.mts` lists it. `--local` is `--unsandboxed` (vercel-labs/cnc#835), `--testserver-no-create` is `--testserver-create=false` (vercel-labs/cnc#777), and `storm pool` is `storm ext testserver pool` (vercel-labs/cnc#725). `testserverConnectionRetry` is `testserverTransientRetry` in `#storm/testserver/vitest/config`, which also retries a call to a container Testserver had stopped. The build bundles clinkr (vercel-labs/cnc#812), so it no longer depends on `@vercel/clinkr`.

`0.9.1` bundles the storm CLI code in its published dist (vercel-labs/cnc#755), loads the CLI runtime context and storm resources only when a command runs (vercel-labs/cnc#753), keeps file-scoped containers after a test fails for a reason other than Testserver (vercel-labs/cnc#756), and depends on `@vercel/clinkr` `0.10.1`. `0.9.0` adds `runner.secrets` (vercel-labs/cnc#736), which gives the install its npm token, and renames the runner recipe's `snapshot.warm` to `snapshot.prebuild`, with no alias. It drops `@cnc-tools/cli-kit`, which moved into `@vercel/clinkr` (vercel-labs/cnc#726). cnc also publishes each release as the public `@cnc-tools/storm`, and published storm only under that name before 0.8.0, and as `@cnc-tools/teststorm` before 0.5.0 (vercel-labs/cnc#636): the binary is `storm`, the config file is `storm.config.ts` and the run payload variable is `STORM_RUN`. `0.6.0` is the first release with vercel-labs/cnc#633 and #634: #633 adds the `--testserver-sandboxes`, `--testserver-build`, `--testserver-min-time-left`, `--testserver-ttl` and `--testserver-no-create` flags, and with them `--set` no longer takes a `resources.testserverPool` option; #634 renames `storm run` to `storm exec` and adds `storm vitest`, which counts the tests and sizes the run itself. `pnpm test-storm` runs `storm vitest`, in place of the `src/test-teststorm.ts` wrapper that counted the tests and ran `teststorm run`. `0.4.1` adds final results that carry each test's errors and output, `teststorm runs list`, `teststorm runs show` and `teststorm runs logs`, a terminal width for the Vercel CLI driver, a verbose invocation printer, and agent skills that `teststorm skills list` and `teststorm skills get <name>` print. `0.4.0` gives each resource its own config (vercel-labs/cnc#532): `resources.testserverPool` in `teststorm.config.ts`, and `--set resources.testserverPool.<option>=<value>` in place of `teststorm run`'s `--sandboxes`, `--ttl`, `--min-time-left`, `--build` and `--no-create`. It also has `testserverConnectionRetry` (vercel-labs/cnc#508). Since `0.3.0` it has the driver's `run`/`interact` verbs with `terminal` (in place of `start`, `spawn` and `done()`), the `auth` modes, teamless users, team members with their own `createdAt`, proxy fault rules, and keyring isolation.

- storm's Testserver SDK still exports a seeder, factory definitions and `container.build`, and its Vitest adapter still defines `seed`. This suite uses none of them: see "Factory layer".
- Code imports the companion SDK through `#storm/*`, which `imports` in `package.json` maps to `@cnc-tools/storm-sdk/*` (except `storm.config.ts`, which imports `@cnc-tools/storm-sdk/config` directly so `storm` can load it).
- `@vercel/storm` is restricted on npm, and CI's `pnpm install` has no npm login, so the suite depends on the public zero-dependency `@cnc-tools/storm-sdk` (which ships no `storm` binary and therefore never shadows `bin`'s `storm`). No install, in CI or in the runner, needs an npm login. `minimumReleaseAgeExclude` lists `@cnc-tools/storm-sdk`, because the suite takes a cnc release before it is two days old.
- To update the `storm` binary pin, check the latest commit with `bin info storm --json` and update the commit SHA in the root `bin.toml`.

## Follow-up

- Add `.results` artifacts and a progress reporter, if the failure reports aren't enough.
