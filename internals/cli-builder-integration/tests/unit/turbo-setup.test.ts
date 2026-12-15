import {
  chmod,
  mkdtemp,
  mkdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getEnvForPackageManager,
  runNpmInstall,
  Span,
  VERCEL_TURBO_SETUP_ACTIVE_ENV,
} from '@vercel/build-utils';
import {
  doBuild,
  type BuildOutput,
} from '@vercel-internals/cli-builder-integration';
import { initCorepack } from '../../src/corepack';
import {
  classifyInstallCommand,
  detectTurboSetupRepoConfig,
  initTurboSetup,
  isTurboSetupEnabled,
  parseTurboCapabilities,
  parseTurboExecEnvJson,
  planTurboSetup,
  resolveTurboBinary,
  TURBO_SETUP_HOST_TOOLS_ENV,
  TURBO_TOOL_STORE_ENV,
  VERCEL_ENABLE_TURBO_SETUP_ENV,
  type TurboCapabilities,
} from '../../src/turbo-setup';

const turboBinName = process.platform === 'win32' ? 'turbo.cmd' : 'turbo';

async function writeLocalTurboStub(repoRoot: string): Promise<string> {
  const binDir = join(repoRoot, 'node_modules', '.bin');
  await mkdir(binDir, { recursive: true });
  const binPath = join(binDir, turboBinName);
  if (process.platform === 'win32') {
    await writeFile(binPath, '@echo off\r\nexit /b 0\r\n', 'utf8');
  } else {
    await writeFile(binPath, '#!/bin/sh\nexit 0\n', 'utf8');
    await chmod(binPath, 0o755);
  }
  return binPath;
}

async function writeFakeNpm(binDir: string, logPath: string): Promise<void> {
  await mkdir(binDir, { recursive: true });
  const scriptPath = join(binDir, 'npm.js');
  await writeFile(
    scriptPath,
    `const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(logPath)}, process.argv.slice(2).join(' ') + '\\n');
`,
    'utf8'
  );
  if (process.platform === 'win32') {
    await writeFile(
      join(binDir, 'npm.cmd'),
      `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`,
      'utf8'
    );
    return;
  }
  const binPath = join(binDir, 'npm');
  await writeFile(
    binPath,
    `#!/usr/bin/env node\nconst fs = require('node:fs');\nfs.appendFileSync(${JSON.stringify(logPath)}, process.argv.slice(2).join(' ') + '\\n');\n`,
    'utf8'
  );
  await chmod(binPath, 0o755);
}

const EXPERIMENTAL_WITH_HOST_TOOLS: TurboCapabilities = {
  abiVersion: 1,
  cliVersion: '2.11.14-canary.10',
  managedRunSchemas: [],
  experimentalSetup: {
    lockSchema: 0,
    target: 'linux-x64',
    features: [
      'artifact',
      'bun',
      'clone-local',
      'go',
      'host-tools',
      'node',
      'npm',
      'pnpm',
      'python',
      'rust',
      'rustup',
      'uv',
      'yarn',
    ],
  },
};

const EXPERIMENTAL_WITHOUT_HOST_TOOLS: TurboCapabilities = {
  abiVersion: 1,
  cliVersion: '2.11.9',
  managedRunSchemas: [],
  experimentalSetup: {
    lockSchema: 0,
    target: 'linux-x64',
    features: [
      'artifact',
      'bun',
      'clone-local',
      'go',
      'node',
      'npm',
      'pnpm',
      'python',
      'rust',
      'rustup',
      'uv',
      'yarn',
    ],
  },
};

const GRADUATED_WITH_HOST_TOOLS: TurboCapabilities = {
  abiVersion: 1,
  cliVersion: '3.0.0',
  managedRunSchemas: [1],
  experimentalSetup: {
    lockSchema: 1,
    target: 'linux-x64',
    features: ['host-tools', 'node', 'pnpm', 'python', 'go', 'rust'],
  },
};

const GRADUATED_WITHOUT_HOST_TOOLS: TurboCapabilities = {
  abiVersion: 1,
  cliVersion: '3.0.0',
  managedRunSchemas: [1],
  experimentalSetup: {
    lockSchema: 1,
    target: 'linux-x64',
    features: ['node', 'pnpm'],
  },
};

function createMockOutput(): BuildOutput & {
  logs: string[];
  warns: string[];
  debugs: unknown[];
} {
  const logs: string[] = [];
  const warns: string[] = [];
  const debugs: unknown[] = [];
  return {
    logs,
    warns,
    debugs,
    log: msg => logs.push(msg),
    debug: val => debugs.push(val),
    warn: msg => warns.push(msg),
    error: () => {},
    time: async (_name, p) => p,
  };
}

