// Checks that the CLI installs the same helper packages that stage-packages.mjs
// builds, without needing Go, so a mismatch fails the build.
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { platforms } from './platforms.mjs';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cliSource = await readFile(
  join(
    packageRoot,
    '..',
    '..',
    'internals',
    'cli-core',
    'src',
    'util',
    'drives',
    'mount-helper.ts'
  ),
  'utf8'
);
const inCli = new Set(cliSource.match(/@vercel\/drives-mount-[a-z0-9-]+/g));
const built = new Set(platforms.map(platform => platform.name));
const missing = [...built].filter(name => !inCli.has(name));
const extra = [...inCli].filter(name => !built.has(name));
if (missing.length || extra.length) {
  console.error(
    `The CLI's mount helper packages don't match platforms.mjs. Not in the CLI: ${missing.join(', ') || 'none'}. Not built: ${extra.join(', ') || 'none'}.`
  );
  process.exit(1);
}
