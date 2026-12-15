import { access, readFile, realpath, stat } from 'fs/promises';
import { constants } from 'fs';
import { delimiter, dirname, isAbsolute, join, resolve, sep } from 'path';
import semver from 'semver';
import { getInstallRoot } from '../../util/native-install';
import {
  listNativeTrackSlots,
  slotBinaryPath,
} from '../../util/native-install-layout';
import { isInstallerManagedPath } from '../../util/native-self-update';

export interface PathInstall {
  /** The `vercel` file found on PATH, as PATH names it. */
  path: string;
  /** The version it runs, or null when it can't be read from its files. */
  version: string | null;
  /** True for a copy the Vercel installer manages. */
  installer: boolean;
}

const COMMAND_NAMES =
  process.platform === 'win32'
    ? ['vercel.exe', 'vercel.cmd', 'vercel.ps1', 'vercel']
    : ['vercel'];

// npm, pnpm, and Yarn shims are a few hundred bytes; a binary is far larger.
const MAX_SHIM_BYTES = 16 * 1024;

async function isExecutable(file: string): Promise<boolean> {
  try {
    if (!(await stat(file)).isFile()) return false;
    if (process.platform !== 'win32') await access(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The file a package manager's shim script starts, such as pnpm's
 * `~/Library/pnpm/bin/vercel` or npm's `vercel.cmd` on Windows.
 */
async function readShimTarget(file: string): Promise<string | null> {
  let text: string;
  try {
    if ((await stat(file)).size > MAX_SHIM_BYTES) return null;
    text = await readFile(file, 'utf8');
  } catch {
    return null;
  }
  if (text.includes('\0')) return null;

  const pnpmTarget = /^# cmd-shim-target=(.+)$/m.exec(text)?.[1]?.trim();
  if (pnpmTarget && isAbsolute(pnpmTarget)) return pnpmTarget;

  // `"$basedir/node_modules/vercel/dist/vc.js"` or `"%dp0%\node_modules\..."`
  const relativeTarget =
    /(?:\$basedir|%~?dp0%?)[\\/]([^"'\s]*node_modules[\\/]vercel[\\/][^"'\s]+)/.exec(
      text
    )?.[1];
  if (relativeTarget) {
    return resolve(dirname(file), relativeTarget.split(/[\\/]/).join(sep));
  }
  return null;
}

async function readJson(file: string): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = JSON.parse(await readFile(file, 'utf8'));
    return value && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Only an exact version, as written: `65.11.0`, not `v65.11.0`. */
function validVersion(value: unknown): string | null {
  return typeof value === 'string' && semver.valid(value) === value
    ? value
    : null;
}

/** The Vercel installer's own record of what it installed. */
interface Installer {
  root: string;
  /** Version of each slot's binary, by its real path. */
  versions: Map<string, string>;
}

async function readInstaller(root: string): Promise<Installer> {
  const versions = new Map<string, string>();
  const slots = await listNativeTrackSlots(root).catch(() => []);
  for (const { track, slot, version } of slots) {
    const binary = slotBinaryPath(root, track, slot);
    const valid = validVersion(version);
    if (valid) versions.set(await realpath(binary).catch(() => binary), valid);
  }
  return { root, versions };
}

/**
 * What a `vercel` file runs: the same install for every name that reaches it
 * (`id`), and its version, read from files so no old CLI is started.
 */
async function identify(
  file: string,
  installer: Installer
): Promise<{ id: string; version: string | null; installer: boolean }> {
  let target = await realpath(file).catch(() => file);
  const shimTarget = await readShimTarget(target);
  if (shimTarget) target = await realpath(shimTarget).catch(() => shimTarget);

  // The installer decides what's its own, the same way `vercel upgrade` does.
  // A copy from before update tracks has no slot record, so no known version.
  if (await isInstallerManagedPath(target, installer.root)) {
    return {
      id: target,
      version: installer.versions.get(target) ?? null,
      installer: true,
    };
  }

  // Homebrew: `.../Caskroom/vercel/<version>/vercel`.
  const cask = /[\\/]Caskroom[\\/]vercel[\\/]([^\\/]+)[\\/]/.exec(target);
  if (cask) {
    return { id: target, version: validVersion(cask[1]), installer: false };
  }

  // npm, pnpm, Yarn, and Bun: the `vercel` package that holds the entry file.
  let dir = dirname(target);
  for (let i = 0; i < 4; i++) {
    const manifest = await readJson(join(dir, 'package.json'));
    if (manifest?.name === 'vercel') {
      return {
        id: dir,
        version: validVersion(manifest.version),
        installer: false,
      };
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return { id: target, version: null, installer: false };
}

/**
 * Every Vercel CLI install a shell can run as `vercel`, in PATH order, so the
 * first is the one that runs. Names that reach the same install, such as a
 * link to the installer's binary, count once.
 */
export async function findPathInstalls(
  pathValue = process.env.PATH ?? '',
  installRoot = getInstallRoot()
): Promise<PathInstall[]> {
  const installer = await readInstaller(installRoot);
  const files: string[] = [];
  const seenFiles = new Set<string>();
  for (const entry of pathValue.split(delimiter)) {
    if (!entry) continue;
    for (const name of COMMAND_NAMES) {
      const file = join(entry, name);
      if (seenFiles.has(file)) continue;
      seenFiles.add(file);
      files.push(file);
    }
  }

  const found = await Promise.all(
    files.map(async file =>
      (await isExecutable(file))
        ? { file, ...(await identify(file, installer)) }
        : null
    )
  );

  const installs: PathInstall[] = [];
  const seenIds = new Set<string>();
  for (const install of found) {
    if (!install || seenIds.has(install.id)) continue;
    seenIds.add(install.id);
    installs.push({
      path: install.file,
      version: install.version,
      installer: install.installer,
    });
  }
  return installs;
}
