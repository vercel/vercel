import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { prepareCache } from '../../src';

describe('prepareCache', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      dirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true }))
    );
  });

  async function writeFile(file: string, content = ''): Promise<void> {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  }

  it('leaves the default tracing tree out of a monorepo cache', async () => {
    const repoRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'next-cache-'));
    dirs.push(repoRoot);
    const app = path.join(repoRoot, 'apps', 'web');
    await writeFile(
      path.join(app, 'package.json'),
      JSON.stringify({ dependencies: { next: '16.5.0' } })
    );
    await writeFile(path.join(app, 'node_modules', 'dep', 'index.js'));
    await writeFile(
      path.join(repoRoot, 'node_modules', 'root-dep', 'index.js')
    );
    await writeFile(
      path.join(
        app,
        '.vercel',
        'otel',
        'node_modules',
        '@vercel',
        'otel',
        'index.js'
      )
    );

    const cache = await prepareCache({
      workPath: app,
      repoRootPath: repoRoot,
      entrypoint: 'package.json',
      files: {},
      config: {},
    });
    const files = Object.keys(cache);

    expect(files).toContain('apps/web/node_modules/dep/index.js');
    expect(files).toContain('node_modules/root-dep/index.js');
    expect(files.some(file => file.includes('.vercel/otel'))).toBe(false);
  });
});
