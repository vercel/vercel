import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { Span } from '@vercel/build-utils';
import { typescript } from '../src/typescript';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))
  );
});

describe('backends typecheck', () => {
  // https://github.com/vercel/vercel/issues/17390
  test(
    'skips the typecheck instead of crashing when typescript@7 has no legacy compiler API',
    { timeout: 30_000 },
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'backends-typescript-7-'));
      tempDirs.push(dir);
      await writeFile(
        join(dir, 'tsconfig.json'),
        JSON.stringify({ compilerOptions: { strict: true } })
      );
      await mkdir(join(dir, 'src'), { recursive: true });
      await writeFile(join(dir, 'src/server.ts'), 'export const ok = 1;\n');
      // typescript@7.0.2's root export is `./lib/version.cjs`: only the
      // version, no `sys`, `readConfigFile` or `createProgram`.
      const tsDir = join(dir, 'node_modules/typescript');
      await mkdir(join(tsDir, 'lib'), { recursive: true });
      await writeFile(
        join(tsDir, 'package.json'),
        JSON.stringify({
          name: 'typescript',
          version: '7.0.2',
          exports: { '.': './lib/version.cjs' },
        })
      );
      await writeFile(
        join(tsDir, 'lib/version.cjs'),
        "module.exports = { version: '7.0.2' };\n"
      );

      // Resolves (skipping its own typecheck) rather than rejecting with
      // "Cannot read properties of undefined (reading 'readFile')".
      await typescript({
        entrypoint: 'src/server.ts',
        workPath: dir,
        span: new Span({ name: 'test' }),
        nodeVersionMajor: 22,
      });
    }
  );
});
