// A Vitest reporter that prints one JSON line for each test that failed or
// was retried, with the errors of every attempt. A test that a retry rescued
// passes, so Vitest's other reporters show at most `(retry x1)` for it; this
// line keeps the first attempt's error in the job log. A quarantined test
// that failed (`src/quarantine.ts`) is reported as passed too; its line says
// `failed`, with its errors and its issue.
//
// Runs unbuilt under Node's type stripping: erasable TypeScript only.
import { relative, sep } from 'node:path';
import type { Reporter, TestCase } from 'vitest/node';
import './quarantine.ts';

/** What starts each line this reporter prints. */
export const ATTEMPTS_LINE_PREFIX = 'storm-suite attempts ';

/** How much of an error's message a line keeps. */
const MESSAGE_CHARS = 300;

/** One error a test attempt threw, cut down to what the report needs. */
export interface AttemptError {
  readonly name?: string;
  readonly message: string;
  /** A `TestserverCallError`'s call, such as `{ method: 'POST', path: '/_/factories/teams' }`. */
  readonly call?: { readonly method: string; readonly path: string };
  /** A `TestserverCallError`'s failure, such as `{ kind: 'dropped', message: 'fetch failed: read ECONNRESET' }`. */
  readonly failure?: { readonly kind: string } & Readonly<
    Record<string, unknown>
  >;
  readonly testId?: string;
  readonly testserverUrl?: string;
}

/** One line: a test that failed, or passed only after a retry. */
export interface AttemptsRecord {
  /** The test file, relative to the working directory, with `/` separators on every platform. */
  readonly file: string;
  /** The test's name, with its suites', joined by ` > `. */
  readonly test: string;
  readonly state: 'passed' | 'failed';
  /** For a quarantined test that failed: the issue of the entry that quarantines it. */
  readonly quarantine?: string;
  readonly retryCount: number;
  /** Every attempt's errors, oldest first. */
  readonly errors: readonly AttemptError[];
}

export default class AttemptsReporter implements Reporter {
  onTestCaseResult(testCase: TestCase): void {
    const record = attemptsRecord(testCase, process.cwd());
    if (record !== undefined) {
      process.stdout.write(
        `${ATTEMPTS_LINE_PREFIX}${JSON.stringify(record)}\n`
      );
    }
  }
}

/** The record for `testCase`, or `undefined` when it passed on its first attempt or didn't run. */
export function attemptsRecord(
  testCase: Pick<
    TestCase,
    'fullName' | 'module' | 'result' | 'diagnostic' | 'meta'
  >,
  cwd: string
): AttemptsRecord | undefined {
  const result = testCase.result();
  if (result.state !== 'passed' && result.state !== 'failed') return undefined;
  const retryCount = testCase.diagnostic()?.retryCount ?? 0;
  const quarantine = testCase.meta().quarantine;
  if (result.state === 'passed' && retryCount === 0 && !quarantine) {
    return undefined;
  }
  return {
    file: relative(cwd, testCase.module.moduleId).split(sep).join('/'),
    test: testCase.fullName,
    state: quarantine ? 'failed' : result.state,
    ...(quarantine ? { quarantine: quarantine.issue } : {}),
    retryCount,
    errors: (quarantine?.errors ?? result.errors ?? []).map(attemptError),
  };
}

function attemptError(error: {
  readonly message: string;
  readonly name?: string;
  readonly [key: string]: unknown;
}): AttemptError {
  const { call, failure, testId, testserverUrl } = error;
  return {
    ...(error.name === undefined ? {} : { name: error.name }),
    message: error.message.slice(0, MESSAGE_CHARS),
    ...(isCall(call) ? { call: { method: call.method, path: call.path } } : {}),
    ...(isFailure(failure) ? { failure } : {}),
    ...(typeof testId === 'string' ? { testId } : {}),
    ...(typeof testserverUrl === 'string' ? { testserverUrl } : {}),
  };
}

function isCall(
  value: unknown
): value is { readonly method: string; readonly path: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { method?: unknown }).method === 'string' &&
    typeof (value as { path?: unknown }).path === 'string'
  );
}

function isFailure(
  value: unknown
): value is { readonly kind: string } & Readonly<Record<string, unknown>> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { kind?: unknown }).kind === 'string'
  );
}
