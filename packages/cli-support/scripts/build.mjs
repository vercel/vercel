// @vercel/cli-support is the JS CLI: internals/cli-core builds it into dist/,
// and this copies that build here. vercel's launcher imports dist/vc.js when
// the native binary can't run, and on operating systems without one.
import { cpSync, existsSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeCliPackageJson } from './write-cli-package-json.mjs';

const require = createRequire(import.meta.url);
const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const coreRoot = dirname(
  require.resolve('@vercel-internals/cli-core/package.json')
);
const coreDist = join(coreRoot, 'dist');
if (!existsSync(join(coreDist, 'vc.js'))) {
  throw new Error(
    `${coreDist} has no vc.js. Build @vercel-internals/cli-core first.`
  );
}

const distDir = join(packageRoot, 'dist');
rmSync(distDir, { recursive: true, force: true });
cpSync(coreDist, distDir, { recursive: true });
writeCliPackageJson(packageRoot);
