import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolvesInside } from '../../../src/util/validate-paths';

// The native call fails on some file systems, for example some virtual
// drives on Windows. `resolvesInside()` then uses the JavaScript
// implementation of `node:fs`.
vi.mock('node:fs/promises', async importOriginal => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...original,
    realpath: vi.fn(async () => {
      throw Object.assign(
        new Error('EISDIR: illegal operation on a directory, realpath'),
        { code: 'EISDIR' }
      );
    }),
  };
});

describe('resolvesInside when the native call fails', () => {
  let base: string;
  let outside: string;

  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'vc-fallback-')));
    outside = realpathSync(mkdtempSync(join(tmpdir(), 'vc-fallback-other-')));
    mkdirSync(join(base, 'apps', 'web'), { recursive: true });
    mkdirSync(join(outside, 'sub'));
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it('accepts a path in the directory', async () => {
    await expect(resolvesInside(base, join(base, 'apps', 'web'))).resolves.toBe(
      true
    );
  });

  it('refuses a path that a symbolic link takes out of the directory', async () => {
    symlinkSync(outside, join(base, 'linked'), 'junction');

    await expect(
      resolvesInside(base, join(base, 'linked', 'sub'))
    ).resolves.toBe(false);
  });

  it('refuses a path that does not exist', async () => {
    await expect(resolvesInside(base, join(base, 'missing'))).resolves.toBe(
      false
    );
  });
});
