import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { getEnvForPackageManager } from '../src';
import { getNodeVersionByMajor } from '../src/fs/node-version';
import { mockPnpmMajorAvailable } from './mock-pnpm-major-available';

describe("Yarn 2+ (berry) Plug'n'Play", () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockPnpmMajorAvailable(11, true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // https://github.com/vercel/vercel/issues/5280
  test.each([
    { packageJsonPackageManager: 'yarn@2.4.3', corepack: false },
    { packageJsonPackageManager: 'yarn@3.6.4', corepack: false },
    { packageJsonPackageManager: 'yarn@4.5.0', corepack: true },
  ])('forces YARN_NODE_LINKER=node-modules for $packageJsonPackageManager (corepack: $corepack) so `node_modules/next` exists', ({
    packageJsonPackageManager,
    corepack,
  }) => {
    const env: Record<string, string> = { FOO: 'bar' };
    if (corepack) env.ENABLE_EXPERIMENTAL_COREPACK = '1';

    const result = getEnvForPackageManager({
      cliType: 'yarn',
      nodeVersion: getNodeVersionByMajor(20),
      packageJsonPackageManager,
      lockfileVersion: undefined,
      env,
    });

    expect(result.YARN_NODE_LINKER).toBe('node-modules');
    expect(result.FOO).toBe('bar');
    // The input env is not mutated.
    expect(env.YARN_NODE_LINKER).toBeUndefined();
  });

  // https://github.com/vercel/vercel/issues/5280
  test('respects a user-provided YARN_NODE_LINKER', () => {
    const result = getEnvForPackageManager({
      cliType: 'yarn',
      nodeVersion: getNodeVersionByMajor(20),
      packageJsonPackageManager: 'yarn@3.6.4',
      lockfileVersion: undefined,
      env: { YARN_NODE_LINKER: 'pnp' },
    });

    expect(result.YARN_NODE_LINKER).toBe('pnp');
  });
});
