import { describe, expect, test } from 'vitest';
import { quarantinedTest, quarantineSummary } from './quarantine-reporter.ts';

type Case = Parameters<typeof quarantinedTest>[0];

function testCase(meta: ReturnType<Case['meta']>): Case {
  return {
    fullName: 'link with a TTY > picks a project',
    module: { moduleId: '/repo/suite/test/link/picker.test.ts' },
    meta: () => meta,
  } as unknown as Case;
}

const issue = 'https://github.com/vercel/vercel-internal/issues/1';

describe('quarantinedTest', () => {
  test('skips a test without a quarantined failure', () => {
    expect(quarantinedTest(testCase({}), '/repo/suite')).toBeUndefined();
  });

  test("reads a quarantined failure's issue and the first line of its first error", () => {
    expect(
      quarantinedTest(
        testCase({
          quarantine: {
            issue,
            errors: [
              {
                name: 'VercelCliError',
                message: 'waitFor("Which project?") failed\n--- output',
              },
            ],
          },
        }),
        '/repo/suite'
      )
    ).toEqual({
      file: 'test/link/picker.test.ts',
      path: '/repo/suite/test/link/picker.test.ts',
      test: 'link with a TTY > picks a project',
      issue,
      error: 'VercelCliError: waitFor("Which project?") failed',
    });
  });
});

describe('quarantineSummary', () => {
  const failed = {
    file: 'test/link/picker.test.ts',
    path: '/repo/suite/test/link/picker.test.ts',
    test: 'link with a TTY > picks a project',
    issue,
    error: 'VercelCliError: waitFor("Which project?") failed',
  };

  test('prints nothing when no quarantined test failed', () => {
    expect(quarantineSummary([], true)).toBe('');
  });

  test('lists each quarantined test that failed', () => {
    expect(quarantineSummary([failed], false)).toBe(
      [
        '',
        "Quarantined tests that failed: 1. They don't fail the run.",
        `- test/link/picker.test.ts > link with a TTY > picks a project (${issue})`,
        '  VercelCliError: waitFor("Which project?") failed',
        '',
      ].join('\n')
    );
  });

  test('adds an escaped warning annotation on GitHub Actions', () => {
    expect(quarantineSummary([failed], true)).toContain(
      `::warning file=/repo/suite/test/link/picker.test.ts,title=Quarantined test failed%3A link with a TTY > picks a project::VercelCliError: waitFor("Which project?") failed%0A${issue}`
    );
  });
});
