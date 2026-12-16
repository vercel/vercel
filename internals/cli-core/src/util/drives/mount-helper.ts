import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, mkdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { getCachePath } from '@vercel/cli-config';
import tar from 'tar-fs';
import defaultFetch, { toNodeReadable } from '../fetch';
import { MOUNT_HELPER_RELEASE } from './mount-helper-release';

const REGISTRY = 'https://registry.npmjs.org';

const PLATFORMS: Record<string, string> = {
  'darwin-arm64': '@vercel/drives-mount-darwin-arm64',
  'darwin-x64': '@vercel/drives-mount-darwin-x64',
  'linux-arm64': '@vercel/drives-mount-linux-arm64',
  'linux-x64': '@vercel/drives-mount-linux-x64',
};

export function getMountHelperPackage(
  platform: string = process.platform,
  arch: string = process.arch
): string | undefined {
  const key = `${platform}-${arch}`;
  return Object.hasOwn(PLATFORMS, key) ? PLATFORMS[key] : undefined;
}

export interface MountHelperOptions {
  cacheRoot?: string;
  release?: typeof MOUNT_HELPER_RELEASE;
  fetch?: typeof defaultFetch;
  onInstall?: () => void;
}

/**
 * The path of the mount helper this CLI was released with. It is downloaded
 * from npm into `drives-mount/<version>` in the CLI's cache folder on first
 * use, and checked against its SHA-256 every time.
 */
export async function getMountHelper(
  packageName: string,
  {
    cacheRoot = getCachePath(),
    release = MOUNT_HELPER_RELEASE,
    fetch = defaultFetch,
    onInstall,
  }: MountHelperOptions = {}
): Promise<string> {
  const { version } = release;
  const expected = Object.hasOwn(release.sha256, packageName)
    ? release.sha256[packageName]
    : undefined;
  if (!version || !expected) {
    throw new Error('this CLI version was released without it');
  }
  const dir = join(cacheRoot, 'drives-mount', version);
  const helper = join(dir, 'drives-mount');
  if ((await sha256(helper)) === expected) return helper;

  onInstall?.();
  const name = packageName.slice(packageName.indexOf('/') + 1);
  const url = `${REGISTRY}/${packageName}/-/${name}-${version}.tgz`;
  const res = await fetch(url);
  if (!res.ok || !res.body) {
    void res.body?.cancel().catch(() => undefined);
    throw new Error(
      res.status === 404
        ? `${packageName}@${version} is not published on npm`
        : `downloading ${url} failed with HTTP ${res.status}`
    );
  }
  await mkdir(dir, { recursive: true });
  const staging = join(dir, `.${randomUUID()}`);
  try {
    await pipeline(
      toNodeReadable(res.body),
      createGunzip(),
      tar.extract(staging, {
        // Links are how a tarball writes outside the folder it's extracted to.
        ignore: (_name, header) =>
          header?.type !== 'file' && header?.type !== 'directory',
      })
    );
    const binary = join(staging, 'package', 'bin', 'drives-mount');
    const actual = await sha256(binary);
    if (actual === undefined) {
      throw new Error(`${packageName}@${version} has no drives-mount binary`);
    }
    if (actual !== expected) {
      throw new Error(
        `${packageName}@${version} doesn't match the SHA-256 this CLI was released with`
      );
    }
    await chmod(binary, 0o755);
    await rename(binary, helper);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return helper;
}

async function sha256(path: string): Promise<string | undefined> {
  const isFile = await stat(path).then(
    s => s.isFile(),
    () => false
  );
  if (!isFile) return undefined;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
