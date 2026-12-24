import { tmpdir } from 'os';
import { join } from 'path';
import { promises as fs } from 'fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NodejsLambda } from '@vercel/build-utils';

vi.mock('@vercel/build-utils', async importOriginal => {
  const actual = await importOriginal<typeof import('@vercel/build-utils')>();
  return {
    ...actual,
    runNpmInstall: vi.fn(async () => true),
    execCommand: vi.fn(),
    generateProjectManifest: vi.fn(async () => {}),
  };
});

vi.mock('../src/utils', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/utils')>();
  return {
    ...actual,
    ensureResolvable: vi.fn(),
    chdirAndReadConfig: vi.fn(),
  };
});

import { execCommand } from '@vercel/build-utils';
import { chdirAndReadConfig, ensureResolvable } from '../src/utils';
import { build } from '../src/build-legacy';

const workPath = join(tmpdir(), 'vercel-remix-test-server-bundles-fallback');
const appDir = join(workPath, 'app');
const fakeRemixDev = join(workPath, 'fake-remix-run-dev');

async function write(path: string, contents: string) {
  await fs.mkdir(join(path, '..'), { recursive: true });
  await fs.writeFile(path, contents);
}

describe('legacy Remix build `serverBundles` fallback', () => {
  beforeEach(async () => {
    await fs.rm(workPath, { recursive: true, force: true });

    await write(
      join(workPath, 'package.json'),
      JSON.stringify({
        name: 'remix-app',
        dependencies: { '@vercel/remix': '2.5.0' },
        devDependencies: { '@remix-run/dev': '2.5.0' },
      })
    );
    await write(join(appDir, 'root.jsx'), 'export default function Root() {}');
    await write(join(appDir, 'entry.server.jsx'), 'export default () => {};');
    await write(join(appDir, 'entry.client.jsx'), '');
    // Two routes with different static configs, so the builder plans two
    // server bundles (`build-nodejs-<hash>.js`) that only the Vercel fork of
    // the Remix compiler knows how to produce.
    await write(
      join(appDir, 'routes/a.jsx'),
      "export const config = { regions: ['iad1'] };\nexport default function A() {}"
    );
    await write(
      join(appDir, 'routes/b.jsx'),
      "export const config = { regions: ['sfo1'] };\nexport default function B() {}"
    );
    await write(
      join(fakeRemixDev, 'package.json'),
      JSON.stringify({ name: '@remix-run/dev', version: '2.5.0' })
    );

    vi.mocked(ensureResolvable).mockResolvedValue(fakeRemixDev);
    vi.mocked(chdirAndReadConfig).mockResolvedValue({
      appDirectory: appDir,
      assetsBuildDirectory: join(workPath, 'public/build'),
      publicPath: '/build/',
      serverBuildPath: join(workPath, 'build/index.js'),
      serverEntryPoint: undefined,
      routes: {
        root: { id: 'root', file: 'root.jsx' },
        'routes/a': {
          id: 'routes/a',
          parentId: 'root',
          path: 'a',
          file: 'routes/a.jsx',
        },
        'routes/b': {
          id: 'routes/b',
          parentId: 'root',
          path: 'b',
          file: 'routes/b.jsx',
        },
      },
    } as unknown as Awaited<ReturnType<typeof chdirAndReadConfig>>);

    // Simulate a build that did NOT use the forked compiler (e.g. `bun`
    // build command): only the default `build/index.js` is emitted.
    vi.mocked(execCommand).mockImplementation(async () => {
      await write(
        join(workPath, 'build/index.js'),
        'export const routes = {};'
      );
      return true;
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(workPath, { recursive: true, force: true });
  });

  // https://github.com/vercel/vercel/issues/10893
  it('falls back to build/index.js when the forked compiler did not emit server bundles', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});

    const result = await build({
      entrypoint: 'package.json',
      files: {},
      workPath,
      repoRootPath: workPath,
      config: { buildCommand: 'bun run build', installCommand: '' },
      meta: { skipDownload: true },
    });

    expect(console.warn).toHaveBeenCalledWith(
      'WARN: `serverBundles` configuration failed. Falling back to a singular server bundle.'
    );

    const output = (result as { output: Record<string, unknown> }).output;
    const fnA = output['a'] as NodejsLambda;
    const fnB = output['b'] as NodejsLambda;
    expect(fnA).toBeDefined();
    // Both routes share the single fallback bundle.
    expect(fnB).toBe(fnA);
    // Paths are OS-native (backslashes on Windows); compare POSIX form.
    const toPosix = (p: string) => p.replace(/\\/g, '/');
    expect(toPosix(fnA.handler)).toBe('build/server-index.mjs');
    expect(Object.keys(fnA.files ?? {}).map(toPosix)).toContain(
      'build/index.js'
    );
    expect(fnA.handler).not.toMatch(/build-nodejs-/);
  });
});
