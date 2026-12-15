import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { delimiter, join, sep } from 'path';

const { mockExecFile, mockIsNative, mockFindExecutable, mockDirectory } =
  vi.hoisted(() => ({
    mockExecFile: vi.fn(),
    mockIsNative: vi.fn(),
    mockFindExecutable: vi.fn(),
    mockDirectory: vi.fn(),
  }));

vi.mock('child_process', () => ({
  // The packaged native runtime wraps execFile without Node's promisify
  // metadata. Exercise its callback API rather than mocking a custom promise.
  execFile: (
    file: string,
    args: string[],
    options: object,
    callback: (error: Error | null, stdout?: string, stderr?: string) => void
  ) => {
    mockExecFile(file, args, options).then(
      ({ stdout, stderr }: { stdout: string; stderr: string }) =>
        callback(null, stdout, stderr),
      (error: Error) => callback(error)
    );
  },
}));

vi.mock('fs-extra', () => ({ realpath: vi.fn() }));
vi.mock('../../../src/util/native-install', () => ({
  isNativeBinaryInstall: () => mockIsNative(),
}));
vi.mock('../../../src/util/pkg-name', () => ({ packageName: 'vercel' }));
// The directory and the programs on PATH differ on each machine.
vi.mock('../../../src/util/trusted-executable', () => ({
  findTrustedExecutable: (name: string, env: NodeJS.ProcessEnv) =>
    mockFindExecutable(name, env),
}));
vi.mock('../../../src/util/upgrade-environment', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../src/util/upgrade-environment')
  >()),
  getTrustedUpgradeDirectory: () => mockDirectory(),
}));

import getUpdateCommand, {
  findInstallMarkers,
  getUpdateCommandInfo,
  HomebrewInstallError,
  isGlobal,
  isHomebrewInstall,
} from '../../../src/util/get-update-command';
import {
  trustedUpgradeEnvironment,
  trustedUpgradePath,
} from '../../../src/util/upgrade-environment';
import { realpath } from 'fs-extra';

const realpathMock = vi.mocked(realpath);
const TRUSTED_DIRECTORY = join(sep, 'home', 'me');

// By default every package manager is found under its own name, so a test
// can tell them apart by the file that was started.
function useDefaultProbeMocks() {
  mockFindExecutable.mockImplementation(async (name: string) => name);
  mockDirectory.mockReturnValue(TRUSTED_DIRECTORY);
}

// Package managers run through cmd.exe on Windows (see
// package-manager-invocation.ts). These tests cover starting them directly, so
// they pin the platform, including on Windows CI.
const originalPlatform = process.platform;
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'linux' });
});
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform });
});

