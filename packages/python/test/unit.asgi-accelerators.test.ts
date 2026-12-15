import { describe, expect, it, vi } from 'vitest';
import {
  getMissingAsgiAccelerators,
  installAsgiAccelerators,
} from '../src/asgi-accelerators';
import type { UvRunner } from '../src/uv';

function venvWith(...packages: string[]) {
  const installed = new Set(packages);
  return {
    getInstalledVersion: (name: string) =>
      installed.has(name) ? '1.0.0' : null,
  };
}

describe('getMissingAsgiAccelerators', () => {
  it('injects both for starlette', () => {
    expect(
      getMissingAsgiAccelerators({
        installedDistributions: venvWith('starlette'),
        env: {},
      })
    ).toEqual(['httptools', 'uvloop']);
  });

  it('skips accelerators that are already installed', () => {
    expect(
      getMissingAsgiAccelerators({
        installedDistributions: venvWith('starlette', 'uvloop'),
        env: {},
      })
    ).toEqual(['httptools']);
  });

  it('injects nothing without starlette', () => {
    expect(
      getMissingAsgiAccelerators({
        installedDistributions: venvWith('flask', 'litestar', 'sanic'),
        env: {},
      })
    ).toEqual([]);
  });

  it.each(['1', 'true'])('injects nothing when disabled with %s', flag => {
    expect(
      getMissingAsgiAccelerators({
        installedDistributions: venvWith('starlette'),
        env: { VERCEL_PYTHON_DISABLE_ASGI_ACCELERATORS: flag },
      })
    ).toEqual([]);
  });
});

describe('installAsgiAccelerators', () => {
  it('installs pinned wheels and skips failures', async () => {
    const pip = vi.fn(async ({ args }: { args: string[] }) => {
      if (args.includes('uvloop==0.24.0')) {
        throw new Error('no wheel');
      }
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const installed = await installAsgiAccelerators({
        names: ['httptools', 'uvloop'],
        uv: { pip } as unknown as UvRunner,
        venvPath: '/venv',
        projectDir: '/project',
        pipPlatformArgs: ['--python-platform', 'x86_64-manylinux_2_28'],
      });
      expect(installed).toEqual(['httptools']);
      expect(pip.mock.calls[0][0].args).toEqual([
        'install',
        '--link-mode',
        'copy',
        '--no-require-hashes',
        '--only-binary',
        'httptools',
        '--python-platform',
        'x86_64-manylinux_2_28',
        'httptools==0.9.0',
      ]);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('uvloop==0.24.0')
      );
    } finally {
      warn.mockRestore();
    }
  });
});
