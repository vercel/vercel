// The unit-test config plus storm's Vitest wiring, for runs under `storm test`
// (`pnpm test-unit-storm`). `stormVitestConfig()` adds storm's reporters (a
// result for each test in `storm runs show`), its setup file (each file's start
// and finish and each attempt), and its sequencer (with `--file-lists`, each
// runner sandbox runs only its own list). Outside a storm run it adds nothing.
// The normal config (vitest.config.mts) stays without it, so local and CI runs
// do not change.
import { stormVitestConfig } from '@cnc-tools/storm-sdk/vitest';
import { mergeConfig } from 'vitest/config';
import baseConfig from './vitest.config.mts';

export default mergeConfig(baseConfig, {
  test: {
    // Root vitest.config.mts sets 12m timeouts for E2E/integration tests.
    // Storm runs Vitest directly on test/unit/ (bypassing scripts/test.mjs's
    // chunk watchdog), so tighten the default here to fail fast on hung unit
    // tests instead of stalling a sandbox for 40+ minutes.
    testTimeout: 2 * 60 * 1000,
    hookTimeout: 2 * 60 * 1000,
    ...stormVitestConfig(),
  },
});
