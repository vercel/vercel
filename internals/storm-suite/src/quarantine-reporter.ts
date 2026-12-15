// A Vitest reporter for quarantined tests that failed (`src/quarantine.ts`).
// Vitest's other reporters show such a test as passed. At the end of the run,
// this one lists each of them with its issue and first error. On GitHub
// Actions it also writes a warning annotation for each of them.
//
// Runs unbuilt under Node's type stripping: erasable TypeScript only.
import { relative, sep } from 'node:path';
import type { Reporter, TestCase } from 'vitest/node';
import './quarantine.ts';

/** How much of an error's first line the summary keeps. */
const ERROR_CHARS = 200;

/** A quarantined test that failed. */
export interface QuarantinedTest {
  /** The test file, relative to the working directory, with `/` separators. */
  readonly file: string;
  /** The absolute path of the test file, for annotations. */
  readonly path: string;
  readonly test: string;
  readonly issue: string;
  /** The first error, as `<name>: <first line of message>`. */
  readonly error: string;
}

export default class QuarantineReporter implements Reporter {
  private readonly failed: QuarantinedTest[] = [];

  onTestCaseResult(testCase: TestCase): void {
    const failed = quarantinedTest(testCase, process.cwd());
    if (failed !== undefined) this.failed.push(failed);
  }

  onTestRunEnd(): void {
    process.stdout.write(
      quarantineSummary(this.failed, process.env.GITHUB_ACTIONS === 'true')
    );
  }
}

/** `testCase` when it is a quarantined test that failed. */
export function quarantinedTest(
  testCase: Pick<TestCase, 'fullName' | 'module' | 'meta'>,
  cwd: string
): QuarantinedTest | undefined {
  const quarantine = testCase.meta().quarantine;
  if (quarantine === undefined) return undefined;
  const first = quarantine.errors[0];
  const message = (first?.message ?? '').split('\n')[0] ?? '';
  return {
    file: relative(cwd, testCase.module.moduleId).split(sep).join('/'),
    path: testCase.module.moduleId,
    test: testCase.fullName,
    issue: quarantine.issue,
    error: `${first?.name ?? 'Error'}: ${message}`.slice(0, ERROR_CHARS),
  };
}

/** The text the reporter prints at the end of a run; empty when no quarantined test failed. */
export function quarantineSummary(
  tests: readonly QuarantinedTest[],
  githubActions: boolean
): string {
  if (tests.length === 0) return '';
  const lines = [
    '',
    `Quarantined tests that failed: ${tests.length}. They don't fail the run.`,
    ...tests.flatMap(t => [
      `- ${t.file} > ${t.test} (${t.issue})`,
      `  ${t.error}`,
    ]),
    ...(githubActions
      ? tests.map(
          t =>
            `::warning file=${property(t.path)},title=${property(`Quarantined test failed: ${t.test}`)}::${data(`${t.error}\n${t.issue}`)}`
        )
      : []),
    '',
  ];
  return lines.join('\n');
}

/** Escapes a workflow command's message. */
function data(value: string): string {
  return value
    .replaceAll('%', '%25')
    .replaceAll('\r', '%0D')
    .replaceAll('\n', '%0A');
}

/** Escapes a workflow command's property value. */
function property(value: string): string {
  return data(value).replaceAll(':', '%3A').replaceAll(',', '%2C');
}
