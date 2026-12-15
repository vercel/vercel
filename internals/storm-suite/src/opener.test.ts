import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { openedUrls, stubOpener } from './opener.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function dir(): string {
  const d = mkdtempSync(join(tmpdir(), 'opener-'));
  dirs.push(d);
  return d;
}

describe('stubOpener', () => {
  test('puts its directory first on PATH', () => {
    const d = dir();
    expect(stubOpener(d, '/usr/bin').path).toBe(`${d}${delimiter}/usr/bin`);
  });

  // The stubs are POSIX shell scripts. The CLI's Testserver tests run on Linux
  // and macOS, so only the PATH test runs on Windows.
  test.skipIf(process.platform === 'win32').for(['xdg-open', 'open'])(
    'records what %s gets',
    async name => {
      const stub = stubOpener(dir(), process.env.PATH ?? '');
      const env = { ...process.env, PATH: stub.path };
      execFileSync(name, ['https://example.com/a'], { env });
      execFileSync(name, ['https://example.com/b'], { env });
      expect(await openedUrls(stub)).toEqual([
        'https://example.com/a',
        'https://example.com/b',
      ]);
    }
  );
});
