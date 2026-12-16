// The vercel package is the launcher only: internals/cli-core builds it into
// dist-launcher/ (src/launcher.js as vc.js, plus the modules it loads on
// demand), and this copies it into dist/. The JS CLI ships in
// @vercel/cli-support, an optional dependency of this package for operating
// systems without a native binary.
import { chmodSync, cpSync, existsSync, renameSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const coreRoot = dirname(
  require.resolve('@vercel-internals/cli-core/package.json')
);
const launcherDist = join(coreRoot, 'dist-launcher');
if (!existsSync(join(launcherDist, 'vc.js'))) {
  throw new Error(
    `${launcherDist} has no vc.js. Build @vercel-internals/cli-core first.`
  );
}

const distDir = join(packageRoot, 'dist');
rmSync(distDir, { recursive: true, force: true });
cpSync(launcherDist, distDir, { recursive: true });
chmodSync(join(distDir, 'vc.js'), 0o755);

// At the package root, `vercel/help.json` resolves without an `exports` map,
// which would stop programs from resolving any other path in the package,
// such as `vercel/dist/vc.js`.
renameSync(join(distDir, 'help.json'), join(packageRoot, 'help.json'));
