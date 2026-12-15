import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetRegistriesConfCache,
  __resetStorageDriverCache,
  BUILDAH_RUN_ROOT,
  buildahStorageArgs,
  DOCKER_HUB_MIRROR_FLAG,
} from '../src/storage-driver';

let temporaryDirectory: string;

beforeEach(() => {
  temporaryDirectory = mkdtempSync(join(tmpdir(), 'vercel-storage-driver-'));
  vi.stubEnv('TMPDIR', temporaryDirectory);
  vi.stubEnv('TMP', temporaryDirectory);
  vi.stubEnv('TEMP', temporaryDirectory);
  // Skip the fuse-overlayfs probe; only the registries.conf matters here.
  vi.stubEnv('VERCEL_VCR_DOCKER_STORAGE_DRIVER', 'vfs');
  vi.stubEnv(DOCKER_HUB_MIRROR_FLAG, '');
  __resetStorageDriverCache();
  __resetRegistriesConfCache();
});

afterEach(() => {
  vi.unstubAllEnvs();
  __resetStorageDriverCache();
  __resetRegistriesConfCache();
  rmSync(temporaryDirectory, { recursive: true, force: true });
});

async function readRegistriesConf(): Promise<Record<string, unknown>> {
  const args = await buildahStorageArgs();
  const path = args[args.indexOf('--registries-conf') + 1];
  return parseToml(readFileSync(path, 'utf8'));
}

describe('Buildah registries.conf', () => {
  it('mirrors Docker Hub through mirror.gcr.io', async () => {
    expect(await readRegistriesConf()).toEqual({
      'unqualified-search-registries': ['docker.io'],
      'short-name-mode': 'permissive',
      registry: [
        {
          prefix: 'docker.io',
          location: 'docker.io',
          mirror: [{ location: 'mirror.gcr.io' }],
        },
      ],
    });
  });

  it(`omits the mirror when ${DOCKER_HUB_MIRROR_FLAG}=0`, async () => {
    vi.stubEnv(DOCKER_HUB_MIRROR_FLAG, '0');

    expect(await readRegistriesConf()).toEqual({
      'unqualified-search-registries': ['docker.io'],
      'short-name-mode': 'permissive',
    });
  });
});

describe('Buildah storage roots', () => {
  it('pairs the given graph root with the build container run root', async () => {
    vi.stubEnv('VERCEL_BUILD_IMAGE', 'al2023');

    expect((await buildahStorageArgs('/vercel/other')).slice(0, 4)).toEqual([
      '--root',
      '/vercel/other',
      '--runroot',
      BUILDAH_RUN_ROOT,
    ]);
  });

  it('names no store outside the build container', async () => {
    vi.stubEnv('VERCEL_BUILD_IMAGE', '');

    expect(await buildahStorageArgs('/vercel/other')).not.toContain('--root');
  });
});
