import {
  describe,
  test,
  expect,
  beforeEach,
  afterEach,
  vi,
  MockInstance,
} from 'vitest';
import { delimiter } from 'path';
import fs from 'fs-extra';
import { getEnvForPackageManager } from '../src';
import { PNPM_10_PREFERRED_AT } from '../src/fs/run-user-scripts';
import {
  getNodeVersionByMajor,
  getSupportedBunVersion,
} from '../src/fs/node-version';
import { mockPnpmMajorAvailable } from './mock-pnpm-major-available';

describe('Test `getEnvForPackageManager()`', () => {
  let consoleLogSpy: MockInstance<typeof console.log>;
  let consoleWarnSpy: MockInstance<typeof console.warn>;

  // `mockPnpmMajorAvailable` also makes the hardcoded toolchain directories
  // (e.g. /pnpm9/node_modules/.bin) look present, so tests that expect them to
  // be prepended to PATH still pass when they don't exist on the test machine.
  let existsSyncSpy: MockInstance<typeof fs.existsSync>;

  beforeEach(() => {
    consoleLogSpy = vi.spyOn(console, 'log');
    consoleWarnSpy = vi.spyOn(console, 'warn');
    existsSyncSpy = mockPnpmMajorAvailable(11, true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('with "npm"', () => {
    test.each<{
      name: string;
      args: Parameters<typeof getEnvForPackageManager>[0];
      want: unknown;
      /**
       * Expected output on `console.log`. Set to `null` when no output is
       * expected.
       */
      consoleLogOutput?: string | null;
      /**
       * Expected output on `console.warn`. Set to `null` when no output is
       * expected.
       */
      consoleWarnOutput?: string | null;
    }>([
      {
        name: 'should do nothing to env for npm < 6 and node < 16',
        args: {
          cliType: 'npm',
          nodeVersion: getNodeVersionByMajor(14),
          packageJsonPackageManager: undefined,
          lockfileVersion: 1,
          env: {
            FOO: 'bar',
          },
        },
        want: {
          FOO: 'bar',
        },
        consoleLogOutput: null,
        consoleWarnOutput: null,
      },
      {
        name: 'should not set npm path if corepack enabled',
        args: {
          cliType: 'npm',
          nodeVersion: getNodeVersionByMajor(14),
          packageJsonPackageManager: 'npm@10.5.0',
          lockfileVersion: 2,
          env: {
            FOO: 'bar',
            ENABLE_EXPERIMENTAL_COREPACK: '1',
          },
        },
        want: {
          FOO: 'bar',
          ENABLE_EXPERIMENTAL_COREPACK: '1',
        },
        consoleLogOutput: null,
        consoleWarnOutput: null,
      },
      {
        name: 'should not prepend npm path again if already detected',
        args: {
          cliType: 'npm',
          nodeVersion: getNodeVersionByMajor(14),
          packageJsonPackageManager: undefined,
          lockfileVersion: 2,
          env: {
            FOO: 'bar',
            PATH: `/node16/bin-npm7${delimiter}foo`,
          },
        },
        want: {
          FOO: 'bar',
          PATH: `/node16/bin-npm7${delimiter}foo`,
        },
        consoleLogOutput: null,
        consoleWarnOutput: null,
      },
      {
        name: 'should not set path if node is 16 and npm 7+ is detected',
        args: {
          cliType: 'npm',
          nodeVersion: getNodeVersionByMajor(16),
          packageJsonPackageManager: undefined,
          lockfileVersion: 2,
          env: {
            FOO: 'bar',
            PATH: 'foo',
          },
        },
        want: {
          FOO: 'bar',
          PATH: 'foo',
        },
        consoleLogOutput: null,
        consoleWarnOutput: null,
      },
    ])('$name', ({ args, want, consoleLogOutput, consoleWarnOutput }) => {
      expect(
        getEnvForPackageManager({
          cliType: args.cliType,
          lockfileVersion: args.lockfileVersion,
          packageJsonPackageManager: args.packageJsonPackageManager,
          nodeVersion: args.nodeVersion,
          env: args.env,
        })
      ).toStrictEqual(want);

      // Check console.log output
      if (typeof consoleLogOutput === 'string') {
        expect(consoleLogSpy).toHaveBeenCalledWith(consoleLogOutput);
      } else if (consoleLogOutput === null) {
        expect(consoleLogSpy).not.toHaveBeenCalled();
      }

      // Check console.warn output
      if (typeof consoleWarnOutput === 'string') {
        expect(consoleWarnSpy).toHaveBeenCalledWith(consoleWarnOutput);
      } else if (consoleLogOutput === null) {
        expect(consoleWarnSpy).not.toHaveBeenCalled();
      }
    });
  });

  describe('with "pnpm"', () => {
    test.each<{
      name: string;
      args: Parameters<typeof getEnvForPackageManager>[0];
      want: unknown;
      /**
       * Expected output on `console.log`. Set to `null` when no output is
       * expected.
       */
      consoleLogOutput?: string | null;
      /**
       * Expected output on `console.warn`. Set to `null` when no output is
       * expected.
       */
      consoleWarnOutput?: string | null;
    }>([
      {
        name: 'should set path if pnpm 7+ is detected',
        args: {
          cliType: 'pnpm',
          nodeVersion: getNodeVersionByMajor(16),
          packageJsonPackageManager: undefined,
          lockfileVersion: 5.4,
          env: {
            FOO: 'bar',
            PATH: 'foo',
          },
        },
        want: {
          FOO: 'bar',
          PATH: `/pnpm7/node_modules/.bin${delimiter}foo`,
        },
        consoleLogOutput:
          'Detected `pnpm-lock.yaml` version 5.4 generated by pnpm@7.x',
        consoleWarnOutput: null,
      },
      {
        name: 'should set path if pnpm 8 is detected',
        args: {
          cliType: 'pnpm',
          nodeVersion: getNodeVersionByMajor(18),
          packageJsonPackageManager: undefined,
          lockfileVersion: 6.0,
          env: {
            FOO: 'bar',
            PATH: 'foo',
          },
        },
        want: {
          FOO: 'bar',
          PATH: `/pnpm8/node_modules/.bin${delimiter}foo`,
        },
        consoleLogOutput:
          'Detected `pnpm-lock.yaml` version 6 generated by pnpm@8.x',
        consoleWarnOutput: null,
      },
      {
        name: 'should set path if pnpm 9 is detected',
        args: {
          cliType: 'pnpm',
          nodeVersion: getNodeVersionByMajor(18),
          packageJsonPackageManager: undefined,
          lockfileVersion: 7.0,
          env: {
            FOO: 'bar',
            PATH: 'foo',
          },
        },
        want: {
          FOO: 'bar',
          PATH: `/pnpm9/node_modules/.bin${delimiter}foo`,
        },
        consoleLogOutput:
          'Detected `pnpm-lock.yaml` version 7 generated by pnpm@9.x',
        consoleWarnOutput: null,
      },
      {
        name: 'should set path if pnpm 10 is detected',
        args: {
          cliType: 'pnpm',
          nodeVersion: getNodeVersionByMajor(18),
          packageJsonPackageManager: undefined,
          lockfileVersion: 9.0,
          env: {
            FOO: 'bar',
            PATH: 'foo',
          },
          projectCreatedAt: PNPM_10_PREFERRED_AT.getTime() + 1000,
        },
        want: {
          FOO: 'bar',
          PATH: `/pnpm10/node_modules/.bin${delimiter}foo`,
        },
        consoleLogOutput:
          'Detected `pnpm-lock.yaml` 9 which may be generated by pnpm@9.x, pnpm@10.x, pnpm@11.x, or pnpm@12.x\nUsing pnpm@10.x based on project creation date\nTo use a different version, set package.json#packageManager or package.json#devEngines.packageManager',
        consoleWarnOutput: null,
      },
      {
        name: 'should detect pnpm 9 from packageManager field even when created-at prefers 10',
        args: {
          cliType: 'pnpm',
          nodeVersion: getNodeVersionByMajor(18),
          packageJsonPackageManager: 'pnpm@9.5.0',
          lockfileVersion: 9.0,
          env: {
            FOO: 'bar',
            PATH: 'foo',
          },
          projectCreatedAt: PNPM_10_PREFERRED_AT.getTime() + 1000,
        },
        want: {
          FOO: 'bar',
          PATH: `/pnpm9/node_modules/.bin${delimiter}foo`,
        },
        consoleLogOutput:
          'Detected `pnpm-lock.yaml` version 9 generated by pnpm@9.x from package.json#packageManager pnpm@9.5.0',
        consoleWarnOutput: null,
      },
      {
        name: 'should detect pnpm 11 from devEngines.packageManager',
        args: {
          cliType: 'pnpm',
          nodeVersion: getNodeVersionByMajor(20),
          packageJsonPackageManager: undefined,
          packageJsonDevEngines: {
            packageManager: { name: 'pnpm', version: '11.5.1' },
          },
          lockfileVersion: 9.0,
          env: {
            FOO: 'bar',
            PATH: 'foo',
          },
          projectCreatedAt: PNPM_10_PREFERRED_AT.getTime() - 1000,
        },
        want: {
          FOO: 'bar',
          PATH: `/pnpm11/node_modules/.bin${delimiter}foo`,
        },
        consoleLogOutput:
          'Detected `pnpm-lock.yaml` version 9 generated by pnpm@11.x from package.json#devEngines.packageManager',
        consoleWarnOutput: null,
      },
      {
        name: 'should not set pnpm path if corepack is enabled',
        args: {
          cliType: 'pnpm',
          nodeVersion: getNodeVersionByMajor(16),
          packageJsonPackageManager: 'pnpm@6.35.1',
          lockfileVersion: 5.4,
          env: {
            FOO: 'bar',
            ENABLE_EXPERIMENTAL_COREPACK: '1',
          },
        },
        want: {
          FOO: 'bar',
          ENABLE_EXPERIMENTAL_COREPACK: '1',
        },
        consoleLogOutput: null,
        consoleWarnOutput: null,
      },
      {
        name: 'should not prepend pnpm path again if already detected',
        args: {
          cliType: 'pnpm',
          nodeVersion: getNodeVersionByMajor(16),
          packageJsonPackageManager: undefined,
          lockfileVersion: 5.4,
          env: {
            FOO: 'bar',
            PATH: `/pnpm7/node_modules/.bin${delimiter}foo`,
          },
        },
        want: {
          FOO: 'bar',
          PATH: `/pnpm7/node_modules/.bin${delimiter}foo`,
        },
        consoleLogOutput: null,
        consoleWarnOutput: null,
      },
    ])('$name', ({ args, want, consoleLogOutput, consoleWarnOutput }) => {
      expect(getEnvForPackageManager({ ...args })).toStrictEqual(want);

      // Check console.log output
      if (typeof consoleLogOutput === 'string') {
        expect(consoleLogSpy).toHaveBeenCalledWith(consoleLogOutput);
      } else if (consoleLogOutput === null) {
        expect(consoleLogSpy).not.toHaveBeenCalled();
      }

      // Check console.warn output
      if (typeof consoleWarnOutput === 'string') {
        expect(consoleWarnSpy).toHaveBeenCalledWith(consoleWarnOutput);
      } else if (consoleLogOutput === null) {
        expect(consoleWarnSpy).not.toHaveBeenCalled();
      }
    });

    test('should detect pnpm 12 from packageManager when /pnpm12 exists', () => {
      mockPnpmMajorAvailable({ 11: true, 12: true });
      expect(
        getEnvForPackageManager({
          cliType: 'pnpm',
          nodeVersion: getNodeVersionByMajor(22),
          packageJsonPackageManager: 'pnpm@12.0.0',
          lockfileVersion: 9.0,
          env: {
            FOO: 'bar',
            PATH: 'foo',
          },
          projectCreatedAt: PNPM_10_PREFERRED_AT.getTime() - 1000,
        })
      ).toStrictEqual({
        FOO: 'bar',
        PATH: `/pnpm12/node_modules/.bin${delimiter}foo`,
      });
      expect(consoleLogSpy).toHaveBeenCalledWith(
        'Detected `pnpm-lock.yaml` version 9 generated by pnpm@12.x from package.json#packageManager pnpm@12.0.0'
      );
    });

    test('should not prepend pnpm path when it does not exist on disk', () => {
      // Simulate running outside Vercel infrastructure where hardcoded paths
      // like /pnpm9/node_modules/.bin do not exist.
      existsSyncSpy.mockReturnValue(false);
      const result = getEnvForPackageManager({
        cliType: 'pnpm',
        nodeVersion: getNodeVersionByMajor(18),
        packageJsonPackageManager: undefined,
        lockfileVersion: 7.0,
        env: {
          FOO: 'bar',
          PATH: 'foo',
        },
      });
      expect(result).toStrictEqual({
        FOO: 'bar',
        PATH: 'foo',
      });
      expect(consoleLogSpy).not.toHaveBeenCalled();
    });
  });

  describe('with "yarn"', () => {
    test.each<{
      name: string;
      args: Parameters<typeof getEnvForPackageManager>[0];
      want: unknown;
      /**
       * Expected output on `console.log`. Set to `null` when no output is
       * expected.
       */
      consoleLogOutput?: string | null;
      /**
       * Expected output on `console.warn`. Set to `null` when no output is
       * expected.
       */
      consoleWarnOutput?: string | null;
    }>([
      {
        name: 'should set YARN_NODE_LINKER w/yarn if it is not already defined',
        args: {
          cliType: 'yarn',
          nodeVersion: getNodeVersionByMajor(16),
          packageJsonPackageManager: undefined,
          lockfileVersion: 2,
          env: {
            FOO: 'bar',
          },
        },
        want: {
          FOO: 'bar',
          YARN_NODE_LINKER: 'node-modules',
        },
        consoleLogOutput: null,
        consoleWarnOutput: null,
      },
      {
        name: 'should not set YARN_NODE_LINKER if it already exists',
        args: {
          cliType: 'yarn',
          nodeVersion: getNodeVersionByMajor(16),
          packageJsonPackageManager: undefined,
          lockfileVersion: 2,
          env: {
            FOO: 'bar',
            YARN_NODE_LINKER: 'exists',
          },
        },
        want: {
          FOO: 'bar',
          YARN_NODE_LINKER: 'exists',
        },
        consoleLogOutput: null,
        consoleWarnOutput: null,
      },
    ])('$name', ({ args, want, consoleLogOutput, consoleWarnOutput }) => {
      expect(getEnvForPackageManager({ ...args })).toStrictEqual(want);

      // Check console.log output
      if (typeof consoleLogOutput === 'string') {
        expect(consoleLogSpy).toHaveBeenCalledWith(consoleLogOutput);
      } else if (consoleLogOutput === null) {
        expect(consoleLogSpy).not.toHaveBeenCalled();
      }

      // Check console.warn output
      if (typeof consoleWarnOutput === 'string') {
        expect(consoleWarnSpy).toHaveBeenCalledWith(consoleWarnOutput);
      } else if (consoleLogOutput === null) {
        expect(consoleWarnSpy).not.toHaveBeenCalled();
      }
    });
  });

  describe('with "bun"', () => {
    test.each<{
      name: string;
      args: Parameters<typeof getEnvForPackageManager>[0];
      want: unknown;
      /**
       * Expected output on `console.log`. Set to `null` when no output is
       * expected.
       */
      consoleLogOutput?: string | null;
      /**
       * Expected output on `console.warn`. Set to `null` when no output is
       * expected.
       */
      consoleWarnOutput?: string | null;
    }>([
      {
        name: 'should set path if bun v1 is detected',
        args: {
          cliType: 'bun',
          nodeVersion: getNodeVersionByMajor(18),
          packageJsonPackageManager: undefined,
          lockfileVersion: 0,
          env: {
            FOO: 'bar',
            PATH: '/usr/local/bin',
          },
        },
        want: {
          FOO: 'bar',
          PATH: `/bun1${delimiter}/usr/local/bin`,
        },
        consoleLogOutput: 'Detected `bun.lockb` generated by bun@1.x',
      },
      {
        name: 'should set path for an explicit Bun 1.4 runtime',
        args: {
          cliType: 'bun',
          nodeVersion: getSupportedBunVersion('1.4.x'),
          packageJsonPackageManager: undefined,
          lockfileVersion: 1,
          env: {
            FOO: 'bar',
            PATH: `/bun1${delimiter}/usr/local/bin`,
          },
        },
        want: {
          FOO: 'bar',
          PATH: `/bun1.4${delimiter}/bun1${delimiter}/usr/local/bin`,
        },
        consoleLogOutput: 'Detected `bun.lock` generated by bun@1.4.x',
      },
      {
        name: 'should set the Bun runtime path when using another package manager',
        args: {
          cliType: 'npm',
          nodeVersion: getSupportedBunVersion('1.4.x'),
          packageJsonPackageManager: undefined,
          lockfileVersion: 3,
          env: {
            FOO: 'bar',
            PATH: `/bun1${delimiter}/usr/local/bin`,
          },
        },
        want: {
          FOO: 'bar',
          PATH: `/bun1.4${delimiter}/bun1${delimiter}/usr/local/bin`,
        },
        consoleLogOutput: null,
      },
      {
        name: 'should preserve a previously selected Bun runtime path',
        args: {
          cliType: 'bun',
          nodeVersion: undefined,
          packageJsonPackageManager: undefined,
          lockfileVersion: 1,
          env: {
            FOO: 'bar',
            PATH: `/bun1.4${delimiter}/usr/local/bin`,
          },
        },
        want: {
          FOO: 'bar',
          PATH: `/bun1.4${delimiter}/usr/local/bin`,
        },
        consoleLogOutput: null,
      },
      {
        name: 'should upgrade to Bun 1.4 for a `bun.lock` lockfileVersion 2, even with the default (unversioned) Bun runtime',
        args: {
          cliType: 'bun',
          nodeVersion: getSupportedBunVersion('1.x'),
          packageJsonPackageManager: undefined,
          lockfileVersion: 2,
          env: {
            FOO: 'bar',
            PATH: '/usr/local/bin',
          },
        },
        want: {
          FOO: 'bar',
          PATH: `/bun1.4${delimiter}/usr/local/bin`,
        },
        consoleLogOutput: 'Detected `bun.lock` generated by bun@1.4.x',
      },
      {
        name: 'should upgrade to Bun 1.4 for a `bun.lock` lockfileVersion 2 when no nodeVersion was resolved',
        args: {
          cliType: 'bun',
          nodeVersion: undefined,
          packageJsonPackageManager: undefined,
          lockfileVersion: 2,
          env: {
            FOO: 'bar',
            PATH: '/usr/local/bin',
          },
        },
        want: {
          FOO: 'bar',
          PATH: `/bun1.4${delimiter}/usr/local/bin`,
        },
        consoleLogOutput: 'Detected `bun.lock` generated by bun@1.4.x',
      },
      {
        name: 'should upgrade to Bun 1.4 for a future bun.lock lockfileVersion',
        args: {
          cliType: 'bun',
          nodeVersion: undefined,
          packageJsonPackageManager: undefined,
          lockfileVersion: 3,
          env: {
            FOO: 'bar',
            PATH: '/usr/local/bin',
          },
        },
        want: {
          FOO: 'bar',
          PATH: `/bun1.4${delimiter}/usr/local/bin`,
        },
        consoleLogOutput: 'Detected `bun.lock` generated by bun@1.4.x',
      },
    ])('$name', ({ args, want, consoleLogOutput, consoleWarnOutput }) => {
      expect(
        getEnvForPackageManager({
          cliType: args.cliType,
          lockfileVersion: args.lockfileVersion,
          packageJsonPackageManager: args.packageJsonPackageManager,
          nodeVersion: args.nodeVersion,
          env: args.env,
        })
      ).toStrictEqual(want);

      // Check console.log output
      if (typeof consoleLogOutput === 'string') {
        expect(consoleLogSpy).toHaveBeenCalledWith(consoleLogOutput);
      } else if (consoleLogOutput === null) {
        expect(consoleLogSpy).not.toHaveBeenCalled();
      }

      // Check console.warn output
      if (typeof consoleWarnOutput === 'string') {
        expect(consoleWarnSpy).toHaveBeenCalledWith(consoleWarnOutput);
      } else if (consoleLogOutput === null) {
        expect(consoleWarnSpy).not.toHaveBeenCalled();
      }
    });
  });
});
