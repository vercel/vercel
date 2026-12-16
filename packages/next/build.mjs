import { copy } from 'fs-extra';
import { readFileSync, promises as fsPromises } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { esbuild } from '../../utils/build.mjs';
import buildEdgeFunctionTemplate from './scripts/build-edge-function-template.js';

const require = createRequire(import.meta.url);

const { copyFile } = fsPromises;

const pkgPath = join(process.cwd(), 'package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
const externals = Object.keys(pkg.dependencies || {});

await Promise.all([
  // Compile all launcher `.ts` files into the "dist" dir
  esbuild({
    entryPoints: [
      'src/legacy-launcher.ts',
      'src/templated-launcher-shared.ts',
      'src/templated-launcher.ts',
    ],
  }),
  // server-launcher imports some modules, so we need to bundle it
  esbuild({
    entryPoints: ['src/server-launcher.ts'],
    bundle: true,
    external: ['__NEXT_SERVER_PATH__'],
    // make sure the `// @preserve ...` comments we use for code injection stay in the same place
    legalComments: 'inline',
  }),
  esbuild({
    entryPoints: ['src/middleware-launcher.ts'],
    bundle: true,
    external: ['__NEXT_MIDDLEWARE_PATH__'],
    // make sure the `// @preserve ...` comments we use for code injection stay in the same place
    legalComments: 'inline',
  }),
  esbuild({
    entryPoints: ['src/go-runtime/packager.ts'],
    outdir: join(process.cwd(), 'dist/go-runtime'),
    bundle: true,
    external: ['@vercel/container'],
  }),
  buildEdgeFunctionTemplate(),
]);

// The bundled version of source-map looks for the wasm mappings file as a sibling.
await copyFile(
  require.resolve('source-map/lib/mappings.wasm'),
  join(process.cwd(), 'dist/mappings.wasm')
);

await copy(
  join(
    dirname(require.resolve('@next-community/adapter-vercel/package.json')),
    'dist'
  ),
  join(process.cwd(), 'dist/adapter')
);

// Bundle the Go toolchain helpers from source rather than their prebuilt entry
// so they share dependencies with this bundle. Releases of @vercel/go also
// release @vercel/next through `utils/expand-internal-changesets.mjs`.
const goToolchainSource = join(
  dirname(require.resolve('@vercel/go/package.json')),
  'src/toolchain.ts'
);

await esbuild({
  bundle: true,
  external: ['@vercel/build-utils', ...externals],
  alias: { '@vercel/go/dist/toolchain': goToolchainSource },
});
