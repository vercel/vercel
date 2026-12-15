import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import execa from 'execa';
import { mkdtemp, remove, writeFile } from 'fs-extra';
import { tmpdir } from 'os';
import { join } from 'path';
import { createGo, GoWrapper } from '../src/go-helpers';

vi.mock('execa', () => ({ default: vi.fn() }));

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'go-adapter-toolchain-'));
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Unexpected toolchain download');
    })
  );
});
afterEach(async () => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  await remove(root);
});

function installed(version: string) {
  vi.mocked(execa).mockImplementation(
    () =>
      Object.assign(
        Promise.resolve({ stdout: `go version go${version} linux/amd64` }),
        { stdout: undefined, stderr: undefined }
      ) as never
  );
}

it('raises an older module requirement to the consuming compiler minimum', async () => {
  await writeFile(join(root, 'go.mod'), 'module example.com/app\ngo 1.23.0\n');
  installed('1.24.13');
  const go = await createGo({
    modulePath: root,
    workPath: root,
    minimumVersion: '1.24.0',
  });
  expect(go.resolvedVersion).toBe('1.24.13');
});

it('preserves the existing Go builder version selection without a minimum', async () => {
  await writeFile(join(root, 'go.mod'), 'module example.com/app\ngo 1.23.0\n');
  installed('1.23.0');
  const go = await createGo({ modulePath: root, workPath: root });
  expect(go.resolvedVersion).toBe('1.23.0');
  expect(go.versionSource).toMatchObject({ kind: 'go.mod', directive: 'go' });
});

it('honors a supported explicit toolchain', async () => {
  await writeFile(
    join(root, 'go.mod'),
    'module example.com/app\ngo 1.24.0\ntoolchain go1.25.3\n'
  );
  installed('1.25.3');
  const go = await createGo({
    modulePath: root,
    workPath: root,
    minimumVersion: '1.24.0',
  });
  expect(go.resolvedVersion).toBe('1.25.3');
  expect(go.versionSource).toMatchObject({ directive: 'toolchain' });
});

it('rejects an explicit toolchain below the consuming compiler minimum', async () => {
  await writeFile(
    join(root, 'go.mod'),
    'module example.com/app\ngo 1.23.0\ntoolchain go1.23.12\n'
  );
  await expect(
    createGo({ modulePath: root, workPath: root, minimumVersion: '1.24.0' })
  ).rejects.toThrow('requires Go 1.24.0 or newer');
  expect(execa).not.toHaveBeenCalled();
});

it('downloads the full module graph and verifies it using the supplied private-module environment', async () => {
  installed('1.24.13');
  const env = {
    PATH: '/go/bin',
    GOPRIVATE: 'private.example/*',
    GOPROXY: 'https://proxy.example',
    GIT_CONFIG_COUNT: '1',
  };
  const go = new GoWrapper(env, { cwd: root }, '1.24.13');
  await go.downloadModules();
  await go.verifyModules();
  expect(execa).toHaveBeenNthCalledWith(
    1,
    'go',
    ['mod', 'download', 'all'],
    expect.objectContaining({ cwd: root, env, extendEnv: false })
  );
  expect(execa).toHaveBeenNthCalledWith(
    2,
    'go',
    ['mod', 'verify'],
    expect.objectContaining({ cwd: root, env, extendEnv: false })
  );
});
