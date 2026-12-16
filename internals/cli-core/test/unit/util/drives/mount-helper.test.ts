import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { createGzip } from 'node:zlib';
import tar from 'tar-fs';
import { describe, expect, it, vi } from 'vitest';
import {
  getMountHelper,
  getMountHelperPackage,
} from '../../../../src/util/drives/mount-helper';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';

const PACKAGE = '@vercel/drives-mount-linux-arm64';
const BINARY = '#!/bin/sh\necho helper\n';
const RELEASE = {
  version: '1.2.3',
  sha256: { [PACKAGE]: createHash('sha256').update(BINARY).digest('hex') },
};

async function tarball(files: Record<string, string>, link?: string) {
  const root = setupTmpDir();
  for (const [path, data] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), data);
  }
  if (link) symlinkSync('/etc/passwd', join(root, link));
  return buffer(tar.pack(root).pipe(createGzip()));
}

function fakeRegistry(body?: Buffer, status = 200) {
  return vi.fn(async (_url: string) => {
    const stream = body ? Readable.toWeb(Readable.from([body])) : null;
    return new Response(stream as never, { status });
  });
}

function helperPath(cacheRoot: string) {
  return join(cacheRoot, 'drives-mount', '1.2.3', 'drives-mount');
}

describe('getMountHelperPackage', () => {
  it('names the package for macOS and Linux', () => {
    expect(getMountHelperPackage('darwin', 'arm64')).toBe(
      '@vercel/drives-mount-darwin-arm64'
    );
    expect(getMountHelperPackage('linux', 'x64')).toBe(
      '@vercel/drives-mount-linux-x64'
    );
  });

  it('has none for other platforms', () => {
    expect(getMountHelperPackage('win32', 'x64')).toBeUndefined();
    expect(getMountHelperPackage('linux', 'constructor')).toBeUndefined();
  });
});

describe('getMountHelper', () => {
  it('downloads the helper from npm and checks it', async () => {
    const cacheRoot = setupTmpDir();
    const fetch = fakeRegistry(
      await tarball({ 'package/bin/drives-mount': BINARY })
    );
    const onInstall = vi.fn();

    const helper = await getMountHelper(PACKAGE, {
      cacheRoot,
      release: RELEASE,
      fetch: fetch as never,
      onInstall,
    });

    expect(helper).toBe(helperPath(cacheRoot));
    expect(readFileSync(helper, 'utf8')).toBe(BINARY);
    if (process.platform !== 'win32') {
      expect(statSync(helper).mode & 0o777).toBe(0o755);
    }
    expect(fetch).toHaveBeenCalledWith(
      'https://registry.npmjs.org/@vercel/drives-mount-linux-arm64/-/drives-mount-linux-arm64-1.2.3.tgz'
    );
    expect(onInstall).toHaveBeenCalledOnce();
    expect(readdirSync(join(cacheRoot, 'drives-mount', '1.2.3'))).toEqual([
      'drives-mount',
    ]);
  });

  it('reuses a cached helper that matches', async () => {
    const cacheRoot = setupTmpDir();
    mkdirSync(join(cacheRoot, 'drives-mount', '1.2.3'), { recursive: true });
    writeFileSync(helperPath(cacheRoot), BINARY);
    const fetch = fakeRegistry();

    await getMountHelper(PACKAGE, {
      cacheRoot,
      release: RELEASE,
      fetch: fetch as never,
    });

    expect(fetch).not.toHaveBeenCalled();
  });

  it('downloads again over a cached helper that was changed', async () => {
    const cacheRoot = setupTmpDir();
    mkdirSync(join(cacheRoot, 'drives-mount', '1.2.3'), { recursive: true });
    writeFileSync(helperPath(cacheRoot), 'changed');
    const fetch = fakeRegistry(
      await tarball({ 'package/bin/drives-mount': BINARY })
    );

    const helper = await getMountHelper(PACKAGE, {
      cacheRoot,
      release: RELEASE,
      fetch: fetch as never,
    });

    expect(fetch).toHaveBeenCalledOnce();
    expect(readFileSync(helper, 'utf8')).toBe(BINARY);
  });

  it("refuses a download that doesn't match", async () => {
    const cacheRoot = setupTmpDir();
    const fetch = fakeRegistry(
      await tarball({ 'package/bin/drives-mount': 'other' })
    );

    await expect(
      getMountHelper(PACKAGE, {
        cacheRoot,
        release: RELEASE,
        fetch: fetch as never,
      })
    ).rejects.toThrow("doesn't match the SHA-256");
    expect(existsSync(helperPath(cacheRoot))).toBe(false);
    expect(readdirSync(join(cacheRoot, 'drives-mount', '1.2.3'))).toEqual([]);
  });

  it('skips links in the tarball', async () => {
    const cacheRoot = setupTmpDir();
    const fetch = fakeRegistry(await tarball({}, 'package'));

    await expect(
      getMountHelper(PACKAGE, {
        cacheRoot,
        release: RELEASE,
        fetch: fetch as never,
      })
    ).rejects.toThrow('has no drives-mount binary');
  });

  it('says when the helper of this version is not on npm', async () => {
    await expect(
      getMountHelper(PACKAGE, {
        cacheRoot: setupTmpDir(),
        release: RELEASE,
        fetch: fakeRegistry(undefined, 404) as never,
      })
    ).rejects.toThrow(
      '@vercel/drives-mount-linux-arm64@1.2.3 is not published'
    );
  });

  it('refuses to download without a released SHA-256', async () => {
    const fetch = fakeRegistry();

    await expect(
      getMountHelper(PACKAGE, {
        cacheRoot: setupTmpDir(),
        release: { version: '1.2.3', sha256: {} },
        fetch: fetch as never,
      })
    ).rejects.toThrow('released without it');
    expect(fetch).not.toHaveBeenCalled();
  });
});
