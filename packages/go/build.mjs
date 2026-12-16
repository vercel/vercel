import { buildBuilder } from '../../utils/build-builder.mjs';
import { tsc } from '../../utils/build.mjs';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

await buildBuilder();
// A separate bundle, so importing the toolchain helpers does not include the
// whole builder.
await buildBuilder({ entryPoints: ['src/toolchain.ts'] });
await tsc();

const ipcProxyDir = dirname(
  require.resolve('@vercel-internals/ipc-proxy/package.json')
);

// Ship the prebuilt proxy binaries at ../bin relative to dist/, where the
// bundled getProxyBinaryPath() resolves them.
const binDest = join(__dirname, 'bin');
rmSync(binDest, { recursive: true, force: true });
mkdirSync(binDest, { recursive: true });
for (const arch of ['amd64', 'arm64']) {
  const binary = `proxy-linux-${arch}`;
  cpSync(join(ipcProxyDir, 'bin', binary), join(binDest, binary));
}
cpSync(
  join(ipcProxyDir, 'bootstrap', 'LICENSE.nextjs'),
  join(binDest, 'LICENSE.nextjs')
);