const tempDirs: string[] = [];
async function makeTempDir(prefix = 'vc-turbo-setup-test-'): Promise<string> {
  // Resolve symlinks (macOS tmpdir() is under /var -> /private/var) so paths
  // match the process.cwd() that child processes report.
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('turbo-setup parsing & gating helpers', () => {
  it('parses turbo.jsonc with BOM, line comments, block comments, trailing commas, and strings containing // or ,}', async () => {
    const repoRoot = await makeTempDir('turbo-jsonc-');
    const raw = `\uFEFF{
      // top-level comment with "quotes" and }
      "$schema": "https://turborepo.org/schema.json",
      /* multi-line block comment
         with trailing comma, ] */
      "futureFlags": {
        "experimentalSetup": true, // trailing comma
      },
      "note": "keep , } and // inside string",
      "tasks": {
        "build": {
          "outputs": [".next/**",],
        },
      },
    }`;
    await writeFile(join(repoRoot, 'turbo.jsonc'), raw);
    const config = await detectTurboSetupRepoConfig(repoRoot);
    expect(config.hasExperimentalSetup).toBe(true);
    expect(config.turboConfigPath).toBe(join(repoRoot, 'turbo.jsonc'));
  });

  it('gating respects VERCEL_ENABLE_TURBO_SETUP, VERCEL_BUILD_IMAGE, and TURBO_SETUP_HOST_TOOLS', () => {
    // Locally (no VERCEL_BUILD_IMAGE): enabled by default unless explicitly disabled
    expect(isTurboSetupEnabled({})).toBe(true);
    expect(isTurboSetupEnabled({ [VERCEL_ENABLE_TURBO_SETUP_ENV]: '1' })).toBe(
      true
    );
    expect(isTurboSetupEnabled({ [VERCEL_ENABLE_TURBO_SETUP_ENV]: '0' })).toBe(
      false
    );
    expect(
      isTurboSetupEnabled({ [VERCEL_ENABLE_TURBO_SETUP_ENV]: 'false' })
    ).toBe(false);

    // In build container (VERCEL_BUILD_IMAGE set): disabled by default unless opted in
    expect(isTurboSetupEnabled({ VERCEL_BUILD_IMAGE: 'al2023' })).toBe(false);
    expect(
      isTurboSetupEnabled({
        VERCEL_BUILD_IMAGE: 'al2023',
        [VERCEL_ENABLE_TURBO_SETUP_ENV]: '1',
      })
    ).toBe(true);
    expect(
      isTurboSetupEnabled({
        VERCEL_BUILD_IMAGE: 'al2023',
        [TURBO_SETUP_HOST_TOOLS_ENV]: 'node,python,go,rust',
      })
    ).toBe(true);
    // Explicit kill-switch overrides TURBO_SETUP_HOST_TOOLS
    expect(
      isTurboSetupEnabled({
        VERCEL_BUILD_IMAGE: 'al2023',
        [VERCEL_ENABLE_TURBO_SETUP_ENV]: '0',
        [TURBO_SETUP_HOST_TOOLS_ENV]: 'node,python,go,rust',
      })
    ).toBe(false);
  });

  it('classifies installCommand modes and never plans --no-lock without --tools-only', () => {
    expect(classifyInstallCommand(undefined)).toBe('default');
    expect(classifyInstallCommand(null)).toBe('default');
    expect(classifyInstallCommand('')).toBe('empty');
    expect(classifyInstallCommand('   ')).toBe('empty');
    expect(classifyInstallCommand('pnpm install --no-frozen-lockfile')).toBe(
      'custom'
    );

    expect(
      planTurboSetup({ hasTurboLock: true, installCommandMode: 'default' })
    ).toEqual({
      kind: 'setup-with-install',
      args: ['setup', '--frozen', '--skip-infer', '--no-update-notifier'],
      installCommandMode: 'default',
    });
    expect(
      planTurboSetup({ hasTurboLock: true, installCommandMode: 'custom' })
    ).toEqual({
      kind: 'tools-only',
      args: [
        'setup',
        '--frozen',
        '--tools-only',
        '--skip-infer',
        '--no-update-notifier',
      ],
      installCommandMode: 'custom',
    });
    expect(
      planTurboSetup({ hasTurboLock: true, installCommandMode: 'empty' })
    ).toEqual({
      kind: 'tools-only',
      args: [
        'setup',
        '--frozen',
        '--tools-only',
        '--skip-infer',
        '--no-update-notifier',
      ],
      installCommandMode: 'empty',
    });
    expect(
      planTurboSetup({ hasTurboLock: false, installCommandMode: 'default' })
    ).toEqual({
      kind: 'tools-only',
      args: [
        'setup',
        '--no-lock',
        '--tools-only',
        '--skip-infer',
        '--no-update-notifier',
      ],
      installCommandMode: 'default',
    });
    expect(
      planTurboSetup({ hasTurboLock: false, installCommandMode: 'custom' })
    ).toEqual({
      kind: 'tools-only',
      args: [
        'setup',
        '--no-lock',
        '--tools-only',
        '--skip-infer',
        '--no-update-notifier',
      ],
      installCommandMode: 'custom',
    });
    for (const plan of [
      planTurboSetup({ hasTurboLock: true, installCommandMode: 'default' }),
      planTurboSetup({ hasTurboLock: false, installCommandMode: 'default' }),
      planTurboSetup({ hasTurboLock: false, installCommandMode: 'empty' }),
      planTurboSetup({ hasTurboLock: true, installCommandMode: 'custom' }),
    ]) {
      if (plan.args.includes('--no-lock')) {
        expect(plan.args).toContain('--tools-only');
      }
    }
  });

  it('parses capability JSON and turbo exec --print-env=json payloads', () => {
    expect(
      parseTurboCapabilities(JSON.stringify(EXPERIMENTAL_WITH_HOST_TOOLS))
    ).toEqual(EXPERIMENTAL_WITH_HOST_TOOLS);
    expect(parseTurboCapabilities('not json')).toBeNull();
    expect(parseTurboCapabilities('{}')).toBeNull();

    expect(
      parseTurboExecEnvJson(
        JSON.stringify({
          PATH: ['/managed/bin', '/usr/bin'].join(delimiter),
          GOROOT: '/go',
          FOO: null,
          NESTED: { no: 'unwrap' },
        })
      )
    ).toEqual({
      PATH: ['/managed/bin', '/usr/bin'].join(delimiter),
      GOROOT: '/go',
    });
  });
});

describe('4-cell detection & capability matrix', () => {
  it('Cell 1 (!hasTurboLock && !hasExperimentalSetup): zero spawns, untouched provisioning', async () => {
    const repoRoot = await makeTempDir();
    await writeFile(
      join(repoRoot, 'turbo.json'),
      JSON.stringify({ tasks: { build: {} } })
    );
    const output = createMockOutput();
    const probeCapabilities = vi.fn();
    const runTurboSetup = vi.fn();
    const readManagedEnv = vi.fn();

    const session = await initTurboSetup({
      repoRootPath: repoRoot,
      installCommand: null,
      output,
      env: { PATH: '/node22/bin:/usr/bin' },
      deps: { probeCapabilities, runTurboSetup, readManagedEnv },
    });

    expect(session).toBeNull();
    expect(probeCapabilities).not.toHaveBeenCalled();
    expect(runTurboSetup).not.toHaveBeenCalled();
    expect(readManagedEnv).not.toHaveBeenCalled();
  });

  it('Cell 2a (hasTurboLock && !hasExperimentalSetup) with experimental-only turbo: clean fallback without error', async () => {
    const repoRoot = await makeTempDir();
    await writeFile(join(repoRoot, 'turbo.lock'), 'version = 0\n');
    await writeFile(
      join(repoRoot, 'turbo.json'),
      JSON.stringify({ tasks: { build: {} } })
    );
    await writeLocalTurboStub(repoRoot);
    const output = createMockOutput();
    const probeCapabilities = vi.fn(async () => EXPERIMENTAL_WITH_HOST_TOOLS);
    const runTurboSetup = vi.fn();
    const readManagedEnv = vi.fn();

    const env: NodeJS.ProcessEnv = {
      PATH: ['/node22/bin', '/usr/bin'].join(delimiter),
      [TURBO_SETUP_HOST_TOOLS_ENV]: 'node,python,go,rust',
    };
    const session = await initTurboSetup({
      repoRootPath: repoRoot,
      installCommand: null,
      output,
      env,
      deps: {
        probeCapabilities,
        runTurboSetup,
        readManagedEnv,
        findGlobalTurbo: async () => null,
      },
    });

    expect(session).toBeNull();
    expect(probeCapabilities).toHaveBeenCalledTimes(1);
    expect(runTurboSetup).not.toHaveBeenCalled();
    expect(readManagedEnv).not.toHaveBeenCalled();
    expect(env[VERCEL_TURBO_SETUP_ACTIVE_ENV]).toBeUndefined();
    expect(env.VERCEL_INSTALL_COMPLETED).toBeUndefined();
  });

  it('Cell 2b (hasTurboLock && !hasExperimentalSetup) with graduated turbo (managedRunSchemas non-empty): activates turbo setup --frozen', async () => {
    const repoRoot = await makeTempDir();
    await writeFile(join(repoRoot, 'turbo.lock'), 'version = 1\n');
    await writeFile(
      join(repoRoot, 'turbo.json'),
      JSON.stringify({ tasks: { build: {} } })
    );
    const localBin = await writeLocalTurboStub(repoRoot);
    const managedPath = ['/managed/bin', '/node22/bin', '/usr/bin'].join(
      delimiter
    );
    const originalPath = ['/node22/bin', '/usr/bin'].join(delimiter);
    const output = createMockOutput();
    const runTurboSetup = vi.fn(async () => {});
    const readManagedEnv = vi.fn(async () => ({
      PATH: managedPath,
    }));

    const env: NodeJS.ProcessEnv = {
      PATH: originalPath,
    };
    const session = await initTurboSetup({
      repoRootPath: repoRoot,
      installCommand: null,
      output,
      env,
      deps: {
        probeCapabilities: async () => GRADUATED_WITH_HOST_TOOLS,
        runTurboSetup,
        readManagedEnv,
        findGlobalTurbo: async () => null,
      },
    });

    expect(session).not.toBeNull();
    expect(session!.plan).toEqual({
      kind: 'setup-with-install',
      args: ['setup', '--frozen', '--skip-infer', '--no-update-notifier'],
      installCommandMode: 'default',
    });
    expect(runTurboSetup).toHaveBeenCalledWith(
      localBin,
      ['setup', '--frozen', '--skip-infer', '--no-update-notifier'],
      expect.objectContaining({ cwd: repoRoot })
    );
    expect(env.PATH).toBe(managedPath);
    expect(env[VERCEL_TURBO_SETUP_ACTIVE_ENV]).toBe('1');
    expect(env.VERCEL_INSTALL_COMPLETED).toBe('1');
    expect(env.VERCEL_INSTALL_COMPLETED_PATH).toBe(
      join(repoRoot, 'package.json')
    );

    await session!.cleanup();
    expect(env.PATH).toBe(originalPath);
    expect(env[VERCEL_TURBO_SETUP_ACTIVE_ENV]).toBeUndefined();
    expect(env.VERCEL_INSTALL_COMPLETED).toBeUndefined();
  });

  it('Cell 3 (hasExperimentalSetup && hasTurboLock) with turbo.jsonc: activates turbo setup --frozen', async () => {
    const repoRoot = await makeTempDir();
    await writeFile(join(repoRoot, 'turbo.lock'), 'version = 0\n');
    await writeFile(
      join(repoRoot, 'turbo.jsonc'),
      `{
        // enable experimental setup
        "futureFlags": {
          "experimentalSetup": true,
        },
      }`
    );
    const localBin = await writeLocalTurboStub(repoRoot);
    const output = createMockOutput();
    const runTurboSetup = vi.fn(async () => {});

    const env: NodeJS.ProcessEnv = {
      PATH: ['/node22/bin', '/usr/bin'].join(delimiter),
    };
    const session = await initTurboSetup({
      repoRootPath: repoRoot,
      installCommand: undefined,
      output,
      env,
      deps: {
        probeCapabilities: async () => EXPERIMENTAL_WITH_HOST_TOOLS,
        runTurboSetup,
        findGlobalTurbo: async () => null,
        readManagedEnv: async () => ({
          PATH: ['/managed/bin', '/node22/bin', '/usr/bin'].join(delimiter),
        }),
      },
    });

    expect(session).not.toBeNull();
    expect(session!.plan.kind).toBe('setup-with-install');
    expect(runTurboSetup).toHaveBeenCalledWith(
      localBin,
      ['setup', '--frozen', '--skip-infer', '--no-update-notifier'],
      expect.objectContaining({ cwd: repoRoot })
    );
    await session!.cleanup();
  });

  it('Cell 4 (hasExperimentalSetup && !hasTurboLock): uses --no-lock --tools-only and does not mark install completed', async () => {
    const repoRoot = await makeTempDir();
    await writeFile(
      join(repoRoot, 'turbo.json'),
      JSON.stringify({ futureFlags: { experimentalSetup: true } })
    );
    const localBin = await writeLocalTurboStub(repoRoot);
    const output = createMockOutput();
    const runTurboSetup = vi.fn(async () => {
      // Simulate a turbo binary unexpectedly writing turbo.lock
      await writeFile(join(repoRoot, 'turbo.lock'), 'untracked = true\n');
    });

    const env: NodeJS.ProcessEnv = {
      PATH: ['/node22/bin', '/usr/bin'].join(delimiter),
      CI: '1',
    };
    const session = await initTurboSetup({
      repoRootPath: repoRoot,
      installCommand: null,
      output,
      env,
      deps: {
        probeCapabilities: async () => EXPERIMENTAL_WITH_HOST_TOOLS,
        runTurboSetup,
        findGlobalTurbo: async () => null,
        readManagedEnv: async () => ({
          PATH: ['/managed/bin', '/node22/bin', '/usr/bin'].join(delimiter),
        }),
      },
    });

    expect(session).not.toBeNull();
    expect(session!.plan.kind).toBe('tools-only');
    expect(runTurboSetup).toHaveBeenCalledWith(
      localBin,
      [
        'setup',
        '--no-lock',
        '--tools-only',
        '--skip-infer',
        '--no-update-notifier',
      ],
      expect.objectContaining({ cwd: repoRoot })
    );
    expect(env.VERCEL_INSTALL_COMPLETED).toBeUndefined();
    expect(env.VERCEL_INSTALL_COMPLETED_PATH).toBeUndefined();
    // Untracked turbo.lock should already be cleaned up
    const configAfter = await detectTurboSetupRepoConfig(repoRoot);
    expect(configAfter.hasTurboLock).toBe(false);

    await session!.cleanup();
  });
});

describe('TURBO_SETUP_HOST_TOOLS, TURBO_TOOL_STORE, and installCommand modes', () => {
  it('fails fast with TURBO_SETUP_HOST_TOOLS_UNSUPPORTED when TURBO_SETUP_HOST_TOOLS is set but capability is missing', async () => {
    const repoRoot = await makeTempDir();
    await writeFile(join(repoRoot, 'turbo.lock'), 'version = 0\n');
    await writeFile(
      join(repoRoot, 'turbo.json'),
      JSON.stringify({ futureFlags: { experimentalSetup: true } })
    );
    await writeLocalTurboStub(repoRoot);
    const output = createMockOutput();

    const env: NodeJS.ProcessEnv = {
      PATH: ['/node22/bin', '/usr/bin'].join(delimiter),
      [TURBO_SETUP_HOST_TOOLS_ENV]: 'node,python,go,rust',
    };

    await expect(
      initTurboSetup({
        repoRootPath: repoRoot,
        installCommand: null,
        output,
        env,
        deps: {
          probeCapabilities: async () => EXPERIMENTAL_WITHOUT_HOST_TOOLS,
          findGlobalTurbo: async () => null,
        },
      })
    ).rejects.toMatchObject({
      code: 'TURBO_SETUP_HOST_TOOLS_UNSUPPORTED',
    });

    // Same for graduated turbo missing host-tools
    await writeFile(
      join(repoRoot, 'turbo.json'),
      JSON.stringify({ tasks: {} })
    );
    await expect(
      initTurboSetup({
        repoRootPath: repoRoot,
        installCommand: null,
        output,
        env,
        deps: {
          probeCapabilities: async () => GRADUATED_WITHOUT_HOST_TOOLS,
          findGlobalTurbo: async () => null,
        },
      })
    ).rejects.toMatchObject({
      code: 'TURBO_SETUP_HOST_TOOLS_UNSUPPORTED',
    });
  });

  it('passes through TURBO_SETUP_HOST_TOOLS, TURBO_TOOL_STORE, container runtime PATH, and npm/proxy env vars untouched', async () => {
    const repoRoot = await makeTempDir();
    const externalStore = await makeTempDir('vc-turbo-store-');
    await writeFile(join(repoRoot, 'turbo.lock'), 'version = 0\n');
    await writeFile(
      join(repoRoot, 'turbo.json'),
      JSON.stringify({ futureFlags: { experimentalSetup: true } })
    );

    await writeLocalTurboStub(repoRoot);
    const capturedSetupEnv: NodeJS.ProcessEnv[] = [];
    const capturedExecEnv: NodeJS.ProcessEnv[] = [];
    const output = createMockOutput();
    const containerPath = [
      '/node22/bin',
      '/python312/bin',
      '/go124/bin',
      '/rust/bin',
      '/usr/bin',
    ].join(delimiter);

    const env: NodeJS.ProcessEnv = {
      PATH: containerPath,
      [TURBO_SETUP_HOST_TOOLS_ENV]: 'node,python,go,rust',
      [TURBO_TOOL_STORE_ENV]: externalStore,
      NPM_TOKEN: 'tok_123',
      NPM_RC: '//registry.npmjs.org/:_authToken=tok_123',
      HTTPS_PROXY: 'http://127.0.0.1:8080',
    };

    const session = await initTurboSetup({
      repoRootPath: repoRoot,
      installCommand: null,
      output,
      env,
      deps: {
        probeCapabilities: async () => EXPERIMENTAL_WITH_HOST_TOOLS,
        findGlobalTurbo: async () => null,
        runTurboSetup: async (_bin, _args, opts) => {
          capturedSetupEnv.push(opts.env);
        },
        readManagedEnv: async (_bin, opts) => {
          capturedExecEnv.push(opts.env);
          return {
            PATH: `${join(externalStore, 'bin')}${delimiter}${containerPath}`,
            UV_CACHE_DIR: join(externalStore, 'uv'),
          };
        },
      },
    });

    expect(session).not.toBeNull();
    expect(capturedSetupEnv[0]?.PATH).toBe(containerPath);
    expect(capturedSetupEnv[0]?.[TURBO_SETUP_HOST_TOOLS_ENV]).toBe(
      'node,python,go,rust'
    );
    expect(capturedSetupEnv[0]?.[TURBO_TOOL_STORE_ENV]).toBe(externalStore);
    expect(capturedSetupEnv[0]?.NPM_TOKEN).toBe('tok_123');
    expect(capturedSetupEnv[0]?.NPM_RC).toBe(
      '//registry.npmjs.org/:_authToken=tok_123'
    );
    expect(capturedSetupEnv[0]?.HTTPS_PROXY).toBe('http://127.0.0.1:8080');
    expect(capturedExecEnv[0]?.[TURBO_TOOL_STORE_ENV]).toBe(externalStore);
    expect(env[TURBO_TOOL_STORE_ENV]).toBe(externalStore);
    expect(env.UV_CACHE_DIR).toBe(join(externalStore, 'uv'));

    await session!.cleanup();
    expect(env.UV_CACHE_DIR).toBeUndefined();
  });

  it('handles custom and empty installCommand with --tools-only and correct VERCEL_INSTALL_COMPLETED state', async () => {
    const repoRoot = await makeTempDir();
    await writeFile(join(repoRoot, 'turbo.lock'), 'version = 0\n');
    await writeFile(
      join(repoRoot, 'turbo.json'),
      JSON.stringify({ futureFlags: { experimentalSetup: true } })
    );
    await writeLocalTurboStub(repoRoot);
    const output = createMockOutput();
    const managedPath = ['/managed/pnpm/bin', '/node22/bin', '/usr/bin'].join(
      delimiter
    );
    const deps = {
      probeCapabilities: async () => EXPERIMENTAL_WITH_HOST_TOOLS,
      findGlobalTurbo: async () => null,
      runTurboSetup: async () => {},
      readManagedEnv: async () => ({
        PATH: managedPath,
      }),
    };

    const customEnv: NodeJS.ProcessEnv = {
      PATH: ['/node22/bin', '/usr/bin'].join(delimiter),
    };
    const customSession = await initTurboSetup({
      repoRootPath: repoRoot,
      installCommand: 'pnpm install --no-frozen-lockfile',
      output,
      env: customEnv,
      deps,
    });
    expect(customSession!.plan.kind).toBe('tools-only');
    expect(customSession!.plan.args).toContain('--tools-only');
    expect(customSession!.plan.args).not.toContain('--no-lock');
    expect(customSession!.installCommandMode).toBe('custom');
    expect(customEnv[VERCEL_TURBO_SETUP_ACTIVE_ENV]).toBe('1');
    expect(customEnv.VERCEL_INSTALL_COMPLETED).toBeUndefined();
    expect(customEnv.PATH).toBe(managedPath);
    await customSession!.cleanup();

    const emptyEnv: NodeJS.ProcessEnv = {
      PATH: ['/node22/bin', '/usr/bin'].join(delimiter),
    };
    const emptySession = await initTurboSetup({
      repoRootPath: repoRoot,
      installCommand: '',
      output,
      env: emptyEnv,
      deps,
    });
    expect(emptySession!.plan.kind).toBe('tools-only');
    expect(emptySession!.plan.args).toContain('--tools-only');
    expect(emptySession!.installCommandMode).toBe('empty');
    expect(emptyEnv[VERCEL_TURBO_SETUP_ACTIVE_ENV]).toBe('1');
    expect(emptyEnv.VERCEL_INSTALL_COMPLETED).toBeUndefined();
    expect(emptyEnv.VERCEL_INSTALL_COMPLETED_PATH).toBeUndefined();
    await emptySession!.cleanup();
  });
});

describe('turbo binary resolution order', () => {
  it('prefers local node_modules/.bin/turbo over global PATH when capable', async () => {
    const repoRoot = await makeTempDir();
    await writeFile(join(repoRoot, 'turbo.lock'), 'version = 0\n');
    await writeFile(
      join(repoRoot, 'turbo.json'),
      JSON.stringify({ futureFlags: { experimentalSetup: true } })
    );
    const localBin = await writeLocalTurboStub(repoRoot);

    const repoConfig = await detectTurboSetupRepoConfig(repoRoot);
    const findGlobalTurbo = vi.fn(async () =>
      join('/usr/local/bin', turboBinName)
    );
    const probePrintEnvSupport = vi.fn(async () => true);

    const resolved = await resolveTurboBinary({
      repoConfig,
      env: { PATH: ['/usr/local/bin', '/usr/bin'].join(delimiter) },
      output: createMockOutput(),
      deps: {
        probeCapabilities: async () => EXPERIMENTAL_WITH_HOST_TOOLS,
        findGlobalTurbo,
        probePrintEnvSupport,
      },
    });

    expect(resolved).toMatchObject({
      action: 'activate',
      bin: localBin,
      source: 'local',
    });
    expect(findGlobalTurbo).not.toHaveBeenCalled();
    expect(probePrintEnvSupport).not.toHaveBeenCalled();
  });

  it('skips a ready binary without host-tools when exec --print-env is missing and uses global turbo', async () => {
    const repoRoot = await makeTempDir();
    await writeFile(join(repoRoot, 'turbo.lock'), 'version = 0\n');
    await writeFile(
      join(repoRoot, 'turbo.json'),
      JSON.stringify({ futureFlags: { experimentalSetup: true } })
    );
    const localBin = await writeLocalTurboStub(repoRoot);
    const globalBin = join(await makeTempDir(), turboBinName);
    const repoConfig = await detectTurboSetupRepoConfig(repoRoot);
    const probePrintEnvSupport = vi.fn(async (bin: string) => bin !== localBin);

    const resolved = await resolveTurboBinary({
      repoConfig,
      env: { PATH: ['/usr/local/bin', '/usr/bin'].join(delimiter) },
      output: createMockOutput(),
      deps: {
        probeCapabilities: async bin =>
          bin === localBin
            ? EXPERIMENTAL_WITHOUT_HOST_TOOLS
            : EXPERIMENTAL_WITH_HOST_TOOLS,
        probePrintEnvSupport,
        findGlobalTurbo: async () => globalBin,
      },
    });

    expect(probePrintEnvSupport).toHaveBeenCalledTimes(1);
    expect(probePrintEnvSupport).toHaveBeenCalledWith(
      localBin,
      expect.any(Object)
    );
    expect(resolved).toMatchObject({
      action: 'activate',
      bin: globalBin,
      source: 'global',
    });
  });

  it('throws TURBO_SETUP_UNSUPPORTED when experimental setup is on and neither local nor PATH turbo is usable', async () => {
    const repoRoot = await makeTempDir();
    await writeFile(
      join(repoRoot, 'turbo.json'),
      JSON.stringify({ futureFlags: { experimentalSetup: true } })
    );
    const repoConfig = await detectTurboSetupRepoConfig(repoRoot);

    await expect(
      resolveTurboBinary({
        repoConfig,
        env: { PATH: ['/usr/bin'].join(delimiter) },
        output: createMockOutput(),
        deps: {
          findGlobalTurbo: async () => null,
          probeCapabilities: async () => null,
        },
      })
    ).rejects.toMatchObject({
      code: 'TURBO_SETUP_UNSUPPORTED',
      message: expect.stringContaining('node_modules/.bin or on PATH'),
    });
  });
});

describe('install env and VERCEL_INSTALL_COMPLETED scoping', () => {
  it('strips NODE_ENV=production only from the setup-with-install invocation', async () => {
    const repoRoot = await makeTempDir();
    await writeFile(join(repoRoot, 'turbo.lock'), 'version = 0\n');
    await writeFile(
      join(repoRoot, 'turbo.json'),
      JSON.stringify({ futureFlags: { experimentalSetup: true } })
    );
    await writeLocalTurboStub(repoRoot);
    const captured: NodeJS.ProcessEnv[] = [];
    const baseEnv: NodeJS.ProcessEnv = {
      PATH: ['/usr/bin'].join(delimiter),
      NODE_ENV: 'production',
    };

    const installSession = await initTurboSetup({
      repoRootPath: repoRoot,
      installCommand: null,
      output: createMockOutput(),
      env: baseEnv,
      deps: {
        probeCapabilities: async () => EXPERIMENTAL_WITH_HOST_TOOLS,
        findGlobalTurbo: async () => null,
        runTurboSetup: async (_bin, _args, opts) => {
          captured.push({ ...opts.env });
        },
        readManagedEnv: async () => ({ PATH: baseEnv.PATH }),
      },
    });
    expect(installSession!.plan.kind).toBe('setup-with-install');
    expect(captured[0]?.NODE_ENV).toBeUndefined();
    expect(baseEnv.NODE_ENV).toBe('production');
    await installSession!.cleanup();

    captured.length = 0;
    const toolsEnv: NodeJS.ProcessEnv = {
      PATH: ['/usr/bin'].join(delimiter),
      NODE_ENV: 'production',
    };
    const toolsSession = await initTurboSetup({
      repoRootPath: repoRoot,
      installCommand: '',
      output: createMockOutput(),
      env: toolsEnv,
      deps: {
        probeCapabilities: async () => EXPERIMENTAL_WITH_HOST_TOOLS,
        findGlobalTurbo: async () => null,
        runTurboSetup: async (_bin, _args, opts) => {
          captured.push({ ...opts.env });
        },
        readManagedEnv: async () => ({ PATH: toolsEnv.PATH }),
      },
    });
    expect(toolsSession!.plan.kind).toBe('tools-only');
    expect(captured[0]?.NODE_ENV).toBe('production');
    expect(toolsEnv.NODE_ENV).toBe('production');
    expect(toolsEnv.VERCEL_INSTALL_COMPLETED).toBeUndefined();
    await toolsSession!.cleanup();
  });

  it('scopes a setup-with-install marker so a workspace package skips and a separate service still installs', async () => {
    const repoRoot = await makeTempDir();
    const webDir = join(repoRoot, 'apps', 'web');
    const serviceDir = join(repoRoot, 'services', 'api');
    const npmBinDir = await makeTempDir('vc-fake-npm-');
    const npmLog = join(npmBinDir, 'npm.log');
    await mkdir(webDir, { recursive: true });
    await mkdir(serviceDir, { recursive: true });
    await writeFile(
      join(repoRoot, 'package.json'),
      JSON.stringify({ name: 'repo', private: true, workspaces: ['apps/*'] })
    );
    await writeFile(
      join(repoRoot, 'package-lock.json'),
      JSON.stringify({ lockfileVersion: 3 })
    );
    await writeFile(
      join(webDir, 'package.json'),
      JSON.stringify({ name: 'web', private: true })
    );
    await writeFile(
      join(serviceDir, 'package.json'),
      JSON.stringify({ name: 'api', private: true })
    );
    await writeFile(
      join(serviceDir, 'package-lock.json'),
      JSON.stringify({ lockfileVersion: 3 })
    );
    await writeFile(join(repoRoot, 'turbo.lock'), 'version = 0\n');
    await writeFile(
      join(repoRoot, 'turbo.json'),
      JSON.stringify({ futureFlags: { experimentalSetup: true } })
    );
    await writeLocalTurboStub(repoRoot);
    await writeFakeNpm(npmBinDir, npmLog);

    const snapshot = { ...process.env };
    try {
      const session = await initTurboSetup({
        repoRootPath: repoRoot,
        installCommand: null,
        output: createMockOutput(),
        env: process.env,
        deps: {
          probeCapabilities: async () => EXPERIMENTAL_WITH_HOST_TOOLS,
          findGlobalTurbo: async () => null,
          runTurboSetup: async () => {},
          readManagedEnv: async () => ({
            PATH: `${npmBinDir}${delimiter}${process.env.PATH ?? ''}`,
          }),
        },
      });
      expect(session!.plan.kind).toBe('setup-with-install');
      expect(process.env.VERCEL_INSTALL_COMPLETED).toBe('1');
      expect(process.env.VERCEL_INSTALL_COMPLETED_PATH).toBe(
        join(repoRoot, 'package.json')
      );

      expect(await runNpmInstall(webDir)).toBe(false);

      const serviceInstalled = await runNpmInstall(serviceDir);
      expect(serviceInstalled).toBe(true);
      const { readFile } = await import('node:fs/promises');
      const npmLogText = await readFile(npmLog, 'utf8');
      expect(npmLogText).toContain('install');

      await session!.cleanup();
      expect(process.env.VERCEL_INSTALL_COMPLETED).toBeUndefined();
    } finally {
      for (const key of Object.keys(process.env)) {
        if (!(key in snapshot)) delete process.env[key];
      }
      Object.assign(process.env, snapshot);
    }
  });
});

describe('doBuild end-to-end integration with fake turbo binary', () => {
  const originalEnvSnapshot = {
    PATH: process.env.PATH,
    ENABLE_EXPERIMENTAL_COREPACK: process.env.ENABLE_EXPERIMENTAL_COREPACK,
    [TURBO_SETUP_HOST_TOOLS_ENV]: process.env[TURBO_SETUP_HOST_TOOLS_ENV],
    [TURBO_TOOL_STORE_ENV]: process.env[TURBO_TOOL_STORE_ENV],
    [VERCEL_ENABLE_TURBO_SETUP_ENV]: process.env[VERCEL_ENABLE_TURBO_SETUP_ENV],
    [VERCEL_TURBO_SETUP_ACTIVE_ENV]: process.env[VERCEL_TURBO_SETUP_ACTIVE_ENV],
    VERCEL_INSTALL_COMPLETED: process.env.VERCEL_INSTALL_COMPLETED,
    VERCEL_INSTALL_COMPLETED_PATH: process.env.VERCEL_INSTALL_COMPLETED_PATH,
    COREPACK_HOME: process.env.COREPACK_HOME,
    NODE_ENV: process.env.NODE_ENV,
  };

  afterEach(() => {
    for (const [k, v] of Object.entries(originalEnvSnapshot)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  async function writeFakeTurbo(
    dir: string,
    opts: {
      logPath: string;
      managedBinDir: string;
      capabilities?: TurboCapabilities;
    }
  ): Promise<string> {
    await mkdir(dir, { recursive: true });
    const scriptPath = join(dir, 'turbo.js');
    const capsJson = JSON.stringify(
      opts.capabilities ?? EXPERIMENTAL_WITH_HOST_TOOLS
    );
    const script = `const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--__internal-managed-run-capabilities')) {
  process.stdout.write(${JSON.stringify(capsJson)} + '\\n');
  process.exit(0);
}
if (args[0] === 'exec' && args.includes('--help')) {
  process.stdout.write('turbo exec [--print-env=<format>]\\n');
  process.exit(0);
}
fs.appendFileSync(${JSON.stringify(opts.logPath)}, JSON.stringify({
  args,
  cwd: process.cwd(),
  TURBO_SETUP_HOST_TOOLS: process.env.TURBO_SETUP_HOST_TOOLS || null,
  TURBO_TOOL_STORE: process.env.TURBO_TOOL_STORE || null,
  NODE_ENV: process.env.NODE_ENV || null,
  PATH: process.env.PATH || '',
}) + '\\n');
if (args[0] === 'setup') {
  process.exit(0);
}
if (args[0] === 'exec' && args.includes('--print-env=json')) {
  process.stdout.write(JSON.stringify({
    PATH: ${JSON.stringify(opts.managedBinDir)} + ${JSON.stringify(delimiter)} + (process.env.PATH || ''),
    TURBO_MANAGED_TOOL_MARKER: 'active-from-turbo-exec',
  }) + '\\n');
  process.exit(0);
}
process.exit(1);
`;
    await writeFile(scriptPath, script, 'utf8');
    if (process.platform === 'win32') {
      const cmdPath = join(dir, 'turbo.cmd');
      await writeFile(
        cmdPath,
        `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`,
        'utf8'
      );
      return cmdPath;
    }
    const binPath = join(dir, 'turbo');
    await writeFile(binPath, `#!/usr/bin/env node\n${script}`, 'utf8');
    await chmod(binPath, 0o755);
    return binPath;
  }

  it('runs turbo setup at monorepo repoRootPath, overrides ENABLE_EXPERIMENTAL_COREPACK=1, passes TURBO_TOOL_STORE & TURBO_SETUP_HOST_TOOLS, and skips runNpmInstall for default installCommand', async () => {
    const repoRoot = await makeTempDir('vc-monorepo-');
    const binDir = await makeTempDir('vc-fake-turbo-');
    const managedBinDir = join(binDir, 'managed-bin');
    const externalStore = join(binDir, 'external-store');
    await mkdir(managedBinDir, { recursive: true });
    await mkdir(join(repoRoot, 'apps', 'web'), { recursive: true });

    await writeFile(
      join(repoRoot, 'package.json'),
      JSON.stringify({
        name: 'monorepo',
        private: true,
        packageManager: 'pnpm@10.29.3',
      })
    );
    await writeFile(join(repoRoot, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
    await writeFile(
      join(repoRoot, 'pnpm-workspace.yaml'),
      'packages:\n  - "apps/*"\n'
    );
    await writeFile(
      join(repoRoot, 'turbo.jsonc'),
      `{
        // opt in at repo root
        "futureFlags": { "experimentalSetup": true, }
      }`
    );
    await writeFile(join(repoRoot, 'turbo.lock'), 'version = 0\n');
    await writeFile(
      join(repoRoot, 'apps', 'web', 'package.json'),
      JSON.stringify({ name: 'web', private: true })
    );
    await writeFile(join(repoRoot, 'apps', 'web', 'index.html'), '<h1>hi</h1>');

    const logPath = join(binDir, 'invocations.ndjson');
    await writeFakeTurbo(join(repoRoot, 'node_modules', '.bin'), {
      logPath,
      managedBinDir,
    });

    process.env[TURBO_SETUP_HOST_TOOLS_ENV] = 'node,python,go,rust';
    process.env[TURBO_TOOL_STORE_ENV] = externalStore;
    process.env.ENABLE_EXPERIMENTAL_COREPACK = '1';

    let observedPathInBuilder = '';
    let observedMarkerInBuilder: string | undefined;
    let observedNpmInstallResult: boolean | undefined;
    let observedEnvForPmPath: string | undefined;
    let observedCorepackInit: string | null | undefined;

    const outputDir = join(repoRoot, 'apps', 'web', '.vercel', 'output');
    await doBuild(
      {
        project: {
          settings: {
            createdAt: Date.now(),
            installCommand: null,
            buildCommand: null,
            devCommand: null,
            outputDirectory: null,
            directoryListing: false,
            rootDirectory: 'apps/web',
            framework: null,
            nodeVersion: '22.x',
          },
        },
        buildsJson: {
          '//': 'test',
          target: 'preview',
          argv: [],
        },
        cwd: repoRoot,
        outputDir,
        span: new Span({ name: 'test' }),
        cliVersion: '0.0.0-test',
        userAgent: 'test',
      },
      {
        output: createMockOutput(),
        importBuilders: async specs => {
          const map = new Map();
          for (const spec of specs) {
            map.set(spec, {
              builder: {
                version: 2,
                build: async ({ workPath }: { workPath: string }) => {
                  observedPathInBuilder = process.env.PATH || '';
                  observedMarkerInBuilder =
                    process.env.TURBO_MANAGED_TOOL_MARKER;
                  observedNpmInstallResult = await runNpmInstall(workPath);
                  observedEnvForPmPath = getEnvForPackageManager({
                    cliType: 'pnpm',
                    lockfileVersion: 9.0,
                    packageJsonPackageManager: 'pnpm@10.29.3',
                    env: process.env,
                    turboSupportsCorepackHome: true,
                  }).PATH;
                  observedCorepackInit = await initCorepack({
                    repoRootPath: repoRoot,
                    output: createMockOutput(),
                    readJSONFile: async () => null,
                    isCantParseJSONFile: () => false,
                  });
                  return { output: {} };
                },
              },
              pkg: { name: spec, version: '0.0.0' },
              path: '',
              dynamicallyInstalled: false,
            });
          }
          return map;
        },
        formatResolvedBuilders: () => '',
        writeBuildResult: async () => ({}),
        toEnumerableError: e => e,
        readJSONFile: async file => {
          try {
            const { readFile } = await import('node:fs/promises');
            return JSON.parse(await readFile(file, 'utf8'));
          } catch {
            return null;
          }
        },
        isCantParseJSONFile: (_v): _v is never => false,
        validateConfig: () => null,
        compileVercelConfig: async () => ({
          configPath: null,
          wasCompiled: false,
        }),
        findSourceVercelConfigFile: async () => null,
        defaultVercelConfigFilename: 'vercel.json',
        startBuildTiming: () => () => '1ms',
      }
    );

    const { readFile } = await import('node:fs/promises');
    const invocations = (await readFile(logPath, 'utf8'))
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));

    expect(invocations).toHaveLength(2);
    // 1. turbo setup --frozen ran at repoRoot (not apps/web)
    expect(invocations[0].cwd).toBe(repoRoot);
    expect(invocations[0].args).toEqual([
      'setup',
      '--frozen',
      '--skip-infer',
      '--no-update-notifier',
    ]);
    expect(invocations[0].TURBO_SETUP_HOST_TOOLS).toBe('node,python,go,rust');
    expect(invocations[0].TURBO_TOOL_STORE).toBe(externalStore);
    // 2. turbo exec --print-env=json ran at repoRoot
    expect(invocations[1].cwd).toBe(repoRoot);
    expect(invocations[1].args).toEqual([
      'exec',
      '--print-env=json',
      '--skip-infer',
      '--no-update-notifier',
    ]);

    // Inside builder: managed PATH wins, no corepack shim or /pnpm<major>, runNpmInstall skipped
    expect(
      observedPathInBuilder.startsWith(`${managedBinDir}${delimiter}`)
    ).toBe(true);
    expect(observedPathInBuilder).not.toContain('.vercel/cache/corepack/shim');
    expect(observedMarkerInBuilder).toBe('active-from-turbo-exec');
    expect(observedNpmInstallResult).toBe(false);
    expect(observedEnvForPmPath).toBe(observedPathInBuilder);
    expect(observedEnvForPmPath).not.toContain('/pnpm10/node_modules/.bin');
    expect(observedCorepackInit).toBeNull();

    // After doBuild: env is cleanly restored
    expect(process.env.TURBO_MANAGED_TOOL_MARKER).toBeUndefined();
    expect(process.env[VERCEL_TURBO_SETUP_ACTIVE_ENV]).toBeUndefined();
    expect(process.env.VERCEL_INSTALL_COMPLETED).toBeUndefined();
    expect(process.env.COREPACK_HOME).toBeUndefined();
  });

  it('runs turbo setup --tools-only for custom installCommand and executes custom install inside managed env', async () => {
    const repoRoot = await makeTempDir('vc-custom-install-');
    const binDir = await makeTempDir('vc-fake-turbo-custom-');
    const managedBinDir = join(binDir, 'managed-bin');
    await mkdir(managedBinDir, { recursive: true });
    await writeFile(
      join(repoRoot, 'package.json'),
      JSON.stringify({ name: 'app', private: true })
    );
    await writeFile(
      join(repoRoot, 'turbo.json'),
      JSON.stringify({ futureFlags: { experimentalSetup: true } })
    );
    await writeFile(join(repoRoot, 'turbo.lock'), 'version = 0\n');
    await writeFile(join(repoRoot, 'index.html'), '<h1>hi</h1>');

    const logPath = join(binDir, 'invocations.ndjson');
    await writeFakeTurbo(join(repoRoot, 'node_modules', '.bin'), {
      logPath,
      managedBinDir,
    });

    let observedInstallCompleted: string | undefined = 'unset';
    let observedInstallCmd: string | undefined;
    let observedPathInBuilder = '';

    await doBuild(
      {
        project: {
          settings: {
            createdAt: Date.now(),
            installCommand: 'pnpm install --no-frozen-lockfile',
            buildCommand: null,
            devCommand: null,
            outputDirectory: null,
            directoryListing: false,
            rootDirectory: null,
            framework: null,
            nodeVersion: '22.x',
          },
        },
        buildsJson: { '//': 'test', target: 'preview', argv: [] },
        cwd: repoRoot,
        outputDir: join(repoRoot, '.vercel', 'output'),
        span: new Span({ name: 'test' }),
        cliVersion: '0.0.0-test',
        userAgent: 'test',
      },
      {
        output: createMockOutput(),
        importBuilders: async specs => {
          const map = new Map();
          for (const spec of specs) {
            map.set(spec, {
              builder: {
                version: 2,
                build: async ({
                  config,
                }: {
                  config: { installCommand?: string };
                }) => {
                  observedInstallCompleted =
                    process.env.VERCEL_INSTALL_COMPLETED;
                  observedInstallCmd = config.installCommand;
                  observedPathInBuilder = process.env.PATH || '';
                  return { output: {} };
                },
              },
              pkg: { name: spec, version: '0.0.0' },
              path: '',
              dynamicallyInstalled: false,
            });
          }
          return map;
        },
        formatResolvedBuilders: () => '',
        writeBuildResult: async () => ({}),
        toEnumerableError: e => e,
        readJSONFile: async file => {
          try {
            const { readFile } = await import('node:fs/promises');
            return JSON.parse(await readFile(file, 'utf8'));
          } catch {
            return null;
          }
        },
        isCantParseJSONFile: (_v): _v is never => false,
        validateConfig: () => null,
        compileVercelConfig: async () => ({
          configPath: null,
          wasCompiled: false,
        }),
        findSourceVercelConfigFile: async () => null,
        defaultVercelConfigFilename: 'vercel.json',
        startBuildTiming: () => () => '1ms',
      }
    );

    const { readFile } = await import('node:fs/promises');
    const invocations = (await readFile(logPath, 'utf8'))
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));

    expect(invocations[0].args).toEqual([
      'setup',
      '--frozen',
      '--tools-only',
      '--skip-infer',
      '--no-update-notifier',
    ]);
    expect(observedInstallCompleted).toBeUndefined();
    expect(observedInstallCmd).toBe('pnpm install --no-frozen-lockfile');
    expect(
      observedPathInBuilder.startsWith(`${managedBinDir}${delimiter}`)
    ).toBe(true);
  });

  it('runs turbo setup --tools-only for empty installCommand ("") and does not set VERCEL_INSTALL_COMPLETED', async () => {
    const repoRoot = await makeTempDir('vc-empty-install-');
    const binDir = await makeTempDir('vc-fake-turbo-empty-');
    const managedBinDir = join(binDir, 'managed-bin');
    await mkdir(managedBinDir, { recursive: true });
    await writeFile(
      join(repoRoot, 'package.json'),
      JSON.stringify({ name: 'app', private: true })
    );
    await writeFile(
      join(repoRoot, 'turbo.json'),
      JSON.stringify({ futureFlags: { experimentalSetup: true } })
    );
    await writeFile(join(repoRoot, 'turbo.lock'), 'version = 0\n');
    await writeFile(join(repoRoot, 'index.html'), '<h1>hi</h1>');

    const logPath = join(binDir, 'invocations.ndjson');
    await writeFakeTurbo(join(repoRoot, 'node_modules', '.bin'), {
      logPath,
      managedBinDir,
    });

    let observedInstallCompleted: string | undefined = 'unset';

    await doBuild(
      {
        project: {
          settings: {
            createdAt: Date.now(),
            installCommand: '',
            buildCommand: null,
            devCommand: null,
            outputDirectory: null,
            directoryListing: false,
            rootDirectory: null,
            framework: null,
            nodeVersion: '22.x',
          },
        },
        buildsJson: { '//': 'test', target: 'preview', argv: [] },
        cwd: repoRoot,
        outputDir: join(repoRoot, '.vercel', 'output'),
        span: new Span({ name: 'test' }),
        cliVersion: '0.0.0-test',
        userAgent: 'test',
      },
      {
        output: createMockOutput(),
        importBuilders: async specs => {
          const map = new Map();
          for (const spec of specs) {
            map.set(spec, {
              builder: {
                version: 2,
                build: async () => {
                  observedInstallCompleted =
                    process.env.VERCEL_INSTALL_COMPLETED;
                  return { output: {} };
                },
              },
              pkg: { name: spec, version: '0.0.0' },
              path: '',
              dynamicallyInstalled: false,
            });
          }
          return map;
        },
        formatResolvedBuilders: () => '',
        writeBuildResult: async () => ({}),
        toEnumerableError: e => e,
        readJSONFile: async file => {
          try {
            const { readFile } = await import('node:fs/promises');
            return JSON.parse(await readFile(file, 'utf8'));
          } catch {
            return null;
          }
        },
        isCantParseJSONFile: (_v): _v is never => false,
        validateConfig: () => null,
        compileVercelConfig: async () => ({
          configPath: null,
          wasCompiled: false,
        }),
        findSourceVercelConfigFile: async () => null,
        defaultVercelConfigFilename: 'vercel.json',
        startBuildTiming: () => () => '1ms',
      }
    );

    const { readFile } = await import('node:fs/promises');
    const invocations = (await readFile(logPath, 'utf8'))
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));

    expect(invocations[0].args).toEqual([
      'setup',
      '--frozen',
      '--tools-only',
      '--skip-infer',
      '--no-update-notifier',
    ]);
    expect(observedInstallCompleted).toBeUndefined();
  });

  it('runs pre-compilation install for a nested rootDirectory with its own lockfile and vercel.ts even after root turbo setup installs', async () => {
    const repoRoot = await makeTempDir('vc-nested-lock-vercel-ts-');
    const nestedDir = join(repoRoot, 'apps', 'standalone');
    const binDir = await makeTempDir('vc-fake-turbo-nested-');
    const managedBinDir = join(binDir, 'managed-bin');
    await Promise.all([
      mkdir(nestedDir, { recursive: true }),
      mkdir(managedBinDir, { recursive: true }),
    ]);

    await writeFile(
      join(repoRoot, 'package.json'),
      JSON.stringify({ name: 'root', private: true, workspaces: ['apps/*'] })
    );
    await writeFile(
      join(repoRoot, 'package-lock.json'),
      JSON.stringify({ name: 'root', lockfileVersion: 3 })
    );
    await writeFile(
      join(repoRoot, 'turbo.json'),
      JSON.stringify({ futureFlags: { experimentalSetup: true } })
    );
    await writeFile(join(repoRoot, 'turbo.lock'), 'version = 0\n');

    // Nested rootDirectory with its own lockfile and vercel.ts
    await writeFile(
      join(nestedDir, 'package.json'),
      JSON.stringify({ name: 'standalone', private: true })
    );
    await writeFile(
      join(nestedDir, 'package-lock.json'),
      JSON.stringify({ name: 'standalone', lockfileVersion: 3 })
    );
    await writeFile(join(nestedDir, 'vercel.ts'), 'export default {};\n');
    await writeFile(join(nestedDir, 'index.html'), '<h1>nested</h1>');

    const turboLogPath = join(binDir, 'turbo.ndjson');
    const npmLogPath = join(binDir, 'npm.ndjson');
    await writeFakeTurbo(join(repoRoot, 'node_modules', '.bin'), {
      logPath: turboLogPath,
      managedBinDir,
    });

    // Fake npm inside managedBinDir records cwd/args whenever pre-compilation install runs
    const npmScriptPath = join(managedBinDir, 'fake-npm.mjs');
    await writeFile(
      npmScriptPath,
      `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(npmLogPath)}, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }) + '\\n');
`
    );
    if (process.platform === 'win32') {
      await writeFile(
        join(managedBinDir, 'npm.cmd'),
        `@echo off\r\n"${process.execPath}" "${npmScriptPath}" %*\r\n`
      );
    } else {
      const npmBin = join(managedBinDir, 'npm');
      await writeFile(
        npmBin,
        `#!/bin/sh\nexec "${process.execPath}" "${npmScriptPath}" "$@"\n`
      );
      await chmod(npmBin, 0o755);
    }

    const events: string[] = [];
    let observedCompletedPathAtCompile: string | undefined;

    await doBuild(
      {
        project: {
          settings: {
            createdAt: Date.now(),
            installCommand: null,
            buildCommand: null,
            devCommand: null,
            outputDirectory: null,
            directoryListing: false,
            rootDirectory: 'apps/standalone',
            framework: null,
            nodeVersion: '22.x',
          },
        },
        buildsJson: { '//': 'test', target: 'preview', argv: [] },
        cwd: repoRoot,
        outputDir: join(repoRoot, '.vercel', 'output'),
        span: new Span({ name: 'test' }),
        cliVersion: '0.0.0-test',
        userAgent: 'test',
      },
      {
        output: createMockOutput(),
        importBuilders: async specs => {
          const map = new Map();
          for (const spec of specs) {
            map.set(spec, {
              builder: {
                version: 2,
                build: async () => ({ output: {} }),
              },
              pkg: { name: spec, version: '0.0.0' },
              path: '',
              dynamicallyInstalled: false,
            });
          }
          return map;
        },
        formatResolvedBuilders: () => '',
        writeBuildResult: async () => ({}),
        toEnumerableError: e => e,
        readJSONFile: async file => {
          try {
            const { readFile } = await import('node:fs/promises');
            return JSON.parse(await readFile(file, 'utf8'));
          } catch {
            return null;
          }
        },
        isCantParseJSONFile: (_v): _v is never => false,
        validateConfig: () => null,
        compileVercelConfig: async dir => {
          const { readFile } = await import('node:fs/promises');
          let ranBeforeCompile = false;
          try {
            const content = await readFile(npmLogPath, 'utf8');
            ranBeforeCompile = content.trim().length > 0;
          } catch {
            ranBeforeCompile = false;
          }
          events.push(
            `compile:${dir}:npmRanBefore=${String(ranBeforeCompile)}`
          );
          observedCompletedPathAtCompile =
            process.env.VERCEL_INSTALL_COMPLETED_PATH;
          return { configPath: null, wasCompiled: false };
        },
        findSourceVercelConfigFile: async dir => join(dir, 'vercel.ts'),
        defaultVercelConfigFilename: 'vercel.json',
        startBuildTiming: () => () => '1ms',
      }
    );

    const { readFile } = await import('node:fs/promises');
    const npmCalls = (await readFile(npmLogPath, 'utf8'))
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));

    expect(npmCalls).toHaveLength(1);
    expect(npmCalls[0].args[0]).toBe('install');
    expect(events).toEqual([`compile:${nestedDir}:npmRanBefore=true`]);
    expect(observedCompletedPathAtCompile).toBe(
      join(nestedDir, 'package.json')
    );
  });

  it('skips pre-compilation install for a workspace member rootDirectory sharing the root lockfile with vercel.ts', async () => {
    const repoRoot = await makeTempDir('vc-member-vercel-ts-');
    const memberDir = join(repoRoot, 'apps', 'web');
    const binDir = await makeTempDir('vc-fake-turbo-member-');
    const managedBinDir = join(binDir, 'managed-bin');
    await Promise.all([
      mkdir(memberDir, { recursive: true }),
      mkdir(managedBinDir, { recursive: true }),
    ]);

    await writeFile(
      join(repoRoot, 'package.json'),
      JSON.stringify({ name: 'root', private: true, workspaces: ['apps/*'] })
    );
    await writeFile(
      join(repoRoot, 'package-lock.json'),
      JSON.stringify({ name: 'root', lockfileVersion: 3 })
    );
    await writeFile(
      join(repoRoot, 'turbo.json'),
      JSON.stringify({ futureFlags: { experimentalSetup: true } })
    );
    await writeFile(join(repoRoot, 'turbo.lock'), 'version = 0\n');

    await writeFile(
      join(memberDir, 'package.json'),
      JSON.stringify({ name: 'web', private: true })
    );
    await writeFile(join(memberDir, 'vercel.ts'), 'export default {};\n');
    await writeFile(join(memberDir, 'index.html'), '<h1>member</h1>');

    const turboLogPath = join(binDir, 'turbo.ndjson');
    const npmLogPath = join(binDir, 'npm.ndjson');
    await writeFakeTurbo(join(repoRoot, 'node_modules', '.bin'), {
      logPath: turboLogPath,
      managedBinDir,
    });

    const npmScriptPath = join(managedBinDir, 'fake-npm.mjs');
    await writeFile(
      npmScriptPath,
      `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(npmLogPath)}, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }) + '\\n');
`
    );
    if (process.platform === 'win32') {
      await writeFile(
        join(managedBinDir, 'npm.cmd'),
        `@echo off\r\n"${process.execPath}" "${npmScriptPath}" %*\r\n`
      );
    } else {
      const npmBin = join(managedBinDir, 'npm');
      await writeFile(
        npmBin,
        `#!/bin/sh\nexec "${process.execPath}" "${npmScriptPath}" "$@"\n`
      );
      await chmod(npmBin, 0o755);
    }

    await doBuild(
      {
        project: {
          settings: {
            createdAt: Date.now(),
            installCommand: null,
            buildCommand: null,
            devCommand: null,
            outputDirectory: null,
            directoryListing: false,
            rootDirectory: 'apps/web',
            framework: null,
            nodeVersion: '22.x',
          },
        },
        buildsJson: { '//': 'test', target: 'preview', argv: [] },
        cwd: repoRoot,
        outputDir: join(repoRoot, '.vercel', 'output'),
        span: new Span({ name: 'test' }),
        cliVersion: '0.0.0-test',
        userAgent: 'test',
      },
      {
        output: createMockOutput(),
        importBuilders: async specs => {
          const map = new Map();
          for (const spec of specs) {
            map.set(spec, {
              builder: {
                version: 2,
                build: async () => ({ output: {} }),
              },
              pkg: { name: spec, version: '0.0.0' },
              path: '',
              dynamicallyInstalled: false,
            });
          }
          return map;
        },
        formatResolvedBuilders: () => '',
        writeBuildResult: async () => ({}),
        toEnumerableError: e => e,
        readJSONFile: async file => {
          try {
            const { readFile } = await import('node:fs/promises');
            return JSON.parse(await readFile(file, 'utf8'));
          } catch {
            return null;
          }
        },
        isCantParseJSONFile: (_v): _v is never => false,
        validateConfig: () => null,
        compileVercelConfig: async () => ({
          configPath: null,
          wasCompiled: false,
        }),
        findSourceVercelConfigFile: async dir => join(dir, 'vercel.ts'),
        defaultVercelConfigFilename: 'vercel.json',
        startBuildTiming: () => () => '1ms',
      }
    );

    const { access } = await import('node:fs/promises');
    await expect(access(npmLogPath)).rejects.toThrow();
  });
});
