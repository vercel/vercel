import { defineConfig } from 'vitest/config';

// `src/quarantine-runner.test.ts` runs Vitest on this directory: one
// quarantined test that fails, one that passes on its retry, and one test
// that fails without quarantine.
export default defineConfig({
  test: {
    include: ['*.fixture.ts'],
    runner: './runner.ts',
    retry: 1,
    reporters: [
      'default',
      '../attempts-reporter.ts',
      '../quarantine-reporter.ts',
    ],
  },
});
