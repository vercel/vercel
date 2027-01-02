import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createCjsShim } from '../src/cjs-shim';

it.each([
  ['apps\\new-api', 'apps/new-api'],
  ['apps/new-api', 'apps/new-api'],
  ["apps\\team's api", "apps/team's api"],
  ['', ''],
])('resolves a CommonJS dependency from %j at runtime', async (pkgDir, dir) => {
  const root = await mkdtemp(join(tmpdir(), 'cjs-shim-'));
  try {
    const pkg = join(root, dir, 'node_modules', 'example');
    await mkdir(pkg, { recursive: true });
    await writeFile(join(pkg, 'index.js'), "module.exports = 'resolved';");
    await mkdir(join(root, '_virtual'));
    const shim = join(root, '_virtual', 'shim.mjs');
    await writeFile(
      shim,
      `const module = {};
       ${createCjsShim(pkgDir, 'example')}
       process.stdout.write(module.exports);`
    );
    expect(execFileSync(process.execPath, [shim], { encoding: 'utf8' })).toBe(
      'resolved'
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
