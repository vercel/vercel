import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'fs/promises';
import { tmpdir } from 'os';
import { delimiter, dirname, join } from 'path';
import { afterEach, describe, expect, test } from 'vitest';
import type { Meta, WorkspaceInstallTarget } from '@vercel/build-utils';
import {
  planSharedWorkspaceInstalls,
  runSharedWorkspaceInstall,
  type SharedInstallCandidate,
} from '../../src/shared-workspace-install';

const roots: string[] = [];
const originalEnv = {
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  YARN_CONFIG: process.env.YARN_CONFIG,
  PATH: process.env.PATH,
  npm_config_recursive_install: process.env.npm_config_recursive_install,
  npm_config_workspace: process.env.npm_config_workspace,
};

afterEach(async () => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function writeFiles(
  root: string,
  files: Record<string, string | object>
): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(
      join(root, path),
      typeof content === 'string' ? content : JSON.stringify(content)
    );
  }
}

/**
 * Fake `pnpm` and `npm` commands that record their calls.
 * - `pnpm config get recursive-install` prints `npm_config_recursive_install`
 *   when set, like pnpm, and otherwise the contents of
 *   `.fake-recursive-install` (default `undefined`, i.e. unset).
 * - `npm config list --json` fails while a `workspace` filter is set (through
 *   `npm_config_workspace`), like npm, and otherwise lists no filter.
 * - `install` creates `node_modules` and exits with `.fake-install-exit`.
 * `.fake-config-exit` makes every config query fail.
 */
async function installFakePackageManagers(root: string): Promise<void> {
  const bin = join(root, '.bin');
  await mkdir(bin, { recursive: true });
  for (const name of ['pnpm', 'npm']) {
    const script = join(bin, name);
    await writeFile(
      script,
      `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const root = ${JSON.stringify(root)};
const name = ${JSON.stringify(name)};
const read = (file, fallback) => {
  try {
    return fs.readFileSync(path.join(root, file), 'utf8').trim();
  } catch {
    return fallback;
  }
};
const args = process.argv.slice(2);
fs.appendFileSync(
  path.join(root, name + '-calls.jsonl'),
  JSON.stringify({ args, cwd: process.cwd() }) + '\\n'
);
if (args[0] === 'config') {
  if (read('.fake-config-exit', '0') !== '0') process.exit(1);
  if (name === 'pnpm') {
    console.log(
      process.env.npm_config_recursive_install ??
        read('.fake-recursive-install', 'undefined')
    );
  } else if (process.env.npm_config_workspace) {
    console.error('npm error code ENOWORKSPACES');
    process.exit(1);
  } else {
    console.log(JSON.stringify({ workspace: [], workspaces: null }));
  }
} else if (args[0] === 'install') {
  const exitCode = Number(read('.fake-install-exit', '0'));
  if (exitCode === 0) {
    fs.mkdirSync(path.join(process.cwd(), 'node_modules'), { recursive: true });
  }
  process.exit(exitCode);
}
`
    );
    await chmod(script, 0o755);
    // Windows can't run the script directly; a `.cmd` shim next to it is
    // what `PATHEXT` lookups find.
    await writeFile(`${script}.cmd`, `@node "%~dp0\\${name}" %*\r\n`);
  }
  process.env.PATH = `${bin}${delimiter}${originalEnv.PATH ?? ''}`;
}

type PackageManager = 'pnpm' | 'npm' | 'yarn1' | 'yarn4' | 'bun';

/** How each package manager declares the workspace and locks it. */
const WORKSPACE_FILES: Record<
  PackageManager,
  Record<string, string | object>
> = {
  pnpm: {
    'package.json': { name: 'root', private: true },
    'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n",
    'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
  },
  npm: {
    'package.json': { name: 'root', private: true, workspaces: ['apps/*'] },
    'package-lock.json': { lockfileVersion: 3 },
  },
  yarn1: {
    'package.json': { name: 'root', private: true, workspaces: ['apps/*'] },
    'yarn.lock': '# yarn lockfile v1\n',
  },
  yarn4: {
    'package.json': {
      name: 'root',
      private: true,
      workspaces: { packages: ['apps/*'] },
    },
    'yarn.lock': '__metadata:\n  version: 8\n',
  },
  bun: {
    'package.json': { name: 'root', private: true, workspaces: ['apps/*'] },
    'bun.lock': '{ "lockfileVersion": 1 }\n',
  },
};

