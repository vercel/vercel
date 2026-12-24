import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mkdtemp,
  mkdirp,
  lstat,
  pathExists,
  readFile,
  realpath,
  remove,
  symlink,
  writeFile,
} from 'fs-extra';
import { tmpdir } from 'os';
import { delimiter, dirname, join } from 'path';
import execa from 'execa';
import { createGo, GoWrapper, localCacheDir } from '@vercel/go/dist/toolchain';
import {
  materializeGoCache,
  prepareGoBuildCache,
} from '../../src/go-runtime/cache';
import { hasGoRoutes, prepareGoBuild } from '../../src/go-runtime/prepare';

vi.mock('execa', () => ({ default: vi.fn() }));
vi.mock('@vercel/go/dist/toolchain', async () => {
  const actual = await import('../../../go/src/toolchain');
  return {
    ...actual,
    createGo: vi.fn(),
  };
});
vi.mock('../../src/go-runtime/cache', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../src/go-runtime/cache')>();
  return {
    ...actual,
    materializeGoCache: vi.fn(actual.materializeGoCache),
    prepareGoBuildCache: vi.fn(),
  };
});

let root: string;
const goExecutable = process.platform === 'win32' ? 'go.exe' : 'go';

async function route(name: string, module = 'go 1.24.0\n') {
  const file = join(root, name);
  await mkdirp(dirname(file));
  await writeFile(file, 'package handler\n');
  await writeFile(join(root, 'go.mod'), `module example.com/app\n${module}`);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'next-go-prepare-'));
  vi.mocked(createGo).mockImplementation(
    async options =>
      ({
        getEnv: () => ({ ...options.opts?.env }),
        resolvedVersion: '1.24.13',
        versionSource: { kind: 'default' },
      }) as GoWrapper
  );
  vi.mocked(execa).mockResolvedValue({ stdout: '/prepared/go' } as never);
  vi.mocked(prepareGoBuildCache).mockResolvedValue(
    join(root, 'external-build-cache')
  );
  vi.spyOn(GoWrapper.prototype, 'downloadModules').mockResolvedValue(
    {} as never
  );
  vi.spyOn(GoWrapper.prototype, 'verifyModules').mockResolvedValue({} as never);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  await remove(root);
});

