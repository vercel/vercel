// storm's settings for the CLI unit tests (test/unit/), run with
// `pnpm test-unit-storm` (`storm test`). storm (0.23+) loads this file as
// plain data: no functions, and imports of storm's config module and relative
// local files only.
//
// The default runner (and `node24` suite) reuses the Testserver lane's name,
// snapshot, and run steps (internals/storm-suite/src/runner-recipe/scripts.ts),
// so both lanes start from one runner snapshot per base: the toolchains,
// `pnpm install`, and a full CLI build. Warm it ahead of a run with
// `storm snapshots build`. `node20` and `node22` suites install Node 20 and
// Node 22 into their own snapshots so CI can test every supported Node major
// version on Linux. It sets no resources: the unit tests need no Testserver.
//
// `sandboxes.max` lets a run spread the tests over up to 8 runner sandboxes,
// all started from that snapshot: `pnpm test-unit-storm --sandboxes 8` (or
// `auto`). Without `--sandboxes`, a run uses one. `partitioning: 'driver'`
// gives runner sandbox i of N `vitest run ... --shard i/N`, so nothing runs on
// this machine before the run: file partitioning would list the test files
// here with `vitest list`, and vitest.config.mts loads only after a local
// build of the workspace packages. `vitest.storm.config.mts` adds storm's
// reporters, so `storm runs show` has a result for each test.
//
// `pnpm test-unit` wraps Vitest in scripts/test.mjs, which storm doesn't
// recognize as a test runner, so `storm exec --sandboxes 8 -- pnpm test-unit`
// refuses. The wrapper reads VITEST_SHARD, so shard it by hand instead:
// `storm exec --sandboxes 8 -- env 'VITEST_SHARD={sandbox+1}/8' pnpm test-unit`.
import { defineConfig, vercelSandbox } from '@cnc-tools/storm-sdk/config';
import {
  nodeRunnerSnapshot,
  RUNNER_NAME,
  RUNNER_RUN,
  RUNNER_SNAPSHOT,
} from '../storm-suite/src/runner-recipe/scripts.ts';

export default defineConfig({
  scope: 'vercel-internal-playground',
  project: 'vercel-internal-storm',
  driver: 'vitest',
  args: ['--config', 'vitest.storm.config.mts', 'test/unit/'],
  runner: vercelSandbox({
    name: RUNNER_NAME,
    snapshot: RUNNER_SNAPSHOT,
    run: RUNNER_RUN,
    cwd: 'internals/cli-core',
    // Each runner sandbox repeats the install (when changed) and the
    // incremental CLI build before its share of the tests; 16 vCPUs gives
    // Vitest 15 workers per sandbox on ARM64.
    vcpus: 16,
    sandboxes: { max: 8, partitioning: 'driver' },
  }),
  suites: {
    node24: {},
    node22: {
      runner: vercelSandbox({
        name: 'vercel-cli-unit-node22',
        snapshot: nodeRunnerSnapshot(22),
      }),
    },
    node20: {
      runner: vercelSandbox({
        name: 'vercel-cli-unit-node20',
        snapshot: nodeRunnerSnapshot(20),
      }),
    },
  },
});