/**
 * A workspace with a Next.js app in `apps/web` and an Express API in
 * `apps/api`, pnpm unless another package manager is given.
 */
async function createWorkspace(
  extraFiles: Record<string, string | object> = {},
  packageManager: PackageManager = 'pnpm',
  parentDir: string = tmpdir()
): Promise<string> {
  const root = await realpath(
    await mkdtemp(join(parentDir, 'shared-workspace-install-'))
  );
  roots.push(root);
  await writeFiles(root, {
    ...WORKSPACE_FILES[packageManager],
    'apps/web/package.json': {
      name: 'web',
      dependencies: { next: '15.0.0' },
    },
    'apps/api/package.json': {
      name: 'api',
      dependencies: { express: '5.0.0' },
    },
    'apps/api/src/index.ts': 'export default {};',
    ...extraFiles,
  });
  await installFakePackageManagers(root);
  // Keep the user's own package-manager config out of the tests.
  process.env.HOME = join(root, '.home');
  process.env.USERPROFILE = join(root, '.home');
  delete process.env.YARN_CONFIG;
  return root;
}

async function readCalls(
  root: string,
  packageManager: 'pnpm' | 'npm'
): Promise<{ args: string[]; cwd: string }[]> {
  const log = await readFile(
    join(root, `${packageManager}-calls.jsonl`),
    'utf8'
  );
  return log
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));
}

function nextApp(
  root: string,
  overrides: Partial<SharedInstallCandidate<string>> = {}
): SharedInstallCandidate<string> {
  return {
    build: 'web',
    builderUse: '@vercel/next',
    framework: 'nextjs',
    serviceDir: join(root, 'apps/web'),
    installDir: join(root, 'apps/web'),
    defaultInstall: true,
    ...overrides,
  };
}

function expressApi(
  root: string,
  overrides: Partial<SharedInstallCandidate<string>> = {}
): SharedInstallCandidate<string> {
  return {
    build: 'api',
    builderUse: '@vercel/backends',
    framework: 'express',
    serviceDir: join(root, 'apps/api'),
    installDir: join(root, 'apps/api/src'),
    defaultInstall: true,
    ...overrides,
  };
}

function plan(
  root: string,
  candidates: SharedInstallCandidate<string>[],
  workspaceInstallTargets?: WorkspaceInstallTarget[]
) {
  return planSharedWorkspaceInstalls({
    candidates,
    repoRootPath: root,
    config: {},
    meta: {},
    workspaceInstallTargets,
  });
}

