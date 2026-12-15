// Quarantine for the Storm Suite: a failure of a test on the list in
// `quarantine.ts` doesn't fail the run. `quarantineFailure` runs in each
// Vitest worker after a test's last attempt (`src/quarantine-runner.ts`). It
// moves the errors of a quarantined test that failed into the test's meta and
// marks the test passed. The reporters read the meta, so the failure stays in
// the job log.
//
// Runs unbuilt under Node's type stripping: erasable TypeScript only.
import { relative, sep } from 'node:path';
import type { RunnerTask, TestError } from 'vitest';

/** One entry on the quarantine list. */
export interface QuarantineEntry {
  /** The test file, relative to the package directory, with `/` separators. */
  readonly file: string;
  /**
   * The test's name with its suites', joined by ` > `, or a prefix of it
   * that ends at a name, such as a `describe`. Without it, every test in
   * `file` is quarantined.
   */
  readonly test?: string;
  /** The GitHub issue that tracks the fix. */
  readonly issue: string;
  /** The day the entry was added, `YYYY-MM-DD`. */
  readonly since: string;
}

/** What a quarantined test that failed keeps in its meta. */
export interface QuarantinedFailure {
  readonly issue: string;
  /** The errors the test failed with, oldest first. */
  readonly errors: readonly TestError[];
}

declare module 'vitest' {
  interface TaskMeta {
    /** Set when the test failed and is quarantined: its failure doesn't fail the run. */
    quarantine?: QuarantinedFailure;
  }
}

/** The entry that quarantines the test `testName` in `file`, if one does. */
export function quarantineEntry(
  entries: readonly QuarantineEntry[],
  file: string,
  testName: string
): QuarantineEntry | undefined {
  return entries.find(
    entry =>
      entry.file === file &&
      (entry.test === undefined ||
        testName === entry.test ||
        testName.startsWith(`${entry.test} > `))
  );
}

/**
 * When `task` is a test that failed and an entry in `entries` quarantines it,
 * moves its errors to `task.meta.quarantine` and marks it passed. `root` is
 * the directory the entries' files are relative to.
 */
export function quarantineFailure(
  task: RunnerTask,
  root: string,
  entries: readonly QuarantineEntry[]
): void {
  const result = task.result;
  if (task.type !== 'test' || result?.state !== 'fail') return;
  const file = relative(root, task.file.filepath).split(sep).join('/');
  const entry = quarantineEntry(entries, file, task.fullTestName ?? task.name);
  if (entry === undefined) return;
  task.meta.quarantine = { issue: entry.issue, errors: result.errors ?? [] };
  result.state = 'pass';
  delete result.errors;
}
