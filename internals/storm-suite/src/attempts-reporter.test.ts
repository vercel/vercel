import { describe, expect, test } from 'vitest';
import { attemptsRecord } from './attempts-reporter.ts';

type Case = Parameters<typeof attemptsRecord>[0];

function testCase(
  result: ReturnType<Case['result']>,
  retryCount: number,
  meta: ReturnType<Case['meta']> = {}
): Case {
  return {
    fullName: 'link > teams',
    module: { moduleId: '/repo/suite/test/link.test.ts' },
    result: () => result,
    diagnostic: () => ({ retryCount }),
    meta: () => meta,
  } as unknown as Case;
}

const reset = {
  name: 'TestserverCallError',
  message:
    'POST /_/factories/teams for test id ts-1 on https://sb-x.vercel.run failed: the connection failed: fetch failed: read ECONNRESET',
  stack: 'TestserverCallError: ...',
  call: { method: 'POST', path: '/_/factories/teams' },
  testId: 'ts-1',
  testserverUrl: 'https://sb-x.vercel.run',
  failure: { kind: 'dropped', message: 'fetch failed: read ECONNRESET' },
  attempts: undefined,
};

describe('attemptsRecord', () => {
  test('skips a test that passed on its first attempt', () => {
    expect(
      attemptsRecord(
        testCase({ state: 'passed', errors: [] }, 0),
        '/repo/suite'
      )
    ).toBeUndefined();
  });

  test("keeps a rescued test's first-attempt error, cut to the fields the report reads", () => {
    expect(
      attemptsRecord(
        testCase({ state: 'passed', errors: [reset] }, 1),
        '/repo/suite'
      )
    ).toEqual({
      file: 'test/link.test.ts',
      test: 'link > teams',
      state: 'passed',
      retryCount: 1,
      errors: [
        {
          name: 'TestserverCallError',
          message: reset.message,
          call: reset.call,
          failure: reset.failure,
          testId: 'ts-1',
          testserverUrl: 'https://sb-x.vercel.run',
        },
      ],
    });
  });

  test('keeps a failed test, and cuts a long message', () => {
    const record = attemptsRecord(
      testCase(
        {
          state: 'failed',
          errors: [{ name: 'AssertionError', message: 'x'.repeat(1000) }],
        },
        0
      ),
      '/repo/suite'
    );
    expect(record?.state).toBe('failed');
    expect(record?.errors[0]?.message).toHaveLength(300);
  });

  test('reports a quarantined test that failed as failed, with its issue and errors', () => {
    const issue = 'https://github.com/vercel/vercel-internal/issues/1';
    expect(
      attemptsRecord(
        testCase({ state: 'passed', errors: [] }, 1, {
          quarantine: {
            issue,
            errors: [
              { name: 'AssertionError', message: 'first' },
              { name: 'AssertionError', message: 'second' },
            ],
          },
        }),
        '/repo/suite'
      )
    ).toEqual({
      file: 'test/link.test.ts',
      test: 'link > teams',
      state: 'failed',
      quarantine: issue,
      retryCount: 1,
      errors: [
        { name: 'AssertionError', message: 'first' },
        { name: 'AssertionError', message: 'second' },
      ],
    });
  });
});