describe('planSharedWorkspaceInstalls()', () => {
  test('shares one install between a Next.js app and an Express API in one pnpm workspace', async () => {
    const root = await createWorkspace();

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toHaveLength(1);
    expect(installs[0]!.installRoot).toBe(root);
    expect(installs[0]!.builds).toEqual(['web', 'api']);
    expect([...installs[0]!.packageJsonPaths].sort()).toEqual(
      [
        join(root, 'package.json'),
        join(root, 'apps/api/package.json'),
        join(root, 'apps/web/package.json'),
      ].sort()
    );
  });

  test('covers a root app together with a service nested in the workspace', async () => {
    const root = await createWorkspace({
      'package.json': {
        name: 'root',
        private: true,
        dependencies: { next: '15.0.0' },
      },
    });

    const installs = await plan(root, [
      nextApp(root, { serviceDir: root, installDir: root }),
      expressApi(root),
    ]);

    expect(installs).toHaveLength(1);
    expect([...installs[0]!.packageJsonPaths].sort()).toEqual(
      [join(root, 'package.json'), join(root, 'apps/api/package.json')].sort()
    );
  });

  test('keeps per-service installs when a service runs its own install command', async () => {
    const root = await createWorkspace();

    const installs = await plan(root, [
      nextApp(root),
      expressApi(root, { defaultInstall: false }),
    ]);

    expect(installs).toEqual([]);
  });

  test.each([
    ['unset', 'undefined', 1],
    ['on', 'true', 1],
    ['off', 'false', 0],
  ])('with recursive installs %s (pnpm reports %s), plans %i shared installs', async (_label, reported, expectedInstalls) => {
    const root = await createWorkspace({
      '.fake-recursive-install': reported,
    });

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toHaveLength(expectedInstalls);
  });

  test('asks pnpm about recursive installs from the workspace root with the build environment', async () => {
    const root = await createWorkspace();
    process.env.npm_config_recursive_install = 'false';

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toEqual([]);
    expect(await readCalls(root, 'pnpm')).toEqual([
      { args: ['config', 'get', 'recursive-install'], cwd: root },
    ]);
  });

  test('keeps per-service installs when pnpm cannot report its config', async () => {
    const root = await createWorkspace({ '.fake-config-exit': '1' });

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toEqual([]);
  });

  test('keeps per-service installs when a service is not a workspace member', async () => {
    const root = await createWorkspace({
      'pnpm-workspace.yaml': "packages:\n  - 'apps/web'\n",
    });

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toEqual([]);
  });

  test('keeps the install of a lone service in its workspace', async () => {
    const root = await createWorkspace();

    const installs = await plan(root, [nextApp(root)]);

    expect(installs).toEqual([]);
  });

  test('keeps per-service installs for a legacy Next.js app', async () => {
    const root = await createWorkspace({
      'apps/web/package.json': {
        name: 'web',
        dependencies: { next: '^6.0.0' },
      },
    });

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toEqual([]);
  });

  test('keeps per-service installs for a builder whose install it cannot skip', async () => {
    const root = await createWorkspace();

    const installs = await plan(root, [
      nextApp(root, { builderUse: '@vercel/remix-builder' }),
      expressApi(root),
    ]);

    expect(installs).toEqual([]);
  });

  test.each([
    ['vite', 1],
    ['nuxtjs', 0],
    ['gatsby', 0],
    [null, 0],
  ])('with a static-build frontend using framework %s, plans %i shared installs', async (framework, expectedInstalls) => {
    const root = await createWorkspace();

    const installs = await plan(root, [
      nextApp(root, { builderUse: '@vercel/static-build', framework }),
      expressApi(root),
    ]);

    expect(installs).toHaveLength(expectedInstalls);
  });

  test.each([
    'npm',
    'yarn1',
    'yarn4',
    'bun',
  ] as const)('shares one install between the services of a %s workspace', async packageManager => {
    const root = await createWorkspace({}, packageManager);

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toHaveLength(1);
    expect(installs[0]!.installRoot).toBe(root);
    expect(installs[0]!.builds).toEqual(['web', 'api']);
  });

  test('keeps per-service installs when npm installs only some workspaces', async () => {
    const root = await createWorkspace({}, 'npm');
    process.env.npm_config_workspace = 'apps/web';

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toEqual([]);
    expect(await readCalls(root, 'npm')).toEqual([
      { args: ['config', 'list', '--json'], cwd: root },
    ]);
  });

  test('keeps per-service installs when npm cannot report its config', async () => {
    const root = await createWorkspace({ '.fake-config-exit': '1' }, 'npm');

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toEqual([]);
  });

  test.each([
    'npm',
    'yarn1',
    'yarn4',
    'bun',
  ] as const)('keeps per-service installs when a %s workspace has no workspaces field', async packageManager => {
    const root = await createWorkspace(
      { 'package.json': { name: 'root', private: true } },
      packageManager
    );

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toEqual([]);
  });

  test.each([
    ['pnpm', 1],
    ['npm', 1],
    ['yarn4', 1],
    // Yarn Classic ignores the member from either directory.
    ['yarn1', 1],
    // Bun fails a root install over it, but not an install from the member.
    ['bun', 0],
  ] as const)('with a %s workspace member that has no name, plans %i shared installs', async (packageManager, expectedInstalls) => {
    const root = await createWorkspace(
      { 'apps/api/package.json': { dependencies: { express: '5.0.0' } } },
      packageManager
    );

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toHaveLength(expectedInstalls);
  });

  test.each([
    ['prepare', 0],
    ['prepublish', 0],
    ['preinstall', 0],
    ['install', 0],
    ['postinstall', 0],
    ['build', 1],
  ])('in a Yarn workspace whose API defines a %s script, plans %i shared installs', async (script, expectedInstalls) => {
    // Yarn Classic runs these only for the package it installs from (the
    // install hooks once dependencies are up to date), so a root install
    // could skip them for the API.
    const root = await createWorkspace(
      {
        'apps/api/package.json': {
          name: 'api',
          scripts: { [script]: 'tsc' },
          dependencies: { express: '5.0.0' },
        },
      },
      'yarn1'
    );

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toHaveLength(expectedInstalls);
  });

  test.each([
    ['--install.focus true', 0],
    ['--focus true', 0],
    ['"--install.focus" true', 0],
    ['--install.focus true # focus this workspace', 0],
    // Any setting counts, even one that may turn it off.
    ['--install.focus false', 0],
    ['# --install.focus true', 1],
    ['--install.frozen-lockfile true', 1],
  ])('with "%s" in the workspace .yarnrc, plans %i shared installs', async (line, expectedInstalls) => {
    // A focused Yarn Classic install fails at the workspace root.
    const root = await createWorkspace({ '.yarnrc': `${line}\n` }, 'yarn1');

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toHaveLength(expectedInstalls);
  });

  test.each([
    ['the user .yarnrc', 0, {}, { '.home/.yarnrc': '--install.focus true\n' }],
    [
      'the file in YARN_CONFIG',
      0,
      {},
      { 'custom-yarnrc': '--install.focus true\n' },
    ],
  ])('with focus set through %s, plans %i shared installs', async (_source, expectedInstalls, workspaceFiles, otherFiles) => {
    const root = await createWorkspace(workspaceFiles, 'yarn1');
    await writeFiles(root, otherFiles);
    process.env.YARN_CONFIG = join(root, 'custom-yarnrc');

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toHaveLength(expectedInstalls);
  });

  test('keeps per-service installs when a .yarnrc above the workspace focuses Yarn installs', async () => {
    const parent = await realpath(
      await mkdtemp(join(tmpdir(), 'shared-workspace-parent-'))
    );
    roots.push(parent);
    await writeFiles(parent, { '.yarnrc': '--install.focus true\n' });
    const root = await createWorkspace({}, 'yarn1', parent);

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toEqual([]);
  });

  test.each([
    'prepare',
    'prepublish',
    'preinstall',
    'install',
    'postinstall',
  ])('keeps per-service installs when a Yarn root install would run a root %s script no service install runs', async script => {
    // Yarn Classic runs the root's own scripts only when installing from it.
    const root = await createWorkspace(
      {
        'package.json': {
          name: 'root',
          private: true,
          workspaces: ['apps/*'],
          scripts: { [script]: 'node setup.js' },
        },
      },
      'yarn1'
    );

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toEqual([]);
  });

  test('keeps per-service installs when a Yarn root install would build the root through its binding.gyp', async () => {
    // Yarn gives a package with a `binding.gyp` an implicit `node-gyp rebuild`
    // install script, which only a root install runs for the root.
    const root = await createWorkspace({ 'binding.gyp': '{}' }, 'yarn1');

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toEqual([]);
  });

  test('keeps per-service installs when a Yarn service builds a native addon through its binding.gyp', async () => {
    // An up-to-date root install skips the API's implicit `node-gyp rebuild`,
    // which installing from the API's own directory still runs.
    const root = await createWorkspace(
      { 'apps/api/binding.gyp': '{}' },
      'yarn1'
    );

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toEqual([]);
  });

  test.each([
    [
      'a root prepare script',
      {
        'package.json': {
          name: 'root',
          private: true,
          workspaces: { packages: ['apps/*'] },
          scripts: { prepare: 'husky' },
        },
      },
    ],
    [
      'a service prepare script',
      {
        'apps/api/package.json': {
          name: 'api',
          scripts: { prepare: 'tsc' },
          dependencies: { express: '5.0.0' },
        },
      },
    ],
    ['a focused .yarnrc', { '.yarnrc': '--install.focus true\n' }],
  ])('shares the install of a modern Yarn workspace with %s', async (_case, files) => {
    // Modern Yarn runs the same scripts either way and ignores `.yarnrc`.
    const root = await createWorkspace(files, 'yarn4');

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toHaveLength(1);
  });

  test('treats a workspace whose packageManager names Yarn 4 as modern Yarn', async () => {
    const root = await createWorkspace(
      {
        'package.json': {
          name: 'root',
          private: true,
          workspaces: ['apps/*'],
          packageManager: 'yarn@4.9.2',
          scripts: { prepare: 'husky' },
        },
      },
      'yarn1'
    );

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toHaveLength(1);
  });

  test('shares the install when the Yarn root with a prepare script is itself a service', async () => {
    const root = await createWorkspace(
      {
        'package.json': {
          name: 'root',
          private: true,
          workspaces: ['apps/*'],
          scripts: { prepare: 'node setup.js' },
          dependencies: { next: '15.0.0' },
        },
      },
      'yarn1'
    );

    const installs = await plan(root, [
      nextApp(root, { serviceDir: root, installDir: root }),
      expressApi(root),
    ]);

    expect(installs).toHaveLength(1);
  });

  test('keeps per-service installs when services need different Node.js versions', async () => {
    const root = await createWorkspace({
      'apps/web/package.json': {
        name: 'web',
        engines: { node: '22.x' },
        dependencies: { next: '15.0.0' },
      },
      'apps/api/package.json': {
        name: 'api',
        engines: { node: '24.x' },
        dependencies: { express: '5.0.0' },
      },
    });

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toEqual([]);
  });

  test('keeps per-service installs when a backend service needs a different Node.js version than its entrypoint directory', async () => {
    // `@vercel/backends` picks Node.js from the service directory, so the API
    // needs Node.js 22 even though `src/package.json` asks for 24 like web.
    const root = await createWorkspace({
      'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n  - 'apps/api/src'\n",
      'apps/web/package.json': {
        name: 'web',
        engines: { node: '24.x' },
        dependencies: { next: '15.0.0' },
      },
      'apps/api/package.json': {
        name: 'api',
        engines: { node: '22.x' },
        dependencies: { express: '5.0.0' },
      },
      'apps/api/src/package.json': {
        name: 'api-src',
        engines: { node: '24.x' },
      },
    });

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toEqual([]);
  });

  test.each([
    ['pnpm', 'apps/api/.npmrc', 'production=true\n'],
    ['npm', 'apps/api/.npmrc', 'omit=dev\n'],
    ['pnpm', 'apps/api/src/.npmrc', 'production=true\n'],
    ['yarn1', 'apps/api/.yarnrc', 'production false\n'],
    ['yarn4', 'apps/api/.yarnrc.yml', 'nodeLinker: pnp\n'],
  ] as const)('keeps per-service installs when a %s service has its own package-manager config (%s)', async (packageManager, path, content) => {
    const root = await createWorkspace({ [path]: content }, packageManager);

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toEqual([]);
  });

  test.each([
    'bun',
    'pnpm',
  ] as const)('shares the install of a %s workspace whose service has its own bunfig.toml', async packageManager => {
    // Bun reads only the root bunfig.toml, from the root and from a service.
    const root = await createWorkspace(
      { 'apps/api/bunfig.toml': '[install]\nproduction = true\n' },
      packageManager
    );

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toHaveLength(1);
  });

  test('keeps per-service installs when services use different package managers', async () => {
    const root = await createWorkspace({
      'apps/api/package-lock.json': { lockfileVersion: 3 },
    });

    const installs = await plan(root, [nextApp(root), expressApi(root)]);

    expect(installs).toEqual([]);
  });

  test('keeps per-service installs when a scoped install would not cover a service', async () => {
    const root = await createWorkspace();

    const installs = await plan(
      root,
      [nextApp(root), expressApi(root)],
      [
        {
          installRoot: root,
          isRoot: true,
          packageJsonPath: join(root, 'package.json'),
          relativePath: '.',
        },
        {
          installRoot: root,
          name: 'web',
          packageJsonPath: join(root, 'apps/web/package.json'),
          relativePath: 'apps/web',
        },
      ]
    );

    expect(installs).toEqual([]);
  });
});

