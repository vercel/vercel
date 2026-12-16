// The Storm Suite's quarantine list. A quarantined test still runs, and
// the job log still shows its failure, but the failure doesn't fail the run.
// `src/quarantine-runner.ts` reads this list.
//
// Add an entry only with a GitHub issue that tracks the fix. Remove the entry
// in the pull request that fixes the test.
import type { QuarantineEntry } from './src/quarantine.ts';

export const QUARANTINE: readonly QuarantineEntry[] = [
  {
    file: 'test/commands/link/picker.test.ts',
    test: 'link with a TTY',
    issue: 'https://github.com/vercel/vercel-internal/issues/2618',
    since: '2026-11-03',
  },
];
