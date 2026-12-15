import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'child_process';
import execa from 'execa';
import {
  mkdirp,
  mkdtemp,
  readdir,
  readFile,
  remove,
  writeFile,
} from 'fs-extra';
import { tmpdir } from 'os';
import { join } from 'path';
import { createGo, newestSupportedGoVersion } from '../src/go-helpers';

const { cacheRoot } = await vi.hoisted(async () => {
  const { mkdtemp } = await import('fs/promises');
  const { tmpdir } = await import('os');
  const { join } = await import('path');
  return { cacheRoot: await mkdtemp(join(tmpdir(), 'go-download-cache-')) };
});

vi.mock('xdg-app-paths', () => ({
  default: () => ({ cache: () => cacheRoot }),
}));
vi.mock('execa', () => ({ default: vi.fn() }));

const posix = process.platform !== 'win32';
const version = newestSupportedGoVersion();
const goArch = process.arch === 'x64' ? 'amd64' : process.arch;
const url = `https://dl.google.com/go/go${version}.${process.platform}-${goArch}.tar.gz`;
const installDir = join(
  cacheRoot,
  'golang',
  `${version}_${process.platform}_${process.arch}`
);

let workPath: string;
let archive: Uint8Array;

async function createSdkArchive(): Promise<Uint8Array> {
  const staging = await mkdtemp(join(tmpdir(), 'go-sdk-'));
  try {
    await mkdirp(join(staging, 'go', 'bin'));
    await writeFile(join(staging, 'go', 'bin', 'go'), 'fake go');
    const file = join(staging, 'go.tar.gz');
    execFileSync('tar', ['-czf', file, '-C', staging, 'go'], {
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
    return new Uint8Array(await readFile(file));
  } finally {
    await remove(staging);
  }
}

function createGoWithoutInstalledToolchain() {
  return createGo({ workPath, opts: { env: { PATH: '/nonexistent' } } });
}

beforeEach(async () => {
  workPath = await mkdtemp(join(tmpdir(), 'go-download-work-'));
  vi.mocked(execa).mockRejectedValue(new Error('go: command not found'));
  if (posix && !archive) archive = await createSdkArchive();
});

afterEach(async () => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  await remove(workPath);
  await remove(join(cacheRoot, 'golang'));
});

afterAll(async () => {
  await remove(cacheRoot);
});

it.runIf(posix)(
  'downloads the selected Go SDK with fetch and installs it in the global cache',
  async () => {
    const fetchMock = vi.fn(async () => new Response(archive));
    vi.stubGlobal('fetch', fetchMock);

    const go = await createGoWithoutInstalledToolchain();

    expect(fetchMock).toHaveBeenCalledWith(url);
    expect(go.resolvedVersion).toBe(version);
    expect(await readFile(join(installDir, 'bin', 'go'), 'utf8')).toBe(
      'fake go'
    );
    expect(
      await readFile(join(installDir, '.vercel-go-install-complete'), 'utf8')
    ).toBe(version);
  }
);

it('reports the URL and status of a failed download', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('Not Found', { status: 404 }))
  );

  await expect(createGoWithoutInstalledToolchain()).rejects.toThrow(
    /^Failed to download: https:\/\/dl\.google\.com\/go\/go\S+ \(404\)$/
  );
});

it.runIf(posix)(
  'removes the partial install when the archive is truncated',
  async () => {
    const truncated = archive.subarray(0, Math.floor(archive.length / 2));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(truncated))
    );

    await expect(createGoWithoutInstalledToolchain()).rejects.toMatchObject({
      tarCode: 'TAR_ABORT',
    });
    expect(await readdir(join(cacheRoot, 'golang'))).toEqual([]);
  }
);