describe('reasons for keeping per-service installs', () => {
  async function planReasons(
    root: string,
    candidates: SharedInstallCandidate<string>[]
  ): Promise<string[]> {
    const reasons: string[] = [];
    await planSharedWorkspaceInstalls({
      candidates,
      repoRootPath: root,
      config: {},
      meta: {},
      onSkip: (installRoot, reason) =>
        reasons.push(`${installRoot === root ? '.' : installRoot}: ${reason}`),
    });
    return reasons;
  }

  test.each([
    [
      'a service runs its own install command',
      {},
      { defaultInstall: false },
      `.: "${join('apps', 'api')}" has its own install command`,
    ],
    [
      'a service has its own .npmrc',
      { 'apps/api/.npmrc': 'production=true\n' },
      {},
      `.: "${join('apps', 'api')}" has its own package-manager config (${join('apps', 'api', '.npmrc')})`,
    ],
    [
      'pnpm installs only from each service',
      { '.fake-recursive-install': 'false' },
      {},
      ".: couldn't confirm that a pnpm install at the workspace root installs every service",
    ],
    [
      'a service is outside the workspace',
      { 'pnpm-workspace.yaml': "packages:\n  - 'apps/web'\n" },
      {},
      '.: a service is not a member of the workspace',
    ],
  ])('explains that services keep their installs when %s', async (_case, files, apiOverrides, expected) => {
    const root = await createWorkspace(files);

    const reasons = await planReasons(root, [
      nextApp(root),
      expressApi(root, apiOverrides),
    ]);

    expect(reasons).toEqual([expected]);
  });

  test('explains that services need different Node.js versions', async () => {
    const root = await createWorkspace({
      'apps/web/package.json': {
        name: 'web',
        engines: { node: '22.x' },
        dependencies: { next: '15.0.0' },
      },
      'apps/api/package.json': {
        name: 'api',
        engines: { node: '24.x' },
        dependencies: { express: '5.0.0' },
      },
    });

    const reasons = await planReasons(root, [nextApp(root), expressApi(root)]);

    expect(reasons).toEqual([
      '.: the services need different Node.js versions (22.x and 24.x)',
    ]);
  });

  test('says nothing about a workspace whose services share their install', async () => {
    const root = await createWorkspace();

    expect(await planReasons(root, [nextApp(root), expressApi(root)])).toEqual(
      []
    );
  });

  test('says nothing about a workspace with a single service', async () => {
    const root = await createWorkspace({ 'apps/web/.npmrc': 'x=1\n' });

    expect(await planReasons(root, [nextApp(root)])).toEqual([]);
  });
});

