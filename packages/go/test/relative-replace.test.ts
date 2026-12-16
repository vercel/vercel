import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirp, readFile, remove, writeFile } from 'fs-extra';
import { FileFsRef, type BuildOptions } from '@vercel/build-utils';

vi.mock('../src/go-helpers', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/go-helpers')>();
  return {
    ...actual,
    createGo: vi.fn(),
    getAnalyzedEntrypoint: vi.fn(),
  };
});

vi.mock('../src/diagnostics', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/diagnostics')>();
  return { ...actual, generateProjectManifest: vi.fn(async () => {}) };
});

import { createGo, getAnalyzedEntrypoint } from '../src/go-helpers';
import { build } from '../src';

const workPath = join(tmpdir(), 'vercel-go-test-relative-replace');

describe('legacy Go builder go.mod rewrite', () => {
  beforeEach(async () => {
    await remove(workPath);
    await mkdirp(join(workPath, 'api'));
    await mkdirp(join(workPath, 'pkg', 'dep'));
  });

  afterEach(async () => {
    vi.resetAllMocks();
    await remove(workPath);
  });

  // https://github.com/vercel/vercel/issues/10673
  it('keeps the ./ prefix on relative replace paths in the rewritten go.mod', async () => {
    const originalGoMod = [
      'module example.com/app',
      '',
      'go 1.22',
      '',
      'require example.com/dep v0.0.0',
      '',
      'replace example.com/dep => ./pkg/dep',
      '',
    ].join('\n');
    await writeFile(join(workPath, 'go.mod'), originalGoMod);
    await writeFile(
      join(workPath, 'api', 'index.go'),
      'package handler\n\nimport "net/http"\n\nfunc Handler(w http.ResponseWriter, r *http.Request) {}\n'
    );
    await writeFile(
      join(workPath, 'pkg', 'dep', 'go.mod'),
      'module example.com/dep\n'
    );

    vi.mocked(getAnalyzedEntrypoint).mockResolvedValue({
      packageName: 'handler',
      functionName: 'Handler',
    } as Awaited<ReturnType<typeof getAnalyzedEntrypoint>>);

    // Capture go.mod as it exists when `go mod tidy` would run, i.e. after
    // writeGoMod() rewrote it and before the build's undo step restores it.
    let rewrittenGoMod: string | undefined;
    const fakeGo = {
      resolvedVersion: '1.22.0',
      modEditJson: vi.fn(async () => null),
      mod: vi.fn(async () => {
        rewrittenGoMod = await readFile(join(workPath, 'go.mod'), 'utf8');
      }),
      vendor: vi.fn(async () => {}),
      build: vi.fn(async (_src: string[], dest: string) => {
        await writeFile(dest, 'fake-binary');
      }),
      get: vi.fn(async () => {}),
    };
    vi.mocked(createGo).mockResolvedValue(
      fakeGo as unknown as Awaited<ReturnType<typeof createGo>>
    );

    const entrypoint = 'api/index.go';
    const options: BuildOptions = {
      files: {
        'go.mod': new FileFsRef({ fsPath: join(workPath, 'go.mod') }),
        [entrypoint]: new FileFsRef({ fsPath: join(workPath, entrypoint) }),
      },
      entrypoint,
      workPath,
      repoRootPath: workPath,
      config: {},
      meta: { skipDownload: true },
    };

    await build(options);

    expect(fakeGo.mod).toHaveBeenCalled();
    expect(rewrittenGoMod).toBeDefined();
    expect(rewrittenGoMod).toMatch(/^module handler$/m);
    expect(rewrittenGoMod).toMatch(
      /^replace example\.com\/dep => \.\/pkg\/dep$/m
    );
    expect(rewrittenGoMod).not.toMatch(/=> pkg\/dep$/m);

    // The original go.mod is restored after the build.
    expect(await readFile(join(workPath, 'go.mod'), 'utf8')).toBe(
      originalGoMod
    );
  });
});
