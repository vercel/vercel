// The Testserver lane's Vitest runner: Vitest's own, plus the quarantine in
// `src/quarantine.ts`. Vitest calls `onAfterRunTask` after a test's last
// attempt, retries included, and before it reports the result.
import { type RunnerTask, TestRunner } from 'vitest';
import { QUARANTINE } from '../quarantine.ts';
import { type QuarantineEntry, quarantineFailure } from './quarantine.ts';

/** A Vitest runner class that quarantines the tests `entries` lists. */
export function quarantineRunner(
  entries: readonly QuarantineEntry[]
): typeof TestRunner {
  return class QuarantineRunner extends TestRunner {
    override onAfterRunTask(task: RunnerTask): void {
      quarantineFailure(task, this.config.root, entries);
      super.onAfterRunTask(task);
    }
  };
}

export default quarantineRunner(QUARANTINE);
