#!/usr/bin/env node

import { statSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  dirname,
  extname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installNativeEsbuildLoader } from './native-esbuild.js';

const [, , script] = process.argv;
const snapshotRoot = dirname(fileURLToPath(import.meta.url));
const scriptExtensions = new Set(['.js', '.cjs', '.mjs']);

function isEmbeddedScript(path) {
  if (!path || !isAbsolute(path) || !scriptExtensions.has(extname(path))) {
    return false;
  }

  const relativePath = relative(snapshotRoot, path);
  if (
    !relativePath ||
    relativePath === '..' ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    return false;
  }

  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

// Only the binary ships koffi (the npm CLI doesn't install it), so this is
// how CI checks that it's in the binary and works there. It loads koffi the
// way `@vercel/cli-auth` does for the security chip, then makes one call
// through it on macOS and Windows, the platforms that use it.
function checkKoffi() {
  const require = createRequire(import.meta.url);
  const { hasKoffi, loadKoffi } = require('@vercel/cli-auth/koffi.js');
  if (!hasKoffi()) {
    throw new Error("koffi isn't in this binary.");
  }
  const koffi = loadKoffi();
  let call = 'no call';
  if (process.platform === 'darwin' || process.platform === 'win32') {
    const pid =
      process.platform === 'darwin'
        ? koffi.load('/usr/lib/libSystem.B.dylib').func('int getpid()')()
        : koffi
            .load('kernel32.dll')
            .func('uint32_t __stdcall GetCurrentProcessId()')();
    if (pid !== process.pid) {
      throw new Error(`koffi returned process ID ${pid}, not ${process.pid}.`);
    }
    call = 'call ok';
  }
  return `koffi ${koffi.version} ${process.platform}-${process.arch} ${call}`;
}

process.env.VERCEL_VC_NATIVE = '1';
// The vercel launcher (src/launcher.js) sets this when it ran a binary it
// downloaded (`download`) or one from its download cache (`cache`). Remove it
// so child processes don't inherit it.
// With `download`, it also says how many attempts that run made.
const nativeSource = process.env.__VERCEL_CLI_NATIVE_SOURCE;
const downloadAttempts = process.env.__VERCEL_CLI_NATIVE_DOWNLOAD_ATTEMPTS;
delete process.env.__VERCEL_CLI_NATIVE_SOURCE;
delete process.env.__VERCEL_CLI_NATIVE_DOWNLOAD_ATTEMPTS;
// Child processes inherit VERCEL_VC_NATIVE, so telemetry identifies the native
// binary by this in-process marker instead. Read by dist/vc.js (the JS CLI's
// entry point, src/vc.js) and src/index.ts.
globalThis[Symbol.for('vercel.cli.launch')] = {
  runtime: 'native',
  ...(nativeSource && { source: nativeSource }),
  ...(nativeSource && downloadAttempts && { downloadAttempts }),
};
installNativeEsbuildLoader();

const defaultWarningListeners = process.listeners('warning');
process.removeAllListeners('warning');
process.on('warning', warning => {
  if (warning.name === 'DeprecationWarning' && warning.code === 'DEP0169') {
    return;
  }
  // node:sqlite (pulled in by @vltpkg/graph) is still ExperimentalWarning.
  if (
    warning.name === 'ExperimentalWarning' &&
    warning.message.includes('SQLite')
  ) {
    return;
  }
  for (const listener of defaultWarningListeners) {
    listener(warning);
  }
});

// The SEA bootstrap always starts this entrypoint, even when a packaged process
// launches an embedded script with process.execPath. Restore Node's script
// execution semantics for any JavaScript file in the immutable snapshot.
delete process.env.PKG_EXECPATH;
if (script === '--internal-eject') {
  const target = process.argv[3];
  if (!target || process.argv.length > 4) {
    process.stderr.write('Usage: vercel --internal-eject <directory>\n');
    process.exit(2);
  }
  const { ejectSnapshot } = await import('./native-eject.js');
  const { version, files } = ejectSnapshot(snapshotRoot, target);
  process.stderr.write(
    `Ejected Vercel CLI ${version} (${Object.keys(files).length} files) to ${resolve(target)}\n`
  );
  process.exit(0);
} else if (script === '--internal-koffi-check') {
  process.stdout.write(`${checkKoffi()}\n`);
  process.exit(0);
} else if (isEmbeddedScript(script)) {
  process.argv.splice(1, 2, script);
  await import(pathToFileURL(script).href);
} else {
  await import('./dist/vc.js');
}
