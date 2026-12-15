import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { delimiter, join } from 'path';
import { findPathInstalls } from '../../../../src/commands/doctor/installs';

let root: string;
/** The Vercel installer's install root for the test. */
const installRoot = () => join(root, 'com.vercel.cli');

async function executable(file: string, content = '#!/bin/sh\n') {
  await mkdir(join(file, '..'), { recursive: true });
  await writeFile(file, content);
  await chmod(file, 0o755);
}

/** A global npm-style install: `<prefix>/bin/vercel` -> the package's vc.js. */
async function npmInstall(prefix: string, version: string) {
  const pkgDir = join(prefix, 'lib', 'node_modules', 'vercel');
  await mkdir(join(pkgDir, 'dist'), { recursive: true });
  await writeFile(
    join(pkgDir, 'package.json'),
    JSON.stringify({ name: 'vercel', version })
  );
  await executable(join(pkgDir, 'dist', 'vc.js'), '#!/usr/bin/env node\n');
  await mkdir(join(prefix, 'bin'), { recursive: true });
  await symlink(join(pkgDir, 'dist', 'vc.js'), join(prefix, 'bin', 'vercel'));
  return join(prefix, 'bin');
}

/** A Vercel installer install, with its bin link and a second link to it. */
async function installerInstall(version: string) {
  const slot = join(installRoot(), 'versions', 'tracks', 'production', 'a');
  await executable(join(slot, 'vercel'), 'binary');
  await writeFile(
    join(slot, 'metadata.json'),
    JSON.stringify({ track: 'production', version, slot: 'a' })
  );
  await mkdir(join(installRoot(), 'bin'), { recursive: true });
  await symlink(join(slot, 'vercel'), join(installRoot(), 'bin', 'vercel'));
  const localBin = join(root, 'local-bin');
  await mkdir(localBin, { recursive: true });
  await symlink(join(installRoot(), 'bin', 'vercel'), join(localBin, 'vercel'));
  return { bin: join(installRoot(), 'bin'), localBin };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'doctor-installs-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

// The fixtures use symlinks and Unix permissions.
describe.skipIf(process.platform === 'win32')('findPathInstalls', () => {
  it('lists each install in PATH order with its version', async () => {
    const nvm = await npmInstall(join(root, 'nvm'), '59.17.0');
    const { bin } = await installerInstall('65.11.0');

    const installs = await findPathInstalls(
      [nvm, bin].join(delimiter),
      installRoot()
    );

    expect(installs).toEqual([
      { path: join(nvm, 'vercel'), version: '59.17.0', installer: false },
      { path: join(bin, 'vercel'), version: '65.11.0', installer: true },
    ]);
  });

  it('counts links to the same install once', async () => {
    const { bin, localBin } = await installerInstall('65.11.0');

    const installs = await findPathInstalls(
      [localBin, bin, localBin].join(delimiter),
      installRoot()
    );

    expect(installs).toEqual([
      { path: join(localBin, 'vercel'), version: '65.11.0', installer: true },
    ]);
  });

  it('counts a copy from before update tracks as the installer', async () => {
    // `<install root>/versions/<version>/vercel`, with no slot record.
    const binary = join(installRoot(), 'versions', '58.0.0', 'vercel');
    await executable(binary, 'binary');
    const bin = join(installRoot(), 'bin');
    await mkdir(bin, { recursive: true });
    await symlink(binary, join(bin, 'vercel'));

    expect(await findPathInstalls(bin, installRoot())).toEqual([
      { path: join(bin, 'vercel'), version: null, installer: true },
    ]);
  });

  it('counts only copies inside the install root as the installer', async () => {
    // Looks like an installer slot, but the installer doesn't own it.
    const slot = join(
      root,
      'elsewhere',
      'versions',
      'tracks',
      'production',
      'a'
    );
    await executable(join(slot, 'vercel'), 'binary');
    await writeFile(
      join(slot, 'metadata.json'),
      JSON.stringify({ track: 'production', version: '65.11.0', slot: 'a' })
    );

    expect(await findPathInstalls(slot, installRoot())).toEqual([
      { path: join(slot, 'vercel'), version: null, installer: false },
    ]);
  });

  it('follows a pnpm shim to its package', async () => {
    const pkgDir = join(root, 'pnpm', 'global', 'v11', 'x', 'node_modules');
    const vercelDir = join(pkgDir, 'vercel');
    await mkdir(join(vercelDir, 'dist'), { recursive: true });
    await writeFile(
      join(vercelDir, 'package.json'),
      JSON.stringify({ name: 'vercel', version: '59.5.0' })
    );
    await writeFile(join(vercelDir, 'dist', 'vc.js'), '');
    const shimDir = join(root, 'pnpm', 'bin');
    await executable(
      join(shimDir, 'vercel'),
      [
        '#!/bin/sh',
        'basedir=$(dirname "$0")',
        'exec node  "$basedir/../global/v11/x/node_modules/vercel/dist/vc.js" "$@"',
        `# cmd-shim-target=${join(vercelDir, 'dist', 'vc.js')}`,
        '',
      ].join('\n')
    );

    expect(await findPathInstalls(shimDir, installRoot())).toEqual([
      { path: join(shimDir, 'vercel'), version: '59.5.0', installer: false },
    ]);
  });

  it('reads the version of a Homebrew install from its path', async () => {
    const cask = join(root, 'Caskroom', 'vercel', '64.0.0');
    await executable(join(cask, 'vercel'), 'binary');
    const brewBin = join(root, 'brew-bin');
    await mkdir(brewBin);
    await symlink(join(cask, 'vercel'), join(brewBin, 'vercel'));

    expect(await findPathInstalls(brewBin, installRoot())).toEqual([
      { path: join(brewBin, 'vercel'), version: '64.0.0', installer: false },
    ]);
  });

  it('keeps an install whose version it cannot read', async () => {
    const shims = join(root, 'shims');
    await executable(
      join(shims, 'vercel'),
      '#!/bin/sh\nexec asdf exec vercel "$@"\n'
    );

    expect(await findPathInstalls(shims, installRoot())).toEqual([
      { path: join(shims, 'vercel'), version: null, installer: false },
    ]);
  });

  it('ignores files that are not executable and missing directories', async () => {
    const dir = join(root, 'plain');
    await mkdir(dir);
    await writeFile(join(dir, 'vercel'), '');

    expect(
      await findPathInstalls(
        [dir, join(root, 'missing'), ''].join(delimiter),
        installRoot()
      )
    ).toEqual([]);
  });

  it('ignores a version that is not semver', async () => {
    const bin = await npmInstall(join(root, 'npm'), '\u001b[31mforged');

    expect(await findPathInstalls(bin, installRoot())).toEqual([
      { path: join(bin, 'vercel'), version: null, installer: false },
    ]);
  });
});
