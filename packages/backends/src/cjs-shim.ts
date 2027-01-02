import { posix } from 'node:path';

// The shim is emitted in _virtual and may run on a different OS than the build.
export function createCjsShim(pkgDir: string, pkgName: string): string {
  const manifest = posix.join('..', pkgDir.replace(/\\/g, '/'), 'package.json');
  return `
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const requireFromContext = createRequire(join(dirname(fileURLToPath(import.meta.url)), ${JSON.stringify(manifest)}));
module.exports = requireFromContext(${JSON.stringify(pkgName)});
`.trim();
}