describe('runSharedWorkspaceInstall()', () => {
  test('installs once at the workspace root and marks every service as installed', async () => {
    const root = await createWorkspace();
    const [install] = await plan(root, [nextApp(root), expressApi(root)]);
    const meta: Meta = { runNpmInstallSet: new Set<string>() };

    await runSharedWorkspaceInstall({ install: install!, meta });

    const installCalls = (await readCalls(root, 'pnpm')).filter(
      call => call.args[0] === 'install'
    );
    expect(installCalls).toEqual([{ args: ['install'], cwd: root }]);
    expect([...(meta.runNpmInstallSet as Set<string>)].sort()).toEqual(
      [
        join(root, 'package.json'),
        join(root, 'apps/api/package.json'),
        join(root, 'apps/web/package.json'),
      ].sort()
    );
  });

  test('marks nothing as installed when the install fails', async () => {
    const root = await createWorkspace({ '.fake-install-exit': '1' });
    const [install] = await plan(root, [nextApp(root), expressApi(root)]);
    const meta: Meta = { runNpmInstallSet: new Set<string>() };

    await expect(
      runSharedWorkspaceInstall({ install: install!, meta })
    ).rejects.toThrow();

    expect([...(meta.runNpmInstallSet as Set<string>)]).toEqual([]);
  });
});
