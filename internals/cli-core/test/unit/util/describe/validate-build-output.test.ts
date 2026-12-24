import { describe, expect, it, vi } from 'vitest';
import { join } from 'path';
import fs from 'fs-extra';
import { realpath } from 'node:fs/promises';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { validateBuildOutput } from '../../../../src/util/describe/validate-build-output';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, realpath: vi.fn(actual.realpath) };
});

describe.skipIf(process.platform === 'win32')('validateBuildOutput', () => {
  it('checks a source shared by many functions once', async () => {
    const root = setupTmpDir();
    const outputDir = join(root, '.vercel/output');
    const shared = 'node_modules/next/index.js';
    await fs.outputFile(join(root, shared), '');
    await fs.outputJSON(join(outputDir, 'config.json'), { version: 3 });
    for (let i = 0; i < 20; i++) {
      await fs.outputJSON(
        join(outputDir, `functions/route-${i}.func/.vc-config.json`),
        {
          runtime: 'nodejs22.x',
          handler: 'index.js',
          filePathMap: { [shared]: shared },
        }
      );
    }

    vi.mocked(realpath).mockClear();
    await validateBuildOutput({ outputDir, repoRootPath: root });

    const calls = vi
      .mocked(realpath)
      .mock.calls.filter(([path]) => path === join(root, shared));
    expect(calls).toHaveLength(1);
  });

  it('excludes Vercel CLI state files and allows builder work dirs', async () => {
    const root = setupTmpDir();
    const outputDir = join(root, '.vercel/output');
    const configPath = join(outputDir, 'functions/api.func/.vc-config.json');
    const state = [
      '.vercel/anonymous.json',
      '.vercel/project.json',
      '.vercel/.env.production.local',
      'apps/web/.vercel/project.json',
    ];
    const allowed = [
      '.env.local',
      '.vercel/python/.venv/lib/python3.12/site-packages/pkg/x.py',
      '.vercel/python/pycache/x.pyc',
    ];
    for (const path of [...state, ...allowed]) {
      await fs.outputFile(join(root, path), '');
    }
    await fs.outputJSON(join(outputDir, 'config.json'), { version: 3 });
    await fs.outputJSON(configPath, {
      runtime: 'nodejs22.x',
      handler: 'index.js',
      filePathMap: Object.fromEntries(
        [...state, ...allowed].map((path, i) => [`f${i}`, path])
      ),
    });

    vi.mocked(realpath).mockClear();
    await expect(
      validateBuildOutput({ outputDir, repoRootPath: root })
    ).resolves.toBeTypeOf('function');
    for (const path of state) {
      expect(vi.mocked(realpath)).not.toHaveBeenCalledWith(join(root, path));
    }
  });

  it('rejects a mapped link whose target is a Vercel CLI state file', async () => {
    const root = setupTmpDir();
    const outputDir = join(root, '.vercel/output');
    await fs.outputFile(join(root, '.vercel/anonymous.json'), '{}');
    await fs.symlink('.vercel/anonymous.json', join(root, 'data.json'));
    await fs.outputJSON(join(outputDir, 'config.json'), { version: 3 });
    await fs.outputJSON(join(outputDir, 'functions/api.func/.vc-config.json'), {
      runtime: 'nodejs22.x',
      handler: 'index.js',
      filePathMap: { 'data.json': 'data.json' },
    });

    await expect(
      validateBuildOutput({ outputDir, repoRootPath: root })
    ).rejects.toMatchObject({ reason: 'invalid_build_output' });
  });

  it('rejects a source inside saved describe artifacts', async () => {
    const root = setupTmpDir();
    const outputDir = join(root, '.vercel/output');
    const artifact = '.vercel/dpl_other/zips/private.zip';
    await fs.outputFile(join(root, artifact), '');
    await fs.outputJSON(join(outputDir, 'config.json'), { version: 3 });
    await fs.outputJSON(
      join(outputDir, 'functions/index.func/.vc-config.json'),
      {
        runtime: 'nodejs22.x',
        handler: 'index.js',
        filePathMap: { 'private.zip': artifact },
      }
    );

    await expect(
      validateBuildOutput({ outputDir, repoRootPath: root })
    ).rejects.toMatchObject({ reason: 'invalid_build_output' });
  });

  it('rejects a source inside a describe staging directory', async () => {
    const root = setupTmpDir();
    const outputDir = join(root, '.vercel/output');
    const staged = '.vercel/.describe-dpl_other-abc/descriptor.json';
    await fs.outputJSON(join(root, staged), { functions: [] });
    await fs.outputJSON(join(outputDir, 'config.json'), { version: 3 });
    await fs.outputJSON(
      join(outputDir, 'functions/index.func/.vc-config.json'),
      {
        runtime: 'nodejs22.x',
        handler: 'index.js',
        filePathMap: { 'descriptor.json': staged },
      }
    );

    await expect(
      validateBuildOutput({ outputDir, repoRootPath: root })
    ).rejects.toMatchObject({ reason: 'invalid_build_output' });
  });

  it('allows a vendored dependency under .vercel/python', async () => {
    const root = setupTmpDir();
    const outputDir = join(root, '.vercel/output');
    const vendored =
      '.vercel/python/.venv/lib/python3.12/site-packages/pkg/__init__.py';
    await fs.outputFile(join(root, vendored), '');
    await fs.outputJSON(join(outputDir, 'config.json'), { version: 3 });
    await fs.outputJSON(
      join(outputDir, 'functions/index.func/.vc-config.json'),
      {
        runtime: 'python3.12',
        handler: 'index.py',
        filePathMap: { 'pkg/__init__.py': vendored },
      }
    );

    await expect(
      validateBuildOutput({ outputDir, repoRootPath: root })
    ).resolves.toBeTypeOf('function');
  });

  it('rejects a source whose symlink target is a saved artifact', async () => {
    const root = setupTmpDir();
    const outputDir = join(root, '.vercel/output');
    const artifact = '.vercel/dpl_other/descriptor.json';
    await fs.outputJSON(join(root, artifact), { functions: [] });
    await fs.symlink(join(root, artifact), join(root, 'linked.json'));
    await fs.outputJSON(join(outputDir, 'config.json'), { version: 3 });
    await fs.outputJSON(
      join(outputDir, 'functions/index.func/.vc-config.json'),
      {
        runtime: 'nodejs22.x',
        handler: 'index.js',
        filePathMap: { 'linked.json': 'linked.json' },
      }
    );

    await expect(
      validateBuildOutput({ outputDir, repoRootPath: root })
    ).rejects.toMatchObject({ reason: 'invalid_build_output' });
  });

  it('allows a source inside the selected deployment output', async () => {
    const root = setupTmpDir();
    const outputDir = join(root, '.vercel/dpl_selected/build');
    const mapped = '.vercel/dpl_selected/build/function/file.js';
    await fs.outputFile(join(root, mapped), '');
    await fs.outputJSON(join(outputDir, 'config.json'), { version: 3 });
    await fs.outputJSON(
      join(outputDir, 'functions/index.func/.vc-config.json'),
      {
        runtime: 'nodejs22.x',
        handler: 'index.js',
        filePathMap: { 'function/file.js': mapped },
      }
    );

    await expect(
      validateBuildOutput({ outputDir, repoRootPath: root })
    ).resolves.toBeTypeOf('function');
  });
});
