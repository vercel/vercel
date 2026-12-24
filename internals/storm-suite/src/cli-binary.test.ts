import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { type ResolveCliDeps, resolveCliCommand } from './cli-binary.ts';

const PACKAGE_JSON = '/repo/packages/cli/package.json';
// resolveCliCommand resolves the entry with node:path, so on Windows it gains
// a drive letter and backslashes.
const ENTRY = resolve('/repo/packages/cli/dist/vc.js');

function deps(overrides: Partial<ResolveCliDeps> = {}): ResolveCliDeps {
  return {
    env: {},
    resolvePackageJson: () => PACKAGE_JSON,
    readFile: () =>
      JSON.stringify({
        name: 'vercel',
        bin: { vc: './dist/vc.js', vercel: './dist/vc.js' },
      }),
    exists: () => true,
    execPath: '/usr/bin/node',
    ...overrides,
  };
}

describe('resolveCliCommand', () => {
  test('runs the workspace package bin.vercel with this Node', () => {
    expect(resolveCliCommand(deps())).toEqual({
      file: '/usr/bin/node',
      args: [ENTRY],
    });
  });

  test('spawns VERCEL_CLI_TEST_BINARY directly, without reading the package', () => {
    const command = resolveCliCommand(
      deps({
        env: { VERCEL_CLI_TEST_BINARY: 'bin/vercel' },
        resolvePackageJson: () => {
          throw new Error('not read');
        },
      })
    );
    expect(command).toEqual({ file: resolve('bin/vercel'), args: [] });
  });

  test('ignores an empty VERCEL_CLI_TEST_BINARY', () => {
    expect(
      resolveCliCommand(deps({ env: { VERCEL_CLI_TEST_BINARY: '' } })).file
    ).toBe('/usr/bin/node');
  });

  test('fails clearly when dist/vc.js is missing', () => {
    expect(() => resolveCliCommand(deps({ exists: () => false }))).toThrow(
      `The vercel CLI isn't built: ${ENTRY} is missing. Build it with \`pnpm turbo run build:package --filter=vercel\``
    );
  });

  test('fails on a package.json without bin.vercel', () => {
    expect(() =>
      resolveCliCommand(deps({ readFile: () => '{"bin":"./x.js"}' }))
    ).toThrow(`${PACKAGE_JSON} has no bin.vercel`);
  });
});
