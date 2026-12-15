import { testserverWorkers } from '#storm/testserver/vitest/config';
import {
  stormVitestReporter,
  stormVitestSequencer,
  stormVitestSetupFile,
} from '#storm/vitest';
import { defineConfig } from 'vitest/config';
import { requireTestserver } from './src/require-testserver.ts';

// The Testserver lane. Run it with `pnpm test-storm` (see README.md); outside
// one, tests fail with `STORM_RUN is not set`. A run that holds no
// Testserver sandbox stops here, before any test.
requireTestserver(process.env);

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    pool: 'forks',
    isolate: true,
    fileParallelism: true,
    // 4 workers per Testserver sandbox in the run, 4 outside one.
    maxWorkers: testserverWorkers(),
    // Retry a failed test once, whatever the failure. The adapter ends a
    // file's container only when the failure may come from Testserver (a
    // failed factory call or API request, or a timeout), so that retry runs
    // on a new container; after a failed assertion it reuses the container.
    // The attempts reporter below keeps the first attempt's errors in the
    // job log.
    retry: 1,
    // Vitest's runner, plus the quarantine: a failure of a test on the list
    // in `quarantine.ts` doesn't fail the run (`src/quarantine.ts`).
    runner: './src/quarantine-runner.ts',
    // storm's setup file reports each file's start and finish and each test
    // attempt, and its sequencer keeps only a runner sandbox's own test files
    // when storm deals them out. Both do nothing outside a storm run.
    setupFiles: [stormVitestSetupFile()],
    sequence: { sequencer: stormVitestSequencer() },
    testTimeout: 120_000,
    hookTimeout: 120_000,
    // `src/attempts-reporter.ts` prints a line for each failed or retried
    // test, so a failure a retry hid stays in the job log.
    // `src/quarantine-reporter.ts` lists the quarantined tests that failed,
    // which the other reporters show as passed. `stormVitestReporter()`
    // records each test's final result for storm's summary and run
    // directory, and prints nothing. On GitHub Actions, `github-actions` also
    // annotates the failures.
    reporters: [
      'default',
      './src/attempts-reporter.ts',
      './src/quarantine-reporter.ts',
      stormVitestReporter(),
      ...(process.env.GITHUB_ACTIONS === 'true' ? ['github-actions'] : []),
    ],
  },
});
