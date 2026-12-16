// Writes dist/package.json, which the CLI reads its name, version, Builder
// runtime version and Builder pins from (see
// internals/cli-core/scripts/cli-package-json.mjs), from this package's
// package.json. Runs after the build and in postpack, and in prepack with
// --pack (after pin-builders.mjs pins `builders`), where workspace
// dependencies resolve to the exact versions being published.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cliPackageJson } from '@vercel-internals/cli-core/scripts/cli-package-json.mjs';
import { getWorkspaceVersions } from '@vercel-internals/cli-core/scripts/pin-builders.mjs';

/**
 * @param {string} packageRoot
 * @param {{ pack?: boolean }} [options]
 */
export function writeCliPackageJson(packageRoot, { pack = false } = {}) {
  const pkg = JSON.parse(
    readFileSync(join(packageRoot, 'package.json'), 'utf8')
  );
  const workspaceVersions = pack
    ? getWorkspaceVersions(join(packageRoot, '..'))
    : undefined;
  writeFileSync(
    join(packageRoot, 'dist', 'package.json'),
    `${JSON.stringify(cliPackageJson(pkg, { workspaceVersions }), null, 2)}\n`
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  writeCliPackageJson(process.cwd(), {
    pack: process.argv.includes('--pack'),
  });
}
