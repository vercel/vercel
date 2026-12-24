// storm's settings for this lane. `storm test` and `storm ext testserver
// pool create` read this file when run from this directory (or below it), and a
// flag overrides it. storm (0.23+) loads it as plain data: no functions, and
// imports of storm's config module (by its package name, not the `#storm/*`
// alias) and relative local files only.
//
// `driver: 'vitest'` runs `vitest run` with `vitest.config.mts`. `testPlan`
// counts the test files on this machine before the run, so a filter that
// matches nothing stops with `no_matching_tests`, and the Testserver pool
// sizes the run from the count.
//
// `resources.testserverPool` gives every run a Testserver side. Its
// `sandboxes` is left out on purpose: without it, storm sizes each run from
// the test count, one sandbox per 4 test files, at most 8. Setting it here
// would turn that off; `--testserver-sandboxes <n>` overrides it for one run.
// `build` is Testserver's `stable` channel, which is storm's default too; it's
// set here so the choice is on record, because a required check must not pick
// up a new Testserver build by itself. vercel/front's "Cron - Promote Stable
// Testserver" workflow (`.github/workflows/cron-promote-stable-testserver.yml`)
// runs front's Testserver tests on the newest `main` build every 20 minutes,
// and promotes it to `stable` when they pass.
//
// `runner` is where a run goes by default: a runner sandbox from a snapshot of
// the merge-base with the toolchains, `pnpm install` and a full CLI build,
// then on each run an install (when manifests or lockfile changed) and an
// incremental build, and the command in this directory. The `unsandboxed` suite
// (`pnpm test-storm --suite unsandboxed`) runs Vitest on this machine instead,
// against a locally built CLI; CI uses it, because its `--credential
// github-actions` works only there.
import {
  defineConfig,
  launchMachine,
  vercelSandbox,
} from '@cnc-tools/storm-sdk/config';
import {
  RUNNER_NAME,
  RUNNER_RUN,
  RUNNER_SNAPSHOT,
  RUNNER_VCPUS,
} from './src/runner-recipe/scripts.ts';

export default defineConfig({
  scope: 'vercel-internal-playground',
  project: 'vercel-internal-storm',
  driver: 'vitest',
  testPlan: true,
  resources: {
    testserverPool: { build: 'stable', minTimeLeft: '75m' },
  },
  runner: vercelSandbox({
    name: RUNNER_NAME,
    snapshot: RUNNER_SNAPSHOT,
    run: RUNNER_RUN,
    cwd: 'internals/storm-suite',
    // 2 vCPUs per Testserver sandbox in the run, from 8 (the CLI build's
    // floor) to 16. A run without a Testserver side gets the minimum.
    vcpus: RUNNER_VCPUS,
  }),
  suites: {
    unsandboxed: { runner: launchMachine() },
  },
});
