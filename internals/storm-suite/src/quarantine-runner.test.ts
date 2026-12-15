import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { ATTEMPTS_LINE_PREFIX } from './attempts-reporter.ts';

const fixture = join(
  dirname(fileURLToPath(import.meta.url)),
  'quarantine-fixture'
);
const vitest = join(
  dirname(createRequire(import.meta.url).resolve('vitest/package.json')),
  'vitest.mjs'
);

/** Runs Vitest on the fixture's `files`. */
function run(...files: string[]) {
  const child = spawnSync(
    process.execPath,
    [vitest, 'run', '--config', 'vitest.config.mts', ...files],
    {
      cwd: fixture,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_ACTIONS: 'true', FORCE_COLOR: '0' },
    }
  );
  return { status: child.status, output: child.stdout + child.stderr };
}

function attemptsLines(output: string): unknown[] {
  return output
    .split('\n')
    .filter(line => line.startsWith(ATTEMPTS_LINE_PREFIX))
    .map(line => JSON.parse(line.slice(ATTEMPTS_LINE_PREFIX.length)));
}

describe('quarantineRunner', () => {
  test("a quarantined test's failure doesn't fail the run, and the log keeps it", () => {
    const { status, output } = run('quarantined.fixture.ts');

    expect(status, output).toBe(0);
    expect(attemptsLines(output)).toEqual([
      expect.objectContaining({
        test: 'quarantined > fails',
        state: 'failed',
        quarantine: 'https://github.com/vercel/vercel-internal/issues/1',
        retryCount: 1,
        errors: [
          expect.objectContaining({ name: 'AssertionError' }),
          expect.objectContaining({ name: 'AssertionError' }),
        ],
      }),
      expect.objectContaining({
        test: 'quarantined > passes on its retry',
        state: 'passed',
        retryCount: 1,
      }),
    ]);
    expect(output).toContain(
      "Quarantined tests that failed: 1. They don't fail the run."
    );
    expect(output).toContain(
      '- quarantined.fixture.ts > quarantined > fails (https://github.com/vercel/vercel-internal/issues/1)'
    );
    expect(output).toMatch(
      /^::warning file=.*quarantined\.fixture\.ts,title=Quarantined test failed%3A quarantined > fails::AssertionError/m
    );
  }, 60_000);

  test('a failure without quarantine still fails the run', () => {
    const { status, output } = run('failing.fixture.ts');

    expect(status, output).toBe(1);
    expect(output).not.toContain('Quarantined tests that failed');
  }, 60_000);
});