describe('Next adapter Go preparation', () => {
  it.each([
    'proxy.go',
    'src/proxy.go',
  ])('prepares a proxy-only application at %s', async source => {
    await route(source);
    expect(await hasGoRoutes(root)).toBe(true);
    const env = await prepareGoBuild({
      entryPath: root,
      env: {},
      isAdapterEnabled: true,
    });
    expect(env?.TURBOPACK_GO).toBe(join('/prepared/go', 'bin', goExecutable));
    expect(GoWrapper.prototype.downloadModules).toHaveBeenCalledTimes(1);
    expect(GoWrapper.prototype.verifyModules).toHaveBeenCalledTimes(1);
  });

  it('leaves a Node-only application and its environment unchanged', async () => {
    const env = { PATH: '/original/bin', GOPROXY: 'https://private.example' };
    expect(await hasGoRoutes(root)).toBe(false);
    expect(
      await prepareGoBuild({ entryPath: root, env, isAdapterEnabled: true })
    ).toBeUndefined();
    expect(env).toEqual({
      PATH: '/original/bin',
      GOPROXY: 'https://private.example',
    });
    expect(createGo).not.toHaveBeenCalled();
    expect(execa).not.toHaveBeenCalled();
    expect(await pathExists(join(root, '.vercel'))).toBe(false);
  });

  it('does not prepare Go on the legacy builder path', async () => {
    await route('app/api/route.go');
    expect(
      await prepareGoBuild({
        entryPath: root,
        env: {},
        isAdapterEnabled: false,
      })
    ).toBeUndefined();
    expect(createGo).not.toHaveBeenCalled();
    expect(GoWrapper.prototype.downloadModules).not.toHaveBeenCalled();
  });

  it('ignores src/app when a root app directory is active', async () => {
    await mkdirp(join(root, 'app'));
    await route('src/app/api/route.go');
    await remove(join(root, 'go.mod'));
    expect(await hasGoRoutes(root)).toBe(false);
    expect(
      await prepareGoBuild({ entryPath: root, env: {}, isAdapterEnabled: true })
    ).toBeUndefined();
    expect(createGo).not.toHaveBeenCalled();
  });

  it.each([
    'app/_examples/route.go',
    'src/app/api/_private/nested/route.go',
  ])('ignores private directories in %s', async name => {
    await route(name);
    await remove(join(root, 'go.mod'));
    expect(await hasGoRoutes(root)).toBe(false);
    expect(
      await prepareGoBuild({
        entryPath: root,
        env: {},
        isAdapterEnabled: true,
      })
    ).toBeUndefined();
    expect(createGo).not.toHaveBeenCalled();
  });

  it.each([
    'app/route.go',
    'src/app/api/[id]/route.go',
  ])('prepares %s and passes the complete environment to dependency commands', async name => {
    await route(name, 'go 1.24.0\ntoolchain go1.24.13\n');
    const env = {
      PATH: '/original/bin',
      GOPROXY: 'https://proxy.example',
      GOPRIVATE: 'private.example/*',
      SSH_AUTH_SOCK: '/agent/socket',
      GOMODCACHE: '/unpersisted/modules',
      GOCACHE: '/unpersisted/build',
    };
    const result = await prepareGoBuild({
      entryPath: root,
      env,
      isAdapterEnabled: true,
    });
    expect(createGo).toHaveBeenCalledWith(
      expect.objectContaining({
        modulePath: root,
        workPath: root,
        minimumVersion: '1.24.0',
        opts: {
          cwd: root,
          env: { ...env, GOENV: 'off', GOTOOLCHAIN: 'local', GOWORK: 'off' },
        },
      })
    );
    expect(result).toMatchObject({
      GOPROXY: env.GOPROXY,
      GOPRIVATE: env.GOPRIVATE,
      SSH_AUTH_SOCK: env.SSH_AUTH_SOCK,
      GOROOT: '/prepared/go',
      TURBOPACK_GO: join('/prepared/go', 'bin', goExecutable),
      GOMODCACHE: join(root, localCacheDir, 'pkg/mod'),
      GOCACHE: join(root, 'external-build-cache'),
    });
    expect(GoWrapper.prototype.downloadModules).toHaveBeenCalledOnce();
    expect(GoWrapper.prototype.verifyModules).toHaveBeenCalledOnce();
    expect(
      vi.mocked(GoWrapper.prototype.downloadModules).mock.invocationCallOrder[0]
    ).toBeLessThan(
      vi.mocked(GoWrapper.prototype.verifyModules).mock.invocationCallOrder[0]
    );
    expect(
      vi.mocked(GoWrapper.prototype.verifyModules).mock.invocationCallOrder[0]
    ).toBeLessThan(vi.mocked(materializeGoCache).mock.invocationCallOrder[0]);
    expect(
      vi.mocked(materializeGoCache).mock.invocationCallOrder[0]
    ).toBeLessThan(vi.mocked(execa).mock.invocationCallOrder[0]);
    expect(env.GOMODCACHE).toBe('/unpersisted/modules');
  });

  it('materializes a shared SDK after module verification and keeps cold and warm compiler paths stable', async () => {
    await route('app/api/route.go');
    const globalSDK = join(root, 'global-sdk');
    const cacheDir = join(root, localCacheDir);
    await mkdirp(join(globalSDK, 'bin'));
    await writeFile(
      join(globalSDK, 'bin', goExecutable),
      'shared Go executable'
    );
    await mkdirp(dirname(cacheDir));
    await symlink(globalSDK, cacheDir);
    const env = { PATH: '/original/bin', GOPATH: '/original/gopath' };
    vi.mocked(createGo).mockImplementation(
      async options =>
        ({
          getEnv: () => ({
            ...options.opts?.env,
            GOROOT: cacheDir,
            PATH: `${join(cacheDir, 'bin')}${delimiter}${env.PATH}`,
          }),
          resolvedVersion: '1.24.13',
          versionSource: { kind: 'default' },
        }) as GoWrapper
    );
    vi.mocked(GoWrapper.prototype.downloadModules).mockImplementationOnce(
      async function (this: GoWrapper) {
        expect((await lstat(cacheDir)).isSymbolicLink()).toBe(true);
        await writeFile(
          join(this.getEnv().GOMODCACHE!, 'downloaded-module'),
          'downloaded dependency'
        );
        return {} as never;
      }
    );
    vi.mocked(GoWrapper.prototype.verifyModules).mockImplementationOnce(
      async () => {
        expect((await lstat(cacheDir)).isSymbolicLink()).toBe(true);
        return {} as never;
      }
    );
    vi.mocked(execa).mockImplementation(async () => {
      expect((await lstat(cacheDir)).isDirectory()).toBe(true);
      expect(
        await readFile(join(cacheDir, 'pkg/mod/downloaded-module'), 'utf8')
      ).toBe('downloaded dependency');
      return { stdout: cacheDir } as never;
    });

    const cold = await prepareGoBuild({
      entryPath: root,
      env,
      isAdapterEnabled: true,
    });
    const canonicalColdPaths = await Promise.all(
      [cold!.GOROOT!, cold!.TURBOPACK_GO!, cold!.GOMODCACHE!].map(path =>
        realpath(path)
      )
    );
    const warm = await prepareGoBuild({
      entryPath: root,
      env,
      isAdapterEnabled: true,
    });
    expect(warm).toEqual(cold);
    expect(cold).toMatchObject({
      GOROOT: cacheDir,
      TURBOPACK_GO: join(cacheDir, 'bin', goExecutable),
      GOMODCACHE: join(cacheDir, 'pkg/mod'),
      GOCACHE: join(root, 'external-build-cache'),
      GOPATH: env.GOPATH,
      PATH: `${join(cacheDir, 'bin')}${delimiter}${env.PATH}`,
    });
    expect(
      await Promise.all(
        [warm!.GOROOT!, warm!.TURBOPACK_GO!, warm!.GOMODCACHE!].map(path =>
          realpath(path)
        )
      )
    ).toEqual(canonicalColdPaths);
    expect(canonicalColdPaths).toEqual([
      await realpath(cacheDir),
      join(await realpath(cacheDir), 'bin', goExecutable),
      join(await realpath(cacheDir), 'pkg/mod'),
    ]);
    expect(await readFile(join(globalSDK, 'bin', goExecutable), 'utf8')).toBe(
      'shared Go executable'
    );
  });

  it('prepares distinct route modules with the greatest required toolchain', async () => {
    await route('app/api/route.go', 'go 1.24.0\n');
    await route('app/worker/route.go', 'go 1.24.0\n');
    await writeFile(
      join(root, 'app/worker/go.mod'),
      'module example.com/worker\ngo 1.26.0\ntoolchain go1.26.8\n'
    );
    await prepareGoBuild({ entryPath: root, env: {}, isAdapterEnabled: true });
    expect(createGo).toHaveBeenCalledWith(
      expect.objectContaining({ modulePath: join(root, 'app/worker') })
    );
    expect(GoWrapper.prototype.downloadModules).toHaveBeenCalledTimes(2);
    expect(GoWrapper.prototype.verifyModules).toHaveBeenCalledTimes(2);
  });

  it('fails before downloading for a pinned unsupported toolchain', async () => {
    await route('app/api/route.go', 'go 1.23.0\ntoolchain go1.23.12\n');
    await expect(
      prepareGoBuild({ entryPath: root, env: {}, isAdapterEnabled: true })
    ).rejects.toThrow('require Go 1.24.0 or newer');
    expect(createGo).not.toHaveBeenCalled();
  });

  it('does not use a go.mod outside the Next.js project', async () => {
    await route('app/api/route.go');
    await remove(join(root, 'go.mod'));
    await expect(
      prepareGoBuild({ entryPath: root, env: {}, isAdapterEnabled: true })
    ).rejects.toThrow('requires a go.mod within the Next.js project');
    expect(createGo).not.toHaveBeenCalled();
  });

  it.each([
    'downloadModules',
    'verifyModules',
  ] as const)('removes scoped private Git credentials when %s fails', async method => {
    await route('app/api/route.go');
    let credentialsFile = '';
    vi.mocked(GoWrapper.prototype[method]).mockImplementationOnce(
      async function (this: GoWrapper) {
        const env = this.getEnv();
        expect(env.GIT_CONFIG_COUNT).toBe('2');
        expect(env.GIT_CONFIG_KEY_0).toBe('http.extraheader');
        expect(env.GIT_CONFIG_KEY_1).toBe('credential.helper');
        credentialsFile =
          /--file='(.*)'/.exec(env.GIT_CONFIG_VALUE_1 || '')?.[1] || '';
        expect(await readFile(credentialsFile, 'utf8')).toBe(
          'https://user:password@private.example'
        );
        expect(credentialsFile.startsWith(root)).toBe(false);
        throw new Error('module preparation failed');
      }
    );
    const env = {
      GIT_CREDENTIALS: 'https://user:password@private.example',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.extraheader',
      GIT_CONFIG_VALUE_0: 'existing',
    };
    await expect(
      prepareGoBuild({ entryPath: root, env, isAdapterEnabled: true })
    ).rejects.toThrow('module preparation failed');
    expect(await pathExists(credentialsFile)).toBe(false);
    expect(env.GIT_CONFIG_COUNT).toBe('1');
    expect(env).not.toHaveProperty('GIT_CONFIG_KEY_1');
  });

  it('removes scoped private Git credentials before materialization can fail', async () => {
    await route('app/api/route.go');
    let credentialsFile = '';
    vi.mocked(GoWrapper.prototype.downloadModules).mockImplementationOnce(
      async function (this: GoWrapper) {
        credentialsFile =
          /--file='(.*)'/.exec(this.getEnv().GIT_CONFIG_VALUE_0 || '')?.[1] ||
          '';
        expect(await pathExists(credentialsFile)).toBe(true);
        return {} as never;
      }
    );
    vi.mocked(materializeGoCache).mockRejectedValueOnce(
      new Error('materialization failed')
    );
    await expect(
      prepareGoBuild({
        entryPath: root,
        env: { GIT_CREDENTIALS: 'https://user:password@private.example' },
        isAdapterEnabled: true,
      })
    ).rejects.toThrow('materialization failed');
    expect(await pathExists(credentialsFile)).toBe(false);
    expect(execa).not.toHaveBeenCalled();
  });
});
