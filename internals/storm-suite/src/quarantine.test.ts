import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunnerTask } from 'vitest';
import { describe, expect, test } from 'vitest';
import { QUARANTINE } from '../quarantine.ts';
import {
  type QuarantineEntry,
  quarantineEntry,
  quarantineFailure,
} from './quarantine.ts';

const pkg = dirname(dirname(fileURLToPath(import.meta.url)));

const entry: QuarantineEntry = {
  file: 'test/commands/link/picker.test.ts',
  test: 'link with a TTY',
  issue: 'https://github.com/vercel/vercel-internal/issues/1',
  since: '2026-11-03',
};

describe('quarantineEntry', () => {
  test('matches the named test and the tests under a named suite', () => {
    expect(
      quarantineEntry([entry], entry.file, 'link with a TTY > picks a project')
    ).toBe(entry);
    expect(quarantineEntry([entry], entry.file, 'link with a TTY')).toBe(entry);
  });

  test('matches a prefix only at a name boundary', () => {
    expect(
      quarantineEntry([entry], entry.file, 'link with a TTY and a team > x')
    ).toBeUndefined();
  });

  test('matches only its own file', () => {
    expect(
      quarantineEntry(
        [entry],
        'test/commands/link/other.test.ts',
        'link with a TTY > x'
      )
    ).toBeUndefined();
  });

  test('matches every test in the file without a test name', () => {
    const { test: _, ...file } = entry;
    expect(quarantineEntry([file], entry.file, 'anything > at all')).toBe(file);
  });
});

function task(state: 'pass' | 'fail', file: string, fullTestName: string) {
  return {
    type: 'test',
    name: fullTestName.split(' > ').at(-1),
    fullTestName,
    file: { filepath: join('/repo/suite', file) },
    meta: {},
    result: {
      state,
      errors:
        state === 'fail' ? [{ name: 'AssertionError', message: 'no' }] : [],
    },
  } as unknown as RunnerTask;
}

describe('quarantineFailure', () => {
  test("moves a quarantined failure's errors into the meta and passes the test", () => {
    const t = task('fail', entry.file, 'link with a TTY > picks a project');
    quarantineFailure(t, '/repo/suite', [entry]);
    expect(t.result?.state).toBe('pass');
    expect(t.result?.errors).toBeUndefined();
    expect(t.meta.quarantine).toEqual({
      issue: entry.issue,
      errors: [{ name: 'AssertionError', message: 'no' }],
    });
  });

  test('leaves a failure without quarantine alone', () => {
    const t = task('fail', 'test/commands/link/existing.test.ts', 'link > x');
    quarantineFailure(t, '/repo/suite', [entry]);
    expect(t.result?.state).toBe('fail');
    expect(t.meta.quarantine).toBeUndefined();
  });

  test('leaves a quarantined test that passed alone', () => {
    const t = task('pass', entry.file, 'link with a TTY > picks a project');
    quarantineFailure(t, '/repo/suite', [entry]);
    expect(t.result?.state).toBe('pass');
    expect(t.meta.quarantine).toBeUndefined();
  });
});

describe('QUARANTINE', () => {
  test.each(
    QUARANTINE.map(e => [`${e.file} > ${e.test ?? '*'}`, e] as const)
  )('%s names a test that exists, an issue and a day', (_, e) => {
    const path = join(pkg, e.file);
    expect(existsSync(path), `${e.file} does not exist`).toBe(true);
    const source = readFileSync(path, 'utf8');
    for (const name of e.test?.split(' > ') ?? []) {
      expect(source, `${e.file} has no test or suite "${name}"`).toContain(
        `'${name}'`
      );
    }
    expect(e.issue).toMatch(
      /^https:\/\/github\.com\/vercel\/vercel-internal\/issues\/\d+$/
    );
    expect(e.since).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
