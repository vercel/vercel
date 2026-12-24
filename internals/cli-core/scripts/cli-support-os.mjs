// Adds the `os` field to @vercel/cli-support's package.json while it's packed,
// so package managers install the JS CLI only on operating systems without a
// native binary. @vercel/cli-support runs this in `prepack`, after
// pin-builders.mjs has backed up package.json, and pin-builders.mjs restores
// that backup in `postpack`, which removes the field again.
//
// The workspace manifest has no `os` field: with one, every `pnpm install` in
// this repository warns that the package is unsupported on macOS, Linux and
// Windows, and a repository checkout (packages/cli/dist/vc.js) depends on pnpm
// still linking it.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Every `process.platform` value except darwin, linux and win32, which have
// native binaries (packages/vc-native/scripts/platforms.mjs): Node's own
// (`valid_os` in its configure.py, with `solaris` as `sunos`), IBM's z/OS
// builds (`os390`), and the ports that report their own (Cygwin, Haiku,
// NetBSD). An OS missing here gets no JS CLI and an error that reinstalling
// can't fix, so err on including one. An allowlist, not `!darwin`, `!linux`,
// `!win32`: Yarn 2+ joins an `os` list's entries with OR, so it reads that
// list as true on every OS and installs the JS CLI everywhere. npm, pnpm,
// Yarn 1 and Bun read an allowlist the same way.
export const CLI_SUPPORT_OS = [
  'aix',
  'android',
  'cloudabi',
  'cygwin',
  'freebsd',
  'haiku',
  'ios',
  'netbsd',
  'openbsd',
  'openharmony',
  'os390',
  'os400',
  'sunos',
];

/** @param {Record<string, unknown>} pkg */
export function withCliSupportOs(pkg) {
  return { ...pkg, os: CLI_SUPPORT_OS };
}

function main() {
  const pkgJsonPath = join(process.cwd(), 'package.json');
  // Without pin-builders.mjs's backup, postpack wouldn't remove the field and
  // the workspace manifest would keep it.
  if (!existsSync(join(process.cwd(), 'package.json.prepack-backup'))) {
    console.error(
      'cli-support-os: run after `pin-builders.mjs pin`, whose backup postpack restores'
    );
    process.exit(1);
  }
  const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
  writeFileSync(
    pkgJsonPath,
    `${JSON.stringify(withCliSupportOs(pkg), null, 2)}\n`
  );
  console.log(`cli-support-os: os ${CLI_SUPPORT_OS.join(', ')}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