describe('getUpdateCommandInfo install detection', () => {
  const originalArgv = process.argv;
  const originalExecPath = process.execPath;

  beforeEach(() => {
    vi.resetAllMocks();
    process.argv = ['/usr/bin/node', '/install/vercel/dist/vc.js'];
    mockIsNative.mockReturnValue(false);
    mockExecFile.mockRejectedValue(new Error('not installed'));
    realpathMock.mockImplementation(async (path: any) => String(path));
    useDefaultProbeMocks();
  });

  afterEach(() => {
    process.argv = originalArgv;
    Object.defineProperty(process, 'execPath', { value: originalExecPath });
  });

  it.each([
    {
      manager: 'npm',
      output: `${join(sep, 'global', 'npm')}\n`,
      installPath: join(sep, 'global', 'npm', 'vercel', 'dist', 'vc.js'),
      command: 'npm i -g vercel@latest',
    },
    {
      manager: 'pnpm',
      output: JSON.stringify([
        {
          dependencies: {
            vercel: { path: join(sep, 'global', 'pnpm', 'vercel') },
          },
        },
      ]),
      installPath: join(sep, 'global', 'pnpm', 'vercel', 'dist', 'vc.js'),
      command: 'pnpm i -g vercel@latest --allow-build=esbuild',
    },
    {
      manager: 'yarn',
      output: `${join(sep, 'global', 'yarn')}\n`,
      installPath: join(
        sep,
        'global',
        'yarn',
        'node_modules',
        'vercel',
        'dist',
        'vc.js'
      ),
      command: 'yarn global add vercel@latest',
    },
  ])('uses positive $manager global-package detection', async ({
    manager,
    output,
    installPath,
    command,
  }) => {
    process.argv[1] = installPath;
    mockExecFile.mockImplementation(async file => {
      if (file === manager) return { stdout: output, stderr: '' };
      throw new Error('not installed');
    });

    await expect(getUpdateCommandInfo()).resolves.toEqual({
      command,
      global: true,
      packageManager: manager,
      assumed: false,
    });
  });

  it('uses positive Bun global-binary detection', async () => {
    const binRoot = join(sep, 'global', 'bun', 'bin');
    const installPath = join(sep, 'global', 'bun', 'vercel', 'dist', 'vc.js');
    process.argv[1] = installPath;
    mockExecFile.mockImplementation(async file => {
      if (file === 'bun') return { stdout: `${binRoot}\n`, stderr: '' };
      throw new Error('not installed');
    });
    realpathMock.mockImplementation(async (path: any) =>
      String(path) === join(binRoot, 'vercel') ? installPath : String(path)
    );

    await expect(getUpdateCommandInfo()).resolves.toEqual({
      command: 'bun add -g vercel@latest',
      global: true,
      packageManager: 'bun',
      assumed: false,
    });
  });

  it('does not infer Bun from a path containing bun', async () => {
    process.argv[1] = join(
      sep,
      'home',
      'bun',
      'project',
      'node_modules',
      'vercel',
      'dist',
      'vc.js'
    );

    await expect(getUpdateCommandInfo()).rejects.toThrow(
      'Could not detect a supported global npm, pnpm, Yarn, or Bun installation'
    );
  });

  it('rejects a local package-manager installation instead of producing a local command', async () => {
    process.argv[1] = join(
      sep,
      'project',
      'node_modules',
      'vercel',
      'dist',
      'vc.js'
    );

    await expect(getUpdateCommandInfo()).rejects.toThrow(
      'Update it with the package manager that installed it.'
    );
  });

  it('uses the startup environment instead of later process mutations', async () => {
    const installPath = join(sep, 'global', 'npm', 'vercel', 'dist', 'vc.js');
    process.argv[1] = installPath;
    const originalPath = process.env.PATH;
    const originalTmpdir = process.env.TMPDIR;
    process.env.PATH = join(sep, 'attacker');
    process.env.TMPDIR = join(sep, 'attacker', 'project');
    process.env.VERCEL_UPGRADE_NPM_COMMAND = join(sep, 'attacker', 'run');
    mockExecFile.mockImplementation(async file => {
      if (file === 'npm') {
        return { stdout: `${join(sep, 'global', 'npm')}\n`, stderr: '' };
      }
      throw new Error('not installed');
    });

    try {
      await expect(getUpdateCommandInfo()).resolves.toMatchObject({
        packageManager: 'npm',
      });
      const npmCall = mockExecFile.mock.calls.find(([file]) => file === 'npm');
      expect(npmCall?.[2]).toEqual(
        expect.objectContaining({
          cwd: TRUSTED_DIRECTORY,
          env: {
            ...trustedUpgradeEnvironment,
            COREPACK_ENABLE_PROJECT_SPEC: '0',
            NODE_DISABLE_COMPILE_CACHE: '1',
            DISABLE_V8_COMPILE_CACHE: '1',
          },
        })
      );
      expect(npmCall?.[2]?.env).not.toBe(process.env);
    } finally {
      if (originalPath === undefined) {
        delete process.env.PATH;
      } else {
        process.env.PATH = originalPath;
      }
      if (originalTmpdir === undefined) {
        delete process.env.TMPDIR;
      } else {
        process.env.TMPDIR = originalTmpdir;
      }
      delete process.env.VERCEL_UPGRADE_NPM_COMMAND;
    }
  });

  it('gives native subprocess wrappers fresh mutable copies of the startup environment', async () => {
    const installPath = join(sep, 'global', 'vercel', 'dist', 'vc.js');
    process.argv[1] = installPath;
    mockExecFile.mockImplementation(async (file, _args, { env }) => {
      expect(env).not.toBe(trustedUpgradeEnvironment);
      expect(env.PKG_EXECPATH).toBe(trustedUpgradeEnvironment.PKG_EXECPATH);
      // Model the native packager's child_process wrapper.
      env.PKG_EXECPATH = 'native-runtime';
      if (file === 'pnpm') {
        return {
          stdout: JSON.stringify([
            {
              dependencies: { vercel: { path: join(sep, 'global', 'vercel') } },
            },
          ]),
          stderr: '',
        };
      }
      throw new Error('not installed');
    });

    await expect(getUpdateCommandInfo()).resolves.toMatchObject({
      packageManager: 'pnpm',
      command: 'pnpm i -g vercel@latest --allow-build=esbuild',
    });
    expect(mockExecFile).toHaveBeenCalledTimes(2);
    expect(Object.isFrozen(trustedUpgradeEnvironment)).toBe(true);
  });

  it('rejects unknown installs instead of assuming global npm', async () => {
    process.argv[1] = join(sep, 'unknown', 'vercel', 'dist', 'vc.js');

    await expect(getUpdateCommandInfo()).rejects.toThrow(
      'Could not detect a supported global npm, pnpm, Yarn, or Bun installation'
    );
    expect(mockExecFile).toHaveBeenCalledWith(
      'npm',
      ['root', '-g'],
      expect.any(Object)
    );
  });

  // npm, pnpm and Yarn are .cmd launchers on Windows, which execFile can't
  // start directly (ENOENT), so detection failed for every Windows install.
  it('runs package managers through cmd.exe on Windows', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const cmd = 'C:\\Windows\\system32\\cmd.exe';
    const root = join(
      sep,
      'Users',
      'Jeff',
      'AppData',
      'Roaming',
      'npm',
      'node_modules'
    );
    process.argv[1] = join(root, 'vercel', 'dist', 'vc.js');
    mockExecFile.mockImplementation(async (file, args) => {
      if (file === cmd && args.at(-1) === '"npm root -g"') {
        return { stdout: `${root}\r\n`, stderr: '' };
      }
      throw new Error('not installed');
    });

    await expect(
      getUpdateCommandInfo({ ...trustedUpgradeEnvironment, ComSpec: cmd })
    ).resolves.toEqual({
      command: 'npm i -g vercel@latest',
      global: true,
      packageManager: 'npm',
      assumed: false,
    });
    expect(mockExecFile).toHaveBeenCalledWith(
      cmd,
      ['/d', '/s', '/c', '"npm root -g"'],
      expect.objectContaining({ windowsVerbatimArguments: true })
    );
  });

  it('passes cancellation through to package-manager detection', async () => {
    const controller = new AbortController();
    mockExecFile.mockImplementation(
      (_file, _args, { signal }: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          });
        })
    );

    const context = getUpdateCommandInfo(undefined, controller.signal);
    const rejection = expect(context).rejects.toThrow('cancelled');
    await vi.waitFor(() => expect(mockExecFile).toHaveBeenCalledOnce());
    controller.abort(new Error('cancelled'));

    await rejection;
    expect(mockExecFile).toHaveBeenCalledWith(
      'npm',
      ['root', '-g'],
      expect.objectContaining({ signal: controller.signal })
    );
  });

  it.each([
    'npm',
    'pnpm',
    'yarn',
    'bun',
  ] as const)('upgrades vercel through %s when its launcher uses a separate native package', async manager => {
    mockIsNative.mockReturnValue(true);
    const root = join(sep, 'global', manager);
    const packageRoot =
      manager === 'pnpm'
        ? join(sep, 'store', 'links', 'vercel', 'node_modules', 'vercel')
        : join(root, 'node_modules', 'vercel');
    const entrypoint = join(packageRoot, 'dist', 'vc.js');
    const nativeExecutable = join(
      root,
      'node_modules',
      '@vercel',
      'vc-native-darwin-arm64',
      'bin',
      'vercel'
    );
    const resolvedNativeExecutable = join(sep, 'native-store', manager, 'vc');
    process.argv[1] = join(sep, 'snapshot', 'vercel', 'vc.js');
    Object.defineProperty(process, 'execPath', {
      value: resolvedNativeExecutable,
    });
    const output = {
      npm: join(root, 'node_modules'),
      pnpm: JSON.stringify([
        { dependencies: { vercel: { path: packageRoot } } },
      ]),
      yarn: root,
      bun: join(root, 'bin'),
    }[manager];
    mockExecFile.mockImplementation(async file => {
      if (file === manager) return { stdout: `${output}\n`, stderr: '' };
      throw new Error('not installed');
    });
    realpathMock.mockImplementation(async (path: any) => {
      if (String(path) === nativeExecutable) return resolvedNativeExecutable;
      if (String(path) === join(root, 'bin', 'vercel')) return entrypoint;
      return String(path);
    });

    const info = await getUpdateCommandInfo({
      ...trustedUpgradeEnvironment,
      VERCEL_CLI_PACKAGE_ENTRYPOINT: entrypoint,
      VERCEL_CLI_PACKAGE_EXECUTABLE: nativeExecutable,
    });
    const commands = {
      npm: 'npm i -g vercel@latest',
      pnpm: 'pnpm i -g vercel@latest --allow-build=esbuild',
      yarn: 'yarn global add vercel@latest',
      bun: 'bun add -g vercel@latest',
    };
    expect(info).toEqual({
      command: commands[manager],
      global: true,
      packageManager: manager,
      assumed: false,
    });
    expect(info.command).not.toContain('@vercel/vc-native');
    expect(info.command).not.toContain('--force');
    expect(realpathMock).not.toHaveBeenCalledWith(process.argv[1]);
    if (manager === 'pnpm') {
      expect(mockExecFile).toHaveBeenCalledWith(
        'pnpm',
        ['list', '-g', 'vercel', '--depth=0', '--json'],
        expect.any(Object)
      );
    }
  });

  it('does not treat a local native launcher as a global vercel installation', async () => {
    mockIsNative.mockReturnValue(true);
    mockExecFile.mockImplementation(async file => {
      if (file === 'npm') {
        return { stdout: join(sep, 'global', 'node_modules'), stderr: '' };
      }
      throw new Error('not installed');
    });

    await expect(
      getUpdateCommandInfo({
        ...trustedUpgradeEnvironment,
        VERCEL_CLI_PACKAGE_EXECUTABLE: process.execPath,
        VERCEL_CLI_PACKAGE_ENTRYPOINT: join(
          sep,
          'project',
          'node_modules',
          'vercel',
          'dist',
          'vc.js'
        ),
      })
    ).rejects.toThrow('Could not detect a supported global');
  });

  it('rejects native installs without a vercel launcher instead of upgrading the legacy wrapper', async () => {
    mockIsNative.mockReturnValue(true);
    Object.defineProperty(process, 'execPath', {
      value: join(sep, 'global', '@vercel', 'vc-native', 'bin', 'vercel'),
    });
    realpathMock.mockRejectedValue(new Error('snapshot path'));

    await expect(
      getUpdateCommandInfo({
        ...trustedUpgradeEnvironment,
        VERCEL_CLI_PACKAGE_ENTRYPOINT: undefined,
        VERCEL_CLI_PACKAGE_EXECUTABLE: undefined,
      })
    ).rejects.toThrow('Could not resolve this Vercel CLI installation');
    expect(mockExecFile).not.toHaveBeenCalled();
  });

  it('does not use an entrypoint introduced after startup', async () => {
    mockIsNative.mockReturnValue(true);
    const entrypoint = join(sep, 'global', 'vercel', 'dist', 'vc.js');
    vi.stubEnv('VERCEL_CLI_PACKAGE_ENTRYPOINT', entrypoint);
    vi.stubEnv('VERCEL_CLI_PACKAGE_EXECUTABLE', process.execPath);
    realpathMock.mockImplementation(async (path: any) => {
      if (String(path) === process.argv[1]) throw new Error('snapshot path');
      return String(path);
    });
    mockExecFile.mockResolvedValue({ stdout: join(sep, 'global'), stderr: '' });

    try {
      await expect(getUpdateCommandInfo()).rejects.toThrow(
        'Could not resolve this Vercel CLI installation'
      );
      expect(mockExecFile).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('does not upgrade the parent installation when a child Node CLI inherits native markers', async () => {
    mockIsNative.mockReturnValue(true);
    const parentEntrypoint = join(sep, 'global', 'vercel', 'dist', 'vc.js');
    const parentExecutable = join(
      sep,
      'global',
      '@vercel',
      'vc-native-darwin-arm64',
      'bin',
      'vercel'
    );
    mockExecFile.mockImplementation(async file => {
      if (file === 'npm') return { stdout: join(sep, 'global'), stderr: '' };
      throw new Error('not installed');
    });

    await expect(
      getUpdateCommandInfo({
        ...trustedUpgradeEnvironment,
        VERCEL_CLI_PACKAGE_ENTRYPOINT: parentEntrypoint,
        VERCEL_CLI_PACKAGE_EXECUTABLE: parentExecutable,
      })
    ).rejects.toThrow('Could not detect a supported global');
    expect(realpathMock).not.toHaveBeenCalledWith(parentEntrypoint);
    expect(realpathMock).toHaveBeenCalledWith(process.argv[1]);
  });

  it('ignores the native launcher environment when running in Node', async () => {
    const entrypoint = join(sep, 'global', 'vercel', 'dist', 'vc.js');
    mockExecFile.mockImplementation(async file => {
      if (file === 'npm') return { stdout: join(sep, 'global'), stderr: '' };
      throw new Error('not installed');
    });

    await expect(
      getUpdateCommandInfo({
        ...trustedUpgradeEnvironment,
        VERCEL_CLI_PACKAGE_ENTRYPOINT: entrypoint,
      })
    ).rejects.toThrow('Could not detect a supported global');
  });
});

describe('package-manager probes', () => {
  const originalArgv = process.argv;
  let directory: string;

  beforeEach(async () => {
    vi.resetAllMocks();
    directory = await mkdtemp(join(tmpdir(), 'vc-install-'));
    mockIsNative.mockReturnValue(false);
    mockExecFile.mockRejectedValue(new Error('not installed'));
    realpathMock.mockImplementation(async (path: any) => String(path));
    useDefaultProbeMocks();
  });

  afterEach(async () => {
    process.argv = originalArgv;
    await rm(directory, { recursive: true, force: true });
  });

  function probeOptions(file: string) {
    return mockExecFile.mock.calls.find(call => call[0] === file)?.[2];
  }

  it('starts each package manager by its resolved path in the private directory', async () => {
    process.argv = ['/usr/bin/node', '/install/vercel/dist/vc.js'];
    mockFindExecutable.mockImplementation(async (name: string) =>
      join(sep, 'usr', 'local', 'bin', name)
    );

    await expect(getUpdateCommandInfo()).rejects.toThrow(
      'Could not detect a supported global'
    );

    expect(mockExecFile.mock.calls.map(([file]) => file)).toEqual(
      ['npm', 'pnpm', 'yarn', 'bun'].map(name =>
        join(sep, 'usr', 'local', 'bin', name)
      )
    );
    for (const [, , options] of mockExecFile.mock.calls) {
      expect(options.cwd).toBe(TRUSTED_DIRECTORY);
      expect(options.env.COREPACK_ENABLE_PROJECT_SPEC).toBe('0');
    }
    // Each lookup reads the startup PATH, not the current one. The two hold
    // the same values here, so only identity tells them apart.
    expect(mockFindExecutable.mock.calls.map(([name]) => name)).toEqual([
      'npm',
      'pnpm',
      'yarn',
      'bun',
    ]);
    for (const [, env] of mockFindExecutable.mock.calls) {
      expect(env).toBe(trustedUpgradeEnvironment);
      expect(env).not.toBe(process.env);
    }
  });

  it('turns off the settings that let a project name the program to run', async () => {
    process.argv = ['/usr/bin/node', '/install/vercel/dist/vc.js'];

    await expect(getUpdateCommandInfo()).rejects.toThrow(
      'Could not detect a supported global'
    );

    expect(probeOptions('yarn').env).toMatchObject({
      YARN_IGNORE_PATH: '1',
      SKIP_YARN_COREPACK_CHECK: '1',
    });
    for (const name of ['npm', 'pnpm', 'yarn', 'bun']) {
      // Compiled code in the shared temporary directory is not loaded.
      expect(probeOptions(name).env).toMatchObject({
        COREPACK_ENABLE_PROJECT_SPEC: '0',
        NODE_DISABLE_COMPILE_CACHE: '1',
        DISABLE_V8_COMPILE_CACHE: '1',
      });
    }
    expect(probeOptions('pnpm').env).toMatchObject({
      npm_config_manage_package_manager_versions: 'false',
      pnpm_config_pm_on_fail: 'ignore',
    });
    // npm warns about a setting it does not know, so it gets only its own.
    expect(probeOptions('npm').env).not.toHaveProperty(
      'npm_config_manage_package_manager_versions'
    );
    expect(probeOptions('npm').env).not.toHaveProperty('YARN_IGNORE_PATH');
  });

  it('replaces a setting that the startup environment spells in another case', async () => {
    process.argv = ['/usr/bin/node', '/install/vercel/dist/vc.js'];

    await expect(
      getUpdateCommandInfo({
        ...trustedUpgradeEnvironment,
        yarn_ignore_path: '0',
        Corepack_Enable_Project_Spec: '1',
      })
    ).rejects.toThrow('Could not detect a supported global');

    const { env } = probeOptions('yarn');
    expect(env.YARN_IGNORE_PATH).toBe('1');
    expect(env.COREPACK_ENABLE_PROJECT_SPEC).toBe('0');
    expect(env).not.toHaveProperty('yarn_ignore_path');
    expect(env).not.toHaveProperty('Corepack_Enable_Project_Spec');
  });

  it('runs no package manager without a private directory', async () => {
    process.argv = ['/usr/bin/node', '/install/vercel/dist/vc.js'];
    mockDirectory.mockReturnValue(undefined);

    await expect(getUpdateCommandInfo()).rejects.toThrow(
      "Can't run a package manager to check or update Vercel CLI. Other users can write to the temporary directory and to your home directory."
    );
    await expect(isGlobal()).resolves.toBe(false);
    expect(mockExecFile).not.toHaveBeenCalled();
  });

  it('does not start a package manager that is not on the startup PATH', async () => {
    const root = join(sep, 'global', 'pnpm', 'vercel');
    process.argv = ['/usr/bin/node', join(root, 'dist', 'vc.js')];
    mockFindExecutable.mockImplementation(async (name: string) =>
      name === 'npm' ? null : name
    );
    mockExecFile.mockImplementation(async file => {
      if (file === 'pnpm') {
        return {
          stdout: JSON.stringify([
            { dependencies: { vercel: { path: root } } },
          ]),
          stderr: '',
        };
      }
      throw new Error('not installed');
    });

    await expect(getUpdateCommandInfo()).resolves.toMatchObject({
      packageManager: 'pnpm',
    });
    expect(mockExecFile).toHaveBeenCalledOnce();
    expect(mockExecFile.mock.calls[0][0]).toBe('pnpm');
  });

  it.each([
    { manager: 'pnpm', marker: join('node_modules', '.modules.yaml') },
    { manager: 'yarn', marker: join('node_modules', '.yarn-integrity') },
    { manager: 'bun', marker: 'bun.lock' },
    { manager: 'bun', marker: 'bun.lockb' },
  ] as const)('asks only $manager when the install holds $marker', async ({
    manager,
    marker,
  }) => {
    const packageDir = join(directory, 'node_modules', 'vercel');
    const entrypoint = join(packageDir, 'dist', 'vc.js');
    await mkdir(join(packageDir, 'dist'), { recursive: true });
    await writeFile(join(directory, marker), '');
    process.argv = ['/usr/bin/node', entrypoint];
    const output = {
      pnpm: JSON.stringify([
        { dependencies: { vercel: { path: packageDir } } },
      ]),
      yarn: directory,
      bun: join(directory, 'bin'),
    }[manager];
    mockExecFile.mockImplementation(async file => {
      if (file === manager) return { stdout: `${output}\n`, stderr: '' };
      throw new Error('not installed');
    });
    realpathMock.mockImplementation(async (path: any) =>
      String(path) === join(directory, 'bin', 'vercel')
        ? entrypoint
        : String(path)
    );

    await expect(getUpdateCommandInfo()).resolves.toMatchObject({
      packageManager: manager,
    });
    expect(mockExecFile.mock.calls.map(([file]) => file)).toEqual([manager]);
  });

  it('reads the files of the install through a symbolic link', async () => {
    // pnpm links the package into a store that has no file of its own.
    const linked = join(directory, 'node_modules', 'vercel', 'dist', 'vc.js');
    const stored = join(sep, 'store', 'vercel', 'dist', 'vc.js');
    await mkdir(join(directory, 'node_modules'), { recursive: true });
    await writeFile(join(directory, 'node_modules', '.modules.yaml'), '');

    await expect(findInstallMarkers([linked, stored])).resolves.toEqual([
      'pnpm',
    ]);
    await expect(findInstallMarkers([stored])).resolves.toEqual([]);
  });

  it.each([
    { manager: 'npm', marker: join('node_modules', '.package-lock.json') },
    { manager: 'pnpm', marker: join('node_modules', '.modules.yaml') },
    { manager: 'yarn', marker: join('node_modules', '.yarn-integrity') },
    { manager: 'bun', marker: 'bun.lock' },
  ] as const)('asks no other package manager when $manager wrote the install but does not own it globally', async ({
    manager,
    marker,
  }) => {
    // Such as an install inside a project, which `vercel upgrade` can't update.
    const packageDir = join(directory, 'node_modules', 'vercel');
    await mkdir(join(packageDir, 'dist'), { recursive: true });
    await writeFile(join(directory, marker), '');
    process.argv = ['/usr/bin/node', join(packageDir, 'dist', 'vc.js')];
    mockExecFile.mockResolvedValue({
      stdout: `${join(sep, 'another', 'global')}\n`,
      stderr: '',
    });

    await expect(getUpdateCommandInfo()).rejects.toThrow(
      'Could not detect a supported global'
    );
    expect(mockExecFile.mock.calls.map(([file]) => file)).toEqual([manager]);
  });

  it('asks each package manager that wrote a file into the install', async () => {
    const packageDir = join(directory, 'node_modules', 'vercel');
    await mkdir(join(packageDir, 'dist'), { recursive: true });
    await writeFile(join(directory, 'node_modules', '.yarn-integrity'), '');
    await writeFile(join(directory, 'node_modules', '.package-lock.json'), '');
    process.argv = ['/usr/bin/node', join(packageDir, 'dist', 'vc.js')];

    await expect(getUpdateCommandInfo()).rejects.toThrow(
      'Could not detect a supported global'
    );
    expect(mockExecFile.mock.calls.map(([file]) => file)).toEqual([
      'npm',
      'yarn',
    ]);
  });

  it('asks every package manager about an install without such a file', async () => {
    // A global npm install has none.
    const root = join(directory, 'lib', 'node_modules');
    await mkdir(join(root, 'vercel', 'dist'), { recursive: true });
    process.argv = ['/usr/bin/node', join(root, 'vercel', 'dist', 'vc.js')];
    mockExecFile.mockImplementation(async file => {
      if (file === 'bun') return { stdout: `${directory}\n`, stderr: '' };
      throw new Error('not installed');
    });

    await expect(getUpdateCommandInfo()).rejects.toThrow(
      'Could not detect a supported global'
    );
    expect(mockExecFile.mock.calls.map(([file]) => file)).toEqual([
      'npm',
      'pnpm',
      'yarn',
      'bun',
    ]);
  });
});

describe('Homebrew cask detection', () => {
  const originalExecPath = process.execPath;
  const caskBinary = join(
    sep,
    'opt',
    'homebrew',
    'Caskroom',
    'vercel',
    '64.0.2',
    'package',
    'bin',
    'vercel'
  );
  const brewLink = join(sep, 'opt', 'homebrew', 'bin', 'vc');

  beforeEach(() => {
    vi.resetAllMocks();
    mockIsNative.mockReturnValue(true);
    mockExecFile.mockRejectedValue(new Error('not installed'));
    realpathMock.mockImplementation(async (path: any) =>
      String(path) === brewLink ? caskBinary : String(path)
    );
  });

  afterEach(() => {
    Object.defineProperty(process, 'execPath', { value: originalExecPath });
  });

  it('detects the native binary through the Homebrew bin symlink', async () => {
    Object.defineProperty(process, 'execPath', { value: brewLink });

    await expect(isHomebrewInstall()).resolves.toBe(true);
    await expect(getUpdateCommand()).resolves.toBe('brew upgrade vercel');
    await expect(isGlobal()).resolves.toBe(true);
    await expect(getUpdateCommandInfo()).rejects.toThrow(HomebrewInstallError);
    await expect(getUpdateCommandInfo()).rejects.toThrow(
      'This Vercel CLI was installed with Homebrew. Update it with `brew upgrade vercel`.'
    );
    expect(mockExecFile).not.toHaveBeenCalled();
  });

  it('detects the cask path when realpath is unavailable', async () => {
    Object.defineProperty(process, 'execPath', { value: caskBinary });
    realpathMock.mockRejectedValue(new Error('snapshot path'));

    await expect(isHomebrewInstall()).resolves.toBe(true);
  });

  it('ignores Caskroom paths for the Node.js CLI', async () => {
    mockIsNative.mockReturnValue(false);
    Object.defineProperty(process, 'execPath', { value: caskBinary });

    await expect(isHomebrewInstall()).resolves.toBe(false);
  });

  it('ignores other casks and package-manager installs', async () => {
    for (const execPath of [
      join(sep, 'opt', 'homebrew', 'Caskroom', 'vercel-beta', 'bin', 'vercel'),
      join(sep, 'global', '@vercel', 'vc-native-darwin-arm64', 'bin', 'vercel'),
    ]) {
      Object.defineProperty(process, 'execPath', { value: execPath });
      await expect(isHomebrewInstall()).resolves.toBe(false);
    }
  });
});

describe('trusted upgrade environment', () => {
  it('keeps only absolute PATH entries outside node_modules', () => {
    const path = [
      join(sep, 'usr', 'local', 'bin'),
      join(sep, 'home', 'me', 'project', 'node_modules', '.bin'),
      '.',
      'relative/bin',
      '',
      join(sep, 'bin'),
    ].join(delimiter);

    expect(trustedUpgradePath(path)).toBe(
      [join(sep, 'usr', 'local', 'bin'), join(sep, 'bin')].join(delimiter)
    );
  });

  it('falls back to a system search path when every entry is filtered', () => {
    const fallback = ['/usr/local/bin', '/usr/bin', '/bin'].join(delimiter);

    expect(trustedUpgradePath(undefined)).toBe(fallback);
    expect(trustedUpgradePath('')).toBe(fallback);
    expect(trustedUpgradePath(join(sep, 'proj', 'node_modules', '.bin'))).toBe(
      fallback
    );
    expect(trustedUpgradePath(['.', 'bin'].join(delimiter))).toBe(fallback);
  });

  it('drops temporary bin folders such as the Yarn run folder', () => {
    const path = [
      join(sep, 'usr', 'local', 'bin'),
      join(tmpdir(), 'xfs-1234abcd'),
      join(sep, 'bin'),
    ].join(delimiter);

    expect(trustedUpgradePath(path)).toBe(
      [join(sep, 'usr', 'local', 'bin'), join(sep, 'bin')].join(delimiter)
    );
  });

  it('freezes a PATH without project bin directories', async () => {
    const originalPath = process.env.PATH;
    process.env.PATH = [
      join(sep, 'usr', 'bin'),
      join(sep, 'proj', 'node_modules', '.bin'),
    ].join(delimiter);
    vi.resetModules();
    try {
      // This file mocks the module, and the mock keeps the first load.
      const fresh = await vi.importActual<
        typeof import('../../../src/util/upgrade-environment')
      >('../../../src/util/upgrade-environment');
      const path = Object.entries(fresh.trustedUpgradeEnvironment).find(
        ([key]) => key.toLowerCase() === 'path'
      )?.[1];
      expect(path).toBe(join(sep, 'usr', 'bin'));
    } finally {
      process.env.PATH = originalPath;
      vi.resetModules();
    }
  });
});
