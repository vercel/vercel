import { afterEach, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  existsSync,
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { LAST_JS_FALLBACK_VERSION } from '../../../src/launcher-errors';

/**
 * Exercise the built launcher in a production-like install: vercel, the
 * native package and, where a test installs it, @vercel/cli-support are
 * siblings in node_modules. vercel has no dependencies: the launcher bundles
 * what it needs (the config and cache paths in launcher-paths.js), so nothing
 * else is installed next to it. Only tests that
 * leave the version fast path need the rest of the built CLI.
 */
const here = dirname(fileURLToPath(import.meta.url));
const cliRoot = join(here, '..', '..', '..');
// The JS CLI (@vercel/cli-support's dist) and the launcher (vercel's dist).
const distDir = join(cliRoot, 'dist');
const launcherDistDir = join(cliRoot, 'dist-launcher');
const binName = process.platform === 'win32' ? 'vercel.exe' : 'vercel';
const cliVersion = JSON.parse(
  readFileSync(join(cliRoot, 'package.json'), 'utf8')
).version as string;
const nativeBody = '#!/bin/sh\necho NATIVE_RAN\nexit 7\n';
const hostIsMusl =
  process.platform === 'linux' &&
  !(
    process.report?.getReport() as unknown as {
      header: { glibcVersionRuntime?: string };
    }
  ).header.glibcVersionRuntime;
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function writeConfig(
  configDir: string,
  config: Record<string, unknown> | string
) {
  mkdirSync(configDir, { recursive: true });
  writeFileSync(
    join(configDir, 'config.json'),
    typeof config === 'string' ? config : JSON.stringify(config, null, 2)
  );
}

function buildInstall(
  opts: {
    body?: string;
    executable?: boolean;
    config?: Record<string, unknown> | string;
    fullCLI?: boolean;
    /**
     * Whether @vercel/cli-support (the JS CLI) is installed. npm installs it
     * only on operating systems without native binaries, but it's installed
     * by default here so tests show the launcher never falls back to it where
     * a native binary should run. Without fullCLI, a stub stands in for it.
     */
    jsCli?: boolean;
  } = {}
) {
  const root = mkdtempSync(join(tmpdir(), 'vc-install-'));
  tempDirs.push(root);
  const nm = join(root, 'node_modules');
  const vercelDist = join(nm, 'vercel', 'dist');
  mkdirSync(vercelDist, { recursive: true });
  writeFileSync(
    join(nm, 'vercel', 'package.json'),
    JSON.stringify({ name: 'vercel', version: cliVersion })
  );
  // The launcher stays physically in the temporary install, so it resolves
  // the native package and @vercel/cli-support from there.
  for (const name of readdirSync(launcherDistDir)) {
    copyFileSync(join(launcherDistDir, name), join(vercelDist, name));
  }
  mkdirSync(join(nm, '@vercel'), { recursive: true });
  if (opts.jsCli !== false) {
    const cliSupport = join(nm, '@vercel', 'cli-support');
    mkdirSync(cliSupport, { recursive: true });
    // @vercel/cli-support's own dependency, nested where only it finds it.
    mkdirSync(join(cliSupport, 'node_modules', '@vercel'), { recursive: true });
    symlinkSync(
      join(cliRoot, 'node_modules', '@vercel', 'cli-config'),
      join(cliSupport, 'node_modules', '@vercel', 'cli-config'),
      'junction'
    );
    writeFileSync(
      join(cliSupport, 'package.json'),
      JSON.stringify({ name: '@vercel/cli-support', version: cliVersion })
    );
    if (opts.fullCLI) {
      // The built modules resolve their dependencies from their real paths,
      // avoiding a copy of the entire dist/dependency tree for each subprocess.
      symlinkSync(distDir, join(cliSupport, 'dist'), 'junction');
    } else {
      // The real entry point and its --version fast path, and a JS CLI that
      // only says it ran.
      mkdirSync(join(cliSupport, 'dist'));
      for (const name of ['vc.js', 'version.mjs', 'package.json']) {
        copyFileSync(join(distDir, name), join(cliSupport, 'dist', name));
      }
      writeFileSync(
        join(cliSupport, 'dist', 'index.js'),
        "process.stderr.write('JS_CLI_RAN\\n');\n"
      );
    }
  }

  if (opts.body) {
    const pkgName = `@vercel/vc-native-${process.platform}-${process.arch}`;
    const pkgDir = join(nm, pkgName);
    mkdirSync(join(pkgDir, 'bin'), { recursive: true });
    writeFileSync(
      join(pkgDir, 'package.json'),
      JSON.stringify({ name: pkgName, version: cliVersion })
    );
    const binPath = join(pkgDir, 'bin', binName);
    writeFileSync(binPath, opts.body);
    chmodSync(binPath, opts.executable === false ? 0o644 : 0o755);
  }

  const env = cleanEnv(root);
  const configDir = join(env.XDG_DATA_HOME, 'com.vercel.cli');
  if (opts.config !== undefined) writeConfig(configDir, opts.config);
  const vcJs = join(vercelDist, 'vc.js');
  return {
    root,
    configDir,
    run(
      args = ['--version'],
      overrides: Record<string, string> = {},
      nodeArgsFirst = false
    ) {
      // With nodeArgsFirst, leading `--require <file>` args go to Node.
      const argv = nodeArgsFirst
        ? [...args.slice(0, 2), vcJs, ...args.slice(2)]
        : [vcJs, ...args];
      return spawnSync(process.execPath, argv, {
        cwd: root,
        encoding: 'utf8',
        env: { ...env, ...overrides },
      });
    },
    // Runs the JS CLI's entry point (@vercel/cli-support's dist/vc.js) the way
    // pkg.js and other direct callers do, without the launcher. Leading
    // `--require <file>` args go to Node.
    runJsCli(args: string[], overrides: Record<string, string> = {}) {
      const entry = join(nm, '@vercel', 'cli-support', 'dist', 'vc.js');
      const nodeArgs = args[0] === '--require' ? args.slice(0, 2) : [];
      return spawnSync(
        process.execPath,
        [...nodeArgs, entry, ...args.slice(nodeArgs.length)],
        { cwd: root, encoding: 'utf8', env: { ...env, ...overrides } }
      );
    },
    // For tests that serve requests from this process while the CLI runs.
    runAsync(
      args: string[],
      overrides: Record<string, string> = {}
    ): Promise<{ status: number | null; stdout: string; stderr: string }> {
      return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [vcJs, ...args], {
          cwd: root,
          env: { ...env, ...overrides },
        });
        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8').on('data', data => (stdout += data));
        child.stderr.setEncoding('utf8').on('data', data => (stderr += data));
        child.on('error', reject);
        child.on('close', status => resolve({ status, stdout, stderr }));
      });
    },
  };
}

function cleanEnv(root: string): Record<string, string> {
  // Allowlist OS essentials: never inherit native preferences, NODE_PATH,
  // NODE_OPTIONS, Vitest/agent flags, credentials, or the user's config paths.
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(SYSTEMROOT|WINDIR|COMSPEC|PATHEXT)$/i.test(key) && value != null) {
      env[key] = value;
    }
  }
  return {
    ...env,
    // Never install an upgrade or probe tools on the user's PATH.
    PATH: join(root, 'bin'),
    HOME: join(root, 'home'),
    USERPROFILE: join(root, 'home'),
    APPDATA: join(root, 'appdata'),
    LOCALAPPDATA: join(root, 'localappdata'),
    XDG_DATA_HOME: join(root, 'data'),
    XDG_DATA_DIRS: join(root, 'system-data'),
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_CONFIG_DIRS: join(root, 'system-config'),
    XDG_CACHE_HOME: join(root, 'cache'),
    XDG_STATE_HOME: join(root, 'state'),
    // Simulated win32 runs take Node's temp dir from TEMP; macOS and Linux
    // from TMPDIR. Keeps once-a-day warning stamps out of the shared temp dir.
    TEMP: join(root, 'tmp'),
    TMPDIR: join(root, 'tmp'),
    NO_UPDATE_NOTIFIER: '1',
    VERCEL_TELEMETRY_DISABLED: '1',
    NO_COLOR: '1',
    // Never download a native binary from the real registry.
    __VERCEL_NATIVE_DOWNLOAD: '0',
  };
}

// The JS CLI's entry point, as the native binary's pkg.js and
// @vercel/cli-support's launch enter it.
describe('dist/vc.js argument errors during initialization', () => {
  it.each([
    '--team',
    '--global-config',
    '--token',
    '-Q',
  ])('reports a missing %s value as JSON without a stack trace', flag => {
    const install = buildInstall({ fullCLI: true });
    const result = install.runJsCli(['ci', 'ls', '--non-interactive', flag]);
    expect(result.status).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
      message: expect.stringContaining(flag),
    });
    expect(result.stderr).not.toContain('ArgError:');
    expect(result.stderr).not.toContain('flagsSpecification');
    expect(result.stderr).not.toContain('at arg');
  });

  it('respects an explicit non-interactive opt-out', () => {
    const install = buildInstall({ fullCLI: true });
    const result = install.runJsCli([
      'ci',
      'ls',
      '--non-interactive',
      '--non-interactive=false',
      '--team',
    ]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('✗ option requires argument: --team');
    expect(result.stderr).not.toContain('ArgError:');
  });
});

function addPackage(
  install: ReturnType<typeof buildInstall>,
  name: string,
  files: Record<string, string>
) {
  const pkgDir = join(install.root, 'node_modules', name);
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(dirname(join(pkgDir, file)), { recursive: true });
    writeFileSync(join(pkgDir, file), body);
    if (file.startsWith('bin/')) chmodSync(join(pkgDir, file), 0o755);
  }
  writeFileSync(
    join(pkgDir, 'package.json'),
    JSON.stringify({ name, version: cliVersion })
  );
}

function platformPreload(
  install: ReturnType<typeof buildInstall>,
  props: Record<string, string>,
  extra = ''
) {
  const preload = join(install.root, 'platform.cjs');
  writeFileSync(
    preload,
    Object.entries(props)
      .map(
        ([key, value]) =>
          `Object.defineProperty(process, '${key}', { value: '${value}' });`
      )
      .concat(extra)
      .join('\n')
  );
  return preload;
}

// Preload code that makes spawning the native binary fail with `code`, as the
// OS would, before vc.js's ESM import of spawnSync is bound.
function failNativeSpawn(code: string) {
  return `
const cp = require('node:child_process');
const spawnSync = cp.spawnSync;
cp.spawnSync = (file, ...rest) =>
  /vercel(\\.exe)?$/.test(String(file))
    ? { pid: 0, output: null, stdout: null, stderr: null, status: null, signal: null,
        error: Object.assign(new Error('spawnSync ' + file + ' ${code}'), { code: '${code}' }) }
    : spawnSync(file, ...rest);
require('node:module').syncBuiltinESMExports();
`;
}

function runOn(
  install: ReturnType<typeof buildInstall>,
  props: Record<string, string>,
  args: string[],
  env: Record<string, string> = {},
  extraPreload = ''
) {
  const preload = platformPreload(install, props, extraPreload);
  return install.run(['--require', preload, ...args], env, true);
}

// VERCEL_TELEMETRY_DEBUG prints the events it would send instead of sending.
const telemetryArgs = ['telemetry', 'status'];
const telemetryEnv = { VERCEL_TELEMETRY_DEBUG: '1' };

// Debug mode also prints lines without a key, such as `{"commandTrace": ...}`.
function launchEvents(stderr: string) {
  return stderr
    .split('\n')
    .filter(line => line.startsWith('> {'))
    .map(line => JSON.parse(line.slice(2)) as { key?: string; value?: string })
    .filter(event => event.key?.startsWith('launcher'))
    .map(event => `${event.key}:${event.value}`);
}

const hostTarget = `${process.platform}-${process.arch}${hostIsMusl ? '-musl' : ''}`;
const hostHasNative = [
  'darwin-arm64',
  'darwin-x64',
  'linux-arm64',
  'linux-arm64-musl',
  'linux-x64',
  'linux-x64-musl',
].includes(hostTarget);

describe.runIf(hostHasNative)('dist/vc.js on a native platform', () => {
  it('runs the native binary without any opt-in', () => {
    const install = buildInstall({ body: nativeBody });
    const result = install.run(['whoami']);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(7);
    expect(result.stdout.trim()).toBe('NATIVE_RAN');
  });

  it('keeps waiting for the binary when Ctrl+C reaches the launcher', () => {
    // The binary sends SIGINT to the launcher, as Ctrl+C would, then finishes.
    const install = buildInstall({
      body: '#!/bin/sh\nkill -INT $PPID\nsleep 1\necho NATIVE_FINISHED\nexit 7\n',
    });
    const result = install.run(['whoami']);
    expect(result.signal).toBeNull();
    expect(result.status, result.stderr).toBe(7);
    expect(result.stdout.trim()).toBe('NATIVE_FINISHED');
  });

  it('ends with the signal that ended the binary', () => {
    const install = buildInstall({ body: '#!/bin/sh\nkill -INT $$\n' });
    const result = install.run(['whoami']);
    expect(result.signal).toBe('SIGINT');
  });

  // Any error from spawnSync means the binary never started.
  it('reports any error starting the binary, without running the JS CLI', () => {
    const install = buildInstall({ body: nativeBody, fullCLI: true });
    const preload = join(install.root, 'spawn.cjs');
    writeFileSync(preload, failNativeSpawn('EPERM'));
    const result = install.run(
      ['--require', preload, ...telemetryArgs],
      telemetryEnv,
      true
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(
      "✗ Couldn't start the Vercel CLI binary (EPERM)."
    );
    expect(launchEvents(result.stderr)).toEqual([]);
  });

  it.each([
    '0',
    'false',
  ])('runs the native binary despite VERCEL_CLI_USE_NATIVE_BINARY=%s', value => {
    const install = buildInstall({ body: nativeBody });
    const result = install.run(['--version'], {
      VERCEL_CLI_USE_NATIVE_BINARY: value,
    });
    expect(result.status).toBe(7);
    expect(result.stdout.trim()).toBe('NATIVE_RAN');
    expect(result.stderr).toContain(
      `! VERCEL_CLI_USE_NATIVE_BINARY=${value} no longer applies: this version of vercel only runs the native binary.`
    );
    expect(result.stderr).not.toContain('will stop working');
  });

  it('ignores a persisted useNativeBinary: false', () => {
    const install = buildInstall({
      body: nativeBody,
      config: { useNativeBinary: false },
    });
    const result = install.run();
    expect(result.status).toBe(7);
    expect(result.stdout.trim()).toBe('NATIVE_RAN');
    expect(result.stderr).toContain(
      '! "useNativeBinary": false in the Vercel CLI config no longer applies: this version of vercel only runs the native binary.'
    );
  });

  it('ignores useNativeBinary: false in --global-config', () => {
    const install = buildInstall({ body: nativeBody });
    const configDir = join(install.root, 'custom-config');
    writeConfig(configDir, { useNativeBinary: false });
    const result = install.run(['--global-config', configDir, 'whoami']);
    expect(result.status).toBe(7);
    expect(result.stdout.trim()).toBe('NATIVE_RAN');
    expect(result.stderr).toContain('no longer applies');
  });

  it('says an opt-out no longer applies at most once a day', () => {
    const install = buildInstall({ body: nativeBody });
    mkdirSync(install.configDir, { recursive: true });
    const env = { VERCEL_CLI_USE_NATIVE_BINARY: '0' };
    expect(install.run(['whoami'], env).stderr).toContain('no longer applies');
    const second = install.run(['whoami'], env);
    expect(second.status).toBe(7);
    expect(second.stderr).not.toContain('no longer applies');
  });

  it('lets VERCEL_CLI_USE_NATIVE_BINARY=1 override a persisted opt-out', () => {
    const install = buildInstall({
      body: nativeBody,
      config: { useNativeBinary: false },
    });
    const result = install.run(['--version'], {
      VERCEL_CLI_USE_NATIVE_BINARY: '1',
    });
    expect(result.status).toBe(7);
    expect(result.stdout.trim()).toBe('NATIVE_RAN');
  });

  it('ignores the legacy nativeBinaryAutoOptIn setting', () => {
    const install = buildInstall({
      body: nativeBody,
      config: { nativeBinaryAutoOptIn: false },
    });
    const result = install.run();
    expect(result.status).toBe(7);
    expect(result.stdout.trim()).toBe('NATIVE_RAN');
  });

  it('runs the native binary when the config is malformed', () => {
    const install = buildInstall({ body: nativeBody, config: '{not json' });
    const result = install.run();
    expect(result.status).toBe(7);
    expect(result.stdout.trim()).toBe('NATIVE_RAN');
  });

  // Inside the native binary, pkg.js sets the marker and enters the JS CLI's
  // entry point directly, without the launcher.
  it('reports the native binary by the marker pkg.js sets', () => {
    const install = buildInstall({ fullCLI: true });
    const preload = join(install.root, 'native-marker.cjs');
    writeFileSync(
      preload,
      "globalThis[Symbol.for('vercel.cli.launch')] = { runtime: 'native' };\n"
    );
    const result = install.runJsCli(['--require', preload, ...telemetryArgs], {
      ...telemetryEnv,
      VERCEL_VC_NATIVE: '1',
    });
    expect(result.status, result.stderr).toBe(0);
    expect(launchEvents(result.stderr)).toEqual(['launcher:native']);
  });

  // A build script or dev command the binary started, running `vercel`.
  it('runs the native binary for a process that inherited VERCEL_VC_NATIVE', () => {
    const install = buildInstall({ body: nativeBody, fullCLI: true });
    const result = install.run(['--version'], { VERCEL_VC_NATIVE: '1' });
    expect(result.status).toBe(7);
    expect(result.stdout.trim()).toBe('NATIVE_RAN');
  });

  it('passes its vercel entrypoint to the native runtime for upgrades', () => {
    const install = buildInstall({
      body: '#!/bin/sh\nprintf "%s\\n" "$VERCEL_CLI_PACKAGE_ENTRYPOINT" "$VERCEL_CLI_PACKAGE_EXECUTABLE"\n',
    });
    const result = install.run(['upgrade', '--dry-run'], {
      VERCEL_CLI_PACKAGE_ENTRYPOINT: join(install.root, 'stale', 'vc.js'),
      VERCEL_CLI_PACKAGE_EXECUTABLE: join(install.root, 'stale', 'vercel'),
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    const root = realpathSync(install.root);
    expect(result.stdout.trim().split('\n')).toEqual([
      join(root, 'node_modules', 'vercel', 'dist', 'vc.js'),
      join(
        root,
        'node_modules',
        `@vercel/vc-native-${process.platform}-${process.arch}`,
        'bin',
        binName
      ),
    ]);
    expect(result.stderr).toBe('');
  });

  it('does not fall back to Node.js after the binary exits', () => {
    const install = buildInstall({
      body: '#!/bin/sh\necho "version GLIBC_2.38 not found (required by native)" >&2\nexit 127\n',
    });
    const result = install.run();
    expect(result.status).toBe(127);
    expect(result.stderr).toContain('GLIBC_2.38');
    expect(result.stdout).toBe('');
  });

  it("reports a binary that can't start, without running the JS CLI", () => {
    const install = buildInstall({
      body: nativeBody,
      executable: false,
      fullCLI: true,
    });
    const result = install.run(['whoami']);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(
      "✗ Couldn't start the Vercel CLI binary (EACCES)."
    );
    expect(result.stderr).toContain('Make it executable:');
    expect(result.stderr).toContain('    chmod +x ');
    expect(result.stderr).not.toContain('Node.js is running this command');
  });

  it('names the native package when it is missing, even with the JS CLI installed', () => {
    const install = buildInstall({ fullCLI: true });
    const result = install.run(['whoami']);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(
      `✗ Couldn't start Vercel CLI. @vercel/vc-native-${hostTarget} isn't installed.`
    );
    expect(result.stderr).toContain(`npm i -g vercel@${cliVersion}`);
    expect(result.stderr).not.toContain('JS_CLI_RAN');
  });

  it('names the native package without @vercel/cli-support, as npm installs it', () => {
    const install = buildInstall({ jsCli: false });
    const result = install.run(['whoami', '--json']);
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stderr.trim())).toMatchObject({
      status: 'error',
      reason: 'native_binary_unavailable',
      message: `Couldn't start Vercel CLI. @vercel/vc-native-${hostTarget} isn't installed.`,
    });
  });

  it('ignores a native package exposed via NODE_PATH', () => {
    const install = buildInstall();
    const other = buildInstall({ body: nativeBody });
    const result = install.run(['whoami'], {
      NODE_PATH: join(other.root, 'node_modules'),
    });
    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain('NATIVE_RAN');
    expect(result.stderr).toContain(
      `@vercel/vc-native-${hostTarget} isn't installed.`
    );
  });

  it.runIf(process.platform === 'linux' && !hostIsMusl)(
    'runs the glibc package on glibc hosts when the musl variant is also installed',
    () => {
      const install = buildInstall({ body: nativeBody });
      addPackage(install, `@vercel/vc-native-linux-${process.arch}-musl`, {
        'bin/vercel': '#!/bin/sh\necho MUSL_RAN\nexit 8\n',
      });
      const result = install.run();
      expect(result.stdout.trim()).toBe('NATIVE_RAN');
      expect(result.status).toBe(7);
    }
  );
});

// Simulated on other hosts, where the fake binaries are shell scripts.
describe.runIf(process.platform !== 'win32')('dist/vc.js on Windows', () => {
  const win32 = { platform: 'win32', arch: 'x64' };
  const nativeExe = (install: ReturnType<typeof buildInstall>) =>
    join(
      install.root,
      'node_modules',
      '@vercel/vc-native-win32-x64',
      'bin',
      'vercel.exe'
    );

  it('runs the native binary', () => {
    const install = buildInstall();
    addPackage(install, '@vercel/vc-native-win32-x64', {
      'bin/vercel.exe': nativeBody,
    });
    const result = runOn(install, win32, ['whoami']);
    expect(result.status, result.stderr).toBe(7);
    expect(result.stdout.trim()).toBe('NATIVE_RAN');
  });

  it('runs the arm64 binary on arm64', () => {
    const install = buildInstall();
    addPackage(install, '@vercel/vc-native-win32-x64', {
      'bin/vercel.exe': '#!/bin/sh\necho X64_RAN\n',
    });
    addPackage(install, '@vercel/vc-native-win32-arm64', {
      'bin/vercel.exe': nativeBody,
    });
    const result = runOn(install, { platform: 'win32', arch: 'arm64' }, [
      'whoami',
    ]);
    expect(result.status, result.stderr).toBe(7);
    expect(result.stdout.trim()).toBe('NATIVE_RAN');
  });

  // `--json` makes each failure a single JSON error document on stderr.
  function errorOn(
    install: ReturnType<typeof buildInstall>,
    env: Record<string, string> = {},
    extraPreload = ''
  ) {
    const result = runOn(
      install,
      win32,
      ['whoami', '--json'],
      env,
      extraPreload
    );
    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain('NATIVE_RAN');
    expect(result.stderr).not.toContain('JS_CLI_RAN');
    return JSON.parse(result.stderr.trim()) as {
      reason: string;
      message: string;
      data: Record<string, string>;
    };
  }

  it('names the native package when it is missing', () => {
    expect(errorOn(buildInstall())).toMatchObject({
      reason: 'native_binary_unavailable',
      message:
        "Couldn't start Vercel CLI. @vercel/vc-native-win32-x64 isn't installed.",
    });
  });

  it('names the native package when its binary is gone', () => {
    const install = buildInstall();
    // As if antivirus removed the .exe after the install.
    addPackage(install, '@vercel/vc-native-win32-x64', { 'README.md': '' });
    expect(errorOn(install).message).toBe(
      "Couldn't start Vercel CLI. @vercel/vc-native-win32-x64 isn't installed."
    );
  });

  // Without LOCALAPPDATA, resolving the Windows cache directory asks for the
  // home directory, and os.homedir() throws for a user without a profile. The
  // launcher's lookup (its bundled launcher-paths.js) sees the error.
  const noHome = `
const os = require('node:os');
const homedir = os.homedir;
os.homedir = () => {
  if (/launcher-paths\\.js/.test(new Error().stack)) {
    throw Object.assign(new Error('uv_os_homedir returned ENOENT'), { code: 'ERR_SYSTEM_ERROR' });
  }
  return homedir();
};
`;
  const noCacheEnv = { LOCALAPPDATA: '', XDG_CACHE_HOME: '' };

  it('reports a cache directory it cannot resolve apart from a missing package', () => {
    const error = errorOn(buildInstall(), noCacheEnv, noHome);
    expect(error).toMatchObject({
      reason: 'native_binary_unavailable',
      message:
        "Couldn't download the Vercel CLI binary for win32-x64. The CLI couldn't find its cache directory.",
    });
  });

  it('reports a launcher whose bundled launcher-paths.js is missing as incomplete', () => {
    const install = buildInstall();
    rmSync(
      join(install.root, 'node_modules', 'vercel', 'dist', 'launcher-paths.js')
    );
    expect(errorOn(install).message).toBe(
      "Couldn't download the Vercel CLI binary for win32-x64. The vercel package is incomplete."
    );
  });

  it('names the native package when the installed one is for another vercel version', () => {
    const install = buildInstall();
    addPackage(install, '@vercel/vc-native-win32-x64', {
      'bin/vercel.exe': nativeBody,
    });
    writeFileSync(
      join(
        install.root,
        'node_modules/@vercel/vc-native-win32-x64/package.json'
      ),
      JSON.stringify({ name: '@vercel/vc-native-win32-x64', version: '0.0.1' })
    );
    expect(errorOn(install).message).toBe(
      "Couldn't start Vercel CLI. @vercel/vc-native-win32-x64 isn't installed."
    );
  });

  it('gets past the cache lookup with XDG_CACHE_HOME when there is no home directory', () => {
    const install = buildInstall();
    // Only the test-only download switch (__VERCEL_NATIVE_DOWNLOAD=0) stops
    // it, as a missing package.
    const error = errorOn(
      install,
      { ...noCacheEnv, XDG_CACHE_HOME: join(install.root, 'cache') },
      noHome
    );
    expect(error.message).toBe(
      "Couldn't start Vercel CLI. @vercel/vc-native-win32-x64 isn't installed."
    );
  });

  it('runs the native binary for an opted-out user', () => {
    const install = buildInstall({ fullCLI: true });
    addPackage(install, '@vercel/vc-native-win32-x64', {
      'bin/vercel.exe': nativeBody,
    });
    const result = runOn(install, win32, telemetryArgs, {
      ...telemetryEnv,
      VERCEL_CLI_USE_NATIVE_BINARY: '0',
    });
    expect(result.status, result.stderr).toBe(7);
    expect(result.stdout.trim()).toBe('NATIVE_RAN');
    expect(result.stderr).toContain('no longer applies');
  });

  it("reports a binary that can't start", () => {
    const install = buildInstall({ fullCLI: true });
    addPackage(install, '@vercel/vc-native-win32-x64', {
      'bin/vercel.exe': nativeBody,
    });
    chmodSync(nativeExe(install), 0o644);
    expect(errorOn(install)).toMatchObject({
      reason: 'spawn_failed',
      message: "Couldn't start the Vercel CLI binary (EACCES).",
      // The launcher reports the binary by its real path: on macOS the temp
      // directory is under /var, a symlink to /private/var.
      data: { code: 'EACCES', binary: realpathSync(nativeExe(install)) },
    });
  });

  it.each([
    'EPERM',
    'EFTYPE',
    'UNKNOWN',
  ])('reports Windows refusing to start the binary (%s)', code => {
    const install = buildInstall({ fullCLI: true });
    addPackage(install, '@vercel/vc-native-win32-x64', {
      'bin/vercel.exe': nativeBody,
    });
    expect(errorOn(install, {}, failNativeSpawn(code))).toMatchObject({
      reason: 'spawn_failed',
      message: `Couldn't start the Vercel CLI binary (${code}).`,
    });
  });
});

// Installs without a node_modules folder above the launcher, such as Deno's,
// run the native binary like any other: the launcher resolves its package the
// way Node does, at its own version only, and downloads it otherwise. NODE_PATH
// stands in for that resolution here: it finds packages there, and the
// node_modules walk doesn't. Yarn Plug'n'Play paths keep a node_modules
// segment, and its zip archives can't hold a runnable binary.
describe.runIf(hostHasNative)('dist/vc.js without node_modules', () => {
  const nativePackage = `@vercel/vc-native-${hostTarget}`;

  function runWithoutNodeModules({
    nativeVersion = cliVersion,
    cliSupport = true,
    // Where the launcher is, under the temporary root.
    launcherDir = join('app', 'dist'),
    pnp = false,
    strayNativeVersion,
  }: {
    /** The resolvable native package's version, or null for none. */
    nativeVersion?: string | null;
    /** A native package in a node_modules folder above the launcher. */
    strayNativeVersion?: string;
    /** Whether @vercel/cli-support is resolvable too. */
    cliSupport?: boolean;
    launcherDir?: string;
    pnp?: boolean;
  }) {
    const root = mkdtempSync(join(tmpdir(), 'vc-no-node-modules-'));
    tempDirs.push(root);
    const dist = join(root, launcherDir);
    mkdirSync(dist, { recursive: true });
    writeFileSync(
      join(dist, '..', 'package.json'),
      JSON.stringify({ name: 'vercel', version: cliVersion })
    );
    for (const name of readdirSync(launcherDistDir)) {
      copyFileSync(join(launcherDistDir, name), join(dist, name));
    }
    const resolvable = join(root, 'resolvable');
    if (cliSupport) {
      const dir = join(resolvable, '@vercel', 'cli-support');
      mkdirSync(join(dir, 'dist'), { recursive: true });
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ name: '@vercel/cli-support', version: cliVersion })
      );
      writeFileSync(
        join(dir, 'dist', 'vc.js'),
        "process.stderr.write('CLI_SUPPORT_RAN\\n');\n"
      );
    }
    const writeNative = (dir: string, version: string, body: string) => {
      mkdirSync(join(dir, 'bin'), { recursive: true });
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ name: nativePackage, version })
      );
      writeFileSync(join(dir, 'bin', binName), body);
      chmodSync(join(dir, 'bin', binName), 0o755);
    };
    if (nativeVersion) {
      writeNative(join(resolvable, nativePackage), nativeVersion, nativeBody);
    }
    if (strayNativeVersion) {
      writeNative(
        join(root, 'node_modules', nativePackage),
        strayNativeVersion,
        '#!/bin/sh\necho STRAY_RAN\nexit 9\n'
      );
    }
    // What the PnP runtime sets in every process it loads into.
    const preload = join(root, 'pnp.cjs');
    writeFileSync(
      preload,
      "Object.defineProperty(process.versions, 'pnp', { value: '3' });\n"
    );
    // Deno resolves from its own npm graph, never from node_modules folders
    // above the install. Node's resolution checks those before NODE_PATH, so
    // a stray one needs this stand-in: the install's own package, the way
    // Deno resolves it.
    const denoResolve = join(root, 'deno-resolve.cjs');
    writeFileSync(
      denoResolve,
      `const Module = require('node:module');
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === ${JSON.stringify(`${nativePackage}/package.json`)}) {
    return ${JSON.stringify(join(resolvable, nativePackage, 'package.json'))};
  }
  return resolve.call(this, request, ...rest);
};
`
    );
    return spawnSync(
      process.execPath,
      [
        ...(pnp ? ['--require', preload] : []),
        ...(strayNativeVersion ? ['--require', denoResolve] : []),
        join(dist, 'vc.js'),
        'whoami',
      ],
      {
        cwd: root,
        encoding: 'utf8',
        env: { ...cleanEnv(root), NODE_PATH: resolvable },
      }
    );
  }

  it('runs the native package, resolved the way Node does', () => {
    const result = runWithoutNodeModules({});
    expect(result.status, result.stderr).toBe(7);
    expect(result.stdout.trim()).toBe('NATIVE_RAN');
    expect(result.stderr).not.toContain('CLI_SUPPORT_RAN');
  });

  // A stray parent node_modules with another version doesn't hide the
  // install's own package, resolved the way the install's runtime does.
  it('looks past another version in a parent node_modules', () => {
    const result = runWithoutNodeModules({ strayNativeVersion: '1.0.0' });
    expect(result.status, result.stderr).toBe(7);
    expect(result.stdout.trim()).toBe('NATIVE_RAN');
  });

  // Without one, it downloads the binary (disabled in these tests) and never
  // runs @vercel/cli-support, even where it's resolvable.
  it.each([
    ['none', null],
    ['another version', '1.0.0'],
  ])('downloads with %s of the native package', (_, nativeVersion) => {
    const result = runWithoutNodeModules({ nativeVersion });
    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain('NATIVE_RAN');
    expect(result.stderr).not.toContain('CLI_SUPPORT_RAN');
    expect(result.stderr).toContain(`${nativePackage} isn't installed.`);
  });

  // Yarn's cache and unplugged folders keep a node_modules segment.
  const pnpLauncherDir = join(
    '.yarn',
    'cache',
    'vercel-npm-65.0.0-0000000000.zip',
    'node_modules',
    'vercel',
    'dist'
  );

  // Its packages are zip archives, which a binary can't run from, so the
  // launcher downloads it instead. @vercel/cli-support's `os` allowlist leaves
  // out this OS, so there's no JS CLI either.
  it('downloads the binary under Yarn PnP instead of resolving it', () => {
    const result = runWithoutNodeModules({
      launcherDir: pnpLauncherDir,
      pnp: true,
    });
    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain('NATIVE_RAN');
    expect(result.stderr).not.toContain('CLI_SUPPORT_RAN');
    expect(result.stderr).toContain(`${nativePackage} isn't installed.`);
  });

  it('never resolves packages beyond node_modules otherwise', () => {
    const result = runWithoutNodeModules({ launcherDir: pnpLauncherDir });
    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain('NATIVE_RAN');
    expect(result.stderr).not.toContain('CLI_SUPPORT_RAN');
  });
});

describe.runIf(process.platform !== 'win32')(
  'dist/vc.js on a platform without a native binary',
  () => {
    const freebsd = { platform: 'freebsd', arch: 'x64' };

    it('runs @vercel/cli-support', () => {
      const install = buildInstall();
      const result = runOn(install, freebsd, ['whoami']);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toContain('JS_CLI_RAN');
    });

    it('reports @vercel/cli-support as the package this platform maps to', () => {
      const install = buildInstall({ fullCLI: true });
      const result = runOn(install, freebsd, telemetryArgs, telemetryEnv);
      expect(result.status, result.stderr).toBe(0);
      expect(launchEvents(result.stderr)).toEqual(['launcher:cli-support']);
    });

    // Like a native package: one hoisted for another vercel counts as missing.
    it('ignores @vercel/cli-support at another version', () => {
      const install = buildInstall();
      writeFileSync(
        join(
          install.root,
          'node_modules',
          '@vercel',
          'cli-support',
          'package.json'
        ),
        JSON.stringify({ name: '@vercel/cli-support', version: '1.0.0' })
      );
      const result = runOn(install, freebsd, ['whoami']);
      expect(result.status).toBe(1);
      expect(result.stderr).not.toContain('JS_CLI_RAN');
      expect(result.stderr).toContain(
        "✗ Couldn't start Vercel CLI. @vercel/cli-support isn't installed."
      );
    });

    it('names @vercel/cli-support when it is not installed', () => {
      const install = buildInstall({ jsCli: false });
      const result = runOn(install, freebsd, ['whoami']);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        "✗ Couldn't start Vercel CLI. @vercel/cli-support isn't installed."
      );
      expect(result.stderr).toContain('without omitting optional dependencies');
    });
  }
);

// macOS, Linux and Windows on a CPU without a native binary: npm doesn't
// install @vercel/cli-support there either (its `os` field leaves those
// operating systems out), so there is nothing to run.
describe.runIf(process.platform !== 'win32')(
  'dist/vc.js on a CPU without a native binary',
  () => {
    it.each([
      'linux-ia32',
      'linux-arm',
      'linux-s390x',
      'win32-ia32',
    ])('says %s is unsupported', platform => {
      const [os, arch] = platform.split('-');
      const install = buildInstall({ jsCli: false });
      const human = runOn(install, { platform: os, arch }, ['whoami']);
      expect(human.status).toBe(1);
      expect(human.stderr).toContain(
        `✗ Can't run Vercel CLI on ${platform}. There's no native binary for it.`
      );
      expect(human.stderr).toContain(
        '  Supported       macOS, Linux and Windows on x64 and arm64'
      );
      expect(human.stderr).not.toContain('will be removed');

      const json = runOn(install, { platform: os, arch }, ['whoami', '--json']);
      expect(json.status).toBe(1);
      expect(JSON.parse(json.stderr.trim())).toMatchObject({
        status: 'error',
        reason: 'platform_unsupported',
        data: { platform },
      });
    });

    // Only a forced install (such as npm's --force) puts it there.
    it('runs @vercel/cli-support where it was installed anyway, without warnings', () => {
      const install = buildInstall({ fullCLI: true, config: {} });
      const result = runOn(
        install,
        { platform: 'linux', arch: 'ia32' },
        telemetryArgs,
        telemetryEnv
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).not.toContain('will be removed');
      expect(result.stderr).not.toContain('Node.js is running this command');
      expect(launchEvents(result.stderr)).toEqual(['launcher:cli-support']);
    });
  }
);

describe.runIf(hostHasNative)(
  'dist/vc.js downloads a missing native binary',
  () => {
    const servers: Server[] = [];
    afterEach(() => {
      for (const server of servers.splice(0)) server.close();
    });

    // Starts like a real binary for the launcher's `--version` check.
    const downloadedBody = `#!/bin/sh\nif [ "$1" = "--version" ]; then echo ${cliVersion}; exit 0; fi\necho "NATIVE_RAN $__VERCEL_CLI_NATIVE_SOURCE"\nexit 7\n`;
    const packageName = `@vercel/vc-native-${hostTarget}`;

    async function startRegistry(
      opts: {
        body?: string;
        integrity?: string;
        metadataStatus?: number;
        /** Never answer the metadata request. */
        metadataHangs?: boolean;
        /**
         * Send the tarball's headers and this many bytes, then either stop
         * (`stall`) or keep sending a byte every 50 ms (`trickle`).
         */
        tarball?: { bytes: number; after: 'stall' | 'trickle' };
        /** Fail the first tarball request: reset the connection, or HTTP 503. */
        failTarballOnce?: 'reset' | 503;
      } = {}
    ) {
      const pkgRoot = mkdtempSync(join(tmpdir(), 'vc-native-pkg-'));
      tempDirs.push(pkgRoot);
      const binPath = join(pkgRoot, 'package', 'bin', 'vercel');
      mkdirSync(dirname(binPath), { recursive: true });
      writeFileSync(binPath, opts.body ?? downloadedBody);
      chmodSync(binPath, 0o755);
      writeFileSync(
        join(pkgRoot, 'package', 'package.json'),
        JSON.stringify({ name: packageName, version: cliVersion })
      );
      const tarballPath = join(pkgRoot, 'native.tgz');
      const packed = spawnSync(
        'tar',
        ['-czf', tarballPath, '-C', pkgRoot, 'package'],
        // Keep macOS from adding AppleDouble entries.
        { env: { ...process.env, COPYFILE_DISABLE: '1' } }
      );
      expect(packed.status, String(packed.stderr)).toBe(0);
      const tarball = new Uint8Array(readFileSync(tarballPath));
      const integrity =
        opts.integrity ??
        `sha512-${createHash('sha512').update(tarball).digest('base64')}`;

      const hits: string[] = [];
      let url = '';
      let tarballFailures = opts.failTarballOnce ? 1 : 0;
      const server = createServer((req, res) => {
        hits.push(req.url ?? '');
        if (req.url === `/${packageName.replace('/', '%2f')}/${cliVersion}`) {
          if (opts.metadataHangs) return;
          res.statusCode = opts.metadataStatus ?? 200;
          res.setHeader('content-type', 'application/json');
          res.end(
            JSON.stringify({
              name: packageName,
              version: cliVersion,
              dist: { tarball: `${url}/native.tgz`, integrity },
            })
          );
        } else if (req.url === '/native.tgz' && tarballFailures > 0) {
          tarballFailures--;
          if (opts.failTarballOnce === 'reset') {
            req.socket.destroy();
          } else {
            res.statusCode = 503;
            res.end();
          }
        } else if (req.url === '/native.tgz' && opts.tarball) {
          const { bytes, after } = opts.tarball;
          res.setHeader('content-length', String(tarball.length));
          res.write(tarball.subarray(0, bytes));
          if (after === 'trickle') {
            let sent = bytes;
            const timer = setInterval(() => {
              if (res.destroyed || sent >= tarball.length - 1) {
                clearInterval(timer);
                return;
              }
              res.write(tarball.subarray(sent, sent + 1));
              sent++;
            }, 50);
            res.on('close', () => clearInterval(timer));
          }
        } else if (req.url === '/native.tgz') {
          res.end(tarball);
        } else {
          res.statusCode = 404;
          res.end();
        }
      });
      servers.push(server);
      await new Promise<void>(resolve =>
        server.listen(0, '127.0.0.1', () => resolve())
      );
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      return {
        hits,
        env: {
          __VERCEL_NATIVE_DOWNLOAD: '',
          __VERCEL_NATIVE_DOWNLOAD_REGISTRY: url,
        },
      };
    }

    // The XDG cache directory, or the macOS default under the test's HOME.
    function cachedBinary(root: string) {
      const relative = ['com.vercel.cli', 'native', cliVersion, hostTarget];
      return [
        join(root, 'cache', ...relative),
        join(root, 'home', 'Library', 'Caches', ...relative),
      ]
        .map(dir => join(dir, 'vercel'))
        .find(existsSync);
    }

    it('downloads it once, checks it, and runs it from the cache', async () => {
      const registry = await startRegistry();
      const install = buildInstall({ fullCLI: true });

      const first = await install.runAsync(['whoami'], registry.env);
      expect(first.status, first.stderr).toBe(7);
      expect(first.stdout.trim()).toBe('NATIVE_RAN download');
      expect(first.stderr).toContain(
        `Downloading the Vercel CLI binary for ${hostTarget}…`
      );
      expect(registry.hits).toHaveLength(2);
      const binary = cachedBinary(install.root);
      expect(binary).toBeDefined();
      // Temporary files are gone, and nothing was written into node_modules.
      expect(readdirSync(dirname(binary!))).toEqual(['vercel']);
      expect(existsSync(join(install.root, 'node_modules', packageName))).toBe(
        false
      );

      const second = await install.runAsync(['whoami'], registry.env);
      expect(second.status).toBe(7);
      expect(second.stdout.trim()).toBe('NATIVE_RAN cache');
      expect(second.stderr).toBe('');
      expect(registry.hits).toHaveLength(2);
    });

    it('keeps stderr quiet with --json', async () => {
      const registry = await startRegistry();
      const install = buildInstall({ fullCLI: true });
      const result = await install.runAsync(['whoami', '--json'], registry.env);
      expect(result.status).toBe(7);
      expect(result.stdout.trim()).toBe('NATIVE_RAN download');
      expect(result.stderr).toBe('');
    });

    // `--json` makes the failure a single JSON error document on stderr.
    async function downloadError(
      install: ReturnType<typeof buildInstall>,
      env: Record<string, string>
    ) {
      const result = await install.runAsync(['whoami', '--json'], env);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).not.toContain('JS_CLI_RAN');
      const lines = result.stderr.trim().split('\n');
      expect(lines).toHaveLength(1);
      return JSON.parse(lines[0]) as {
        reason: string;
        message: string;
        data: Record<string, string>;
      };
    }

    it.each([
      // The last column: whether it holds off the next download for a day.
      [
        'the checksum does not match',
        { integrity: `sha512-${Buffer.alloc(64).toString('base64')}` },
        'checksum mismatch',
        false,
      ],
      [
        'the binary cannot start',
        { body: '#!/bin/sh\nexit 1\n' },
        "the binary didn't start",
        true,
      ],
      [
        'the binary is killed on start',
        { body: '#!/bin/sh\nkill -9 $$\n' },
        "the binary didn't start",
        true,
      ],
      [
        'the binary is a different version',
        { body: '#!/bin/sh\necho 0.0.1\n' },
        'the binary is a different version',
        true,
      ],
      [
        'the registry has no such version',
        { metadataStatus: 404 },
        'HTTP 404',
        false,
      ],
    ])('reports an error when %s, without running the JS CLI', async (_, opts, detail, heldOff) => {
      const registry = await startRegistry(opts);
      const install = buildInstall({ fullCLI: true });
      expect(await downloadError(install, registry.env)).toEqual({
        status: 'error',
        reason: 'native_binary_unavailable',
        message: `Couldn't install the Vercel CLI binary for ${hostTarget}.`,
        next: [
          {
            command: `npm i -g vercel@${cliVersion}`,
            argv: ['npm', 'i', '-g', `vercel@${cliVersion}`],
            when: 'Reinstall vercel with the package manager that installed it, without omitting optional dependencies',
          },
          // The last release that runs the JS CLI instead, then feedback
          // about this machine.
          {
            command: `npm i -g vercel@${LAST_JS_FALLBACK_VERSION}`,
            argv: ['npm', 'i', '-g', `vercel@${LAST_JS_FALLBACK_VERSION}`],
            when: `Only if the steps above don't fix it, install vercel ${LAST_JS_FALLBACK_VERSION}, the last release that runs the JavaScript CLI when the native binary can't`,
          },
          expect.objectContaining({
            argv: [
              'vercel',
              'feedback',
              `Couldn't install the Vercel CLI binary for ${hostTarget}.`,
              '--field',
              'type=bug',
              '--field',
              `platform=${hostTarget}`,
              '--field',
              `version=${cliVersion}`,
              '--field',
              'reason=download_failed',
            ],
          }),
        ],
        data: {
          package: `@vercel/vc-native-${hostTarget}`,
          version: cliVersion,
          detail,
          ...(heldOff && {
            marker: expect.stringMatching(/\.binary-failed$/),
            nextDownloadAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
          }),
        },
      });
      expect(cachedBinary(install.root)).toBeUndefined();
    });

    it.each([
      [
        'the metadata request never answers',
        { metadataHangs: true },
        'metadata=300,retry-delay=10',
        // No answer at all reads as unreachable, not slow.
        "Couldn't reach registry.npmjs.org to download the Vercel CLI binary.",
        'timed out',
      ],
      [
        'the tarball stops arriving',
        { tarball: { bytes: 1, after: 'stall' as const } },
        'stall=300',
        'Downloading the Vercel CLI binary from registry.npmjs.org timed out.',
        'timed out',
      ],
      [
        'the tarball arrives too slowly',
        { tarball: { bytes: 0, after: 'trickle' as const } },
        'total=600,stall=5000',
        'Downloading the Vercel CLI binary from registry.npmjs.org timed out.',
        'timed out',
      ],
      [
        'the binary takes too long to start',
        // Shell built-ins only: the test PATH is empty.
        { body: '#!/bin/sh\nwhile :; do :; done\n' },
        'start=300',
        `Couldn't install the Vercel CLI binary for ${hostTarget}.`,
        "the binary didn't start within 0.3 seconds",
      ],
    ])('reports an error when %s', async (_, opts, limits, message, detail) => {
      const registry = await startRegistry(opts);
      const install = buildInstall({ fullCLI: true });
      const error = await downloadError(install, {
        ...registry.env,
        __VERCEL_NATIVE_DOWNLOAD_LIMITS_MS: limits,
      });
      expect(error.message).toBe(message);
      expect(error.data.detail).toBe(detail);
    });

    // Every run tries again, so a network that drops packets would otherwise
    // pay for two timeouts on every command.
    it("doesn't retry a timeout", async () => {
      const registry = await startRegistry({ metadataHangs: true });
      const install = buildInstall({ fullCLI: true });
      await downloadError(install, {
        ...registry.env,
        __VERCEL_NATIVE_DOWNLOAD_LIMITS_MS: 'metadata=300,retry-delay=10',
      });
      expect(registry.hits.filter(hit => hit !== '/native.tgz')).toHaveLength(
        1
      );
    });

    it.each([
      [
        '403 Forbidden',
        'Allow access to registry.npmjs.org, directly or through HTTPS_PROXY, then run the command again.',
      ],
      [
        '407 Proxy Authentication Required',
        "Add the proxy's credentials to HTTPS_PROXY, then run the command again.",
      ],
    ])('names the registry when a proxy answers %s', async (status, fix) => {
      const registry = await startRegistry();
      // A sandbox's domain allowlist (403), or a corporate proxy that wants
      // credentials (407).
      const proxy = createServer();
      proxy.on('connect', (_req, socket) => {
        socket.end(`HTTP/1.1 ${status}\r\n\r\n`);
      });
      servers.push(proxy);
      await new Promise<void>(resolve =>
        proxy.listen(0, '127.0.0.1', () => resolve())
      );
      const proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
      const install = buildInstall({ fullCLI: true });
      const result = await install.runAsync(['whoami'], {
        ...registry.env,
        HTTP_PROXY: proxyUrl,
        HTTPS_PROXY: proxyUrl,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        [
          "✗ Couldn't reach registry.npmjs.org to download the Vercel CLI binary.",
          `  Cause           proxy returned HTTP ${status.slice(0, 3)}`,
        ].join('\n')
      );
      expect(result.stderr).toContain(fix);
      expect(result.stderr).not.toContain('Node.js is running this command');
      expect(registry.hits).toEqual([]);
    });

    it.each([
      // undici reports a connection the server closed as UND_ERR_SOCKET.
      ['a closed connection', 'reset' as const, 'UND_ERR_SOCKET'],
      ['an HTTP 503', 503 as const, 'HTTP 503'],
    ])('retries once after %s, and passes the attempts to the binary', async (_, failure, detail) => {
      const registry = await startRegistry({
        failTarballOnce: failure,
        body: `#!/bin/sh\nif [ "$1" = "--version" ]; then echo ${cliVersion}; exit 0; fi\necho "NATIVE_RAN $__VERCEL_CLI_NATIVE_SOURCE $__VERCEL_CLI_NATIVE_DOWNLOAD_ATTEMPTS"\nexit 7\n`,
      });
      const install = buildInstall({ fullCLI: true });
      const result = await install.runAsync(['whoami'], {
        ...registry.env,
        __VERCEL_NATIVE_DOWNLOAD_LIMITS_MS: 'retry-delay=10',
      });
      expect(result.stderr).toContain(
        `Couldn't download the Vercel CLI binary (${detail}). Trying again…`
      );
      expect(result.stdout.trim()).toBe('NATIVE_RAN download 2');
      expect(result.status).toBe(7);
      expect(registry.hits.filter(hit => hit === '/native.tgz')).toHaveLength(
        2
      );
    });

    it('tries again on every run, without waiting', async () => {
      const registry = await startRegistry({ metadataStatus: 404 });
      const install = buildInstall({ fullCLI: true });
      const first = await install.runAsync(['whoami'], registry.env);
      expect(first.status).toBe(1);
      expect(first.stdout).toBe('');
      expect(first.stderr).toContain(
        [
          `✗ Couldn't install the Vercel CLI binary for ${hostTarget}.`,
          '  Cause           HTTP 404',
          `  Package         @vercel/vc-native-${hostTarget}@${cliVersion}`,
        ].join('\n')
      );
      expect(first.stderr).toContain(`    npm i -g vercel@${cliVersion}`);
      expect(first.stderr).not.toContain('Node.js is running this command');

      const hits = registry.hits.length;
      const second = await install.runAsync(['whoami'], registry.env);
      expect(second.status).toBe(1);
      expect(registry.hits.length).toBeGreaterThan(hits);
      // No marker to wait on.
      const cacheDir = join(
        install.root,
        'cache',
        'com.vercel.cli',
        'native',
        cliVersion,
        hostTarget
      );
      expect(existsSync(join(cacheDir, 'download-failed'))).toBe(false);
    });

    it('downloads its own version when another version is hoisted', async () => {
      const registry = await startRegistry();
      const install = buildInstall({ fullCLI: true });
      // A platform package for another `vercel` in the same tree.
      addPackage(install, packageName, { 'bin/vercel': nativeBody });
      writeFileSync(
        join(install.root, 'node_modules', packageName, 'package.json'),
        JSON.stringify({ name: packageName, version: '0.0.1' })
      );
      const result = await install.runAsync(['whoami'], registry.env);
      expect(result.status, result.stderr).toBe(7);
      expect(result.stdout.trim()).toBe('NATIVE_RAN download');
    });

    it("names the cache directory when it isn't writable, without trying", async () => {
      const registry = await startRegistry();
      const install = buildInstall({ fullCLI: true });
      // A file where the cache directory should go makes mkdir fail.
      const notADirectory = join(install.root, 'cache-file');
      writeFileSync(notADirectory, '');
      const result = await install.runAsync(['whoami'], {
        ...registry.env,
        XDG_CACHE_HOME: notADirectory,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        `✗ Couldn't download the Vercel CLI binary for ${hostTarget}. The cache directory isn't writable.`
      );
      expect(result.stderr).toContain(`Cache           ${notADirectory}`);
      expect(result.stderr).toContain('    export XDG_CACHE_HOME=<DIRECTORY>');
      expect(result.stderr).not.toContain('Downloading');
      expect(registry.hits).toEqual([]);
    });

    it('removes temporary files left by a killed download', async () => {
      const registry = await startRegistry();
      const install = buildInstall({ fullCLI: true });
      const cacheDir = join(
        install.root,
        'cache',
        'com.vercel.cli',
        'native',
        cliVersion,
        hostTarget
      );
      mkdirSync(join(cacheDir, '.extract-old', 'package'), { recursive: true });
      writeFileSync(join(cacheDir, '.download-old.tgz'), 'partial');
      writeFileSync(join(cacheDir, '.download-running.tgz'), 'partial');
      const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
      utimesSync(join(cacheDir, '.extract-old'), hourAgo, hourAgo);
      utimesSync(join(cacheDir, '.download-old.tgz'), hourAgo, hourAgo);

      const result = await install.runAsync(['whoami'], registry.env);
      expect(result.status, result.stderr).toBe(7);
      // A recent file may belong to a download that is still running.
      expect(readdirSync(cacheDir).sort()).toEqual([
        '.download-running.tgz',
        'vercel',
      ]);
    });

    it('downloads for --version like any other command', async () => {
      const registry = await startRegistry();
      const install = buildInstall({ fullCLI: true });
      const result = await install.runAsync(['--version'], registry.env);
      expect(result.status, result.stderr).toBe(0);
      // The test binary answers --version like the real one.
      expect(result.stdout.trim()).toBe(cliVersion);
      expect(result.stderr).toContain('Downloading the Vercel CLI binary');
      expect(registry.hits).toHaveLength(2);
    });

    function binaryFailedMarker(root: string) {
      const found = readdirSync(root, {
        recursive: true,
        encoding: 'utf8',
      }).find(path => path.endsWith('.binary-failed'));
      return found && join(root, found);
    }

    // A binary that downloaded but can't run here would fail the same way on
    // every download, so the launcher reports it again for a day.
    it("holds off downloading a binary that can't start for a day", async () => {
      const registry = await startRegistry({ body: '#!/bin/sh\nexit 1\n' });
      const install = buildInstall({ fullCLI: true });

      const first = await install.runAsync(['whoami'], registry.env);
      expect(first.status).toBe(1);
      expect(first.stderr).toContain("the binary didn't start");
      expect(registry.hits).toHaveLength(2);
      const marker = binaryFailedMarker(install.root);
      expect(marker).toBeDefined();
      const until = `, or now after deleting ${marker}`;
      expect(first.stderr).toMatch(
        /Next download {3}not before \d{4}-\d\d-\d\dT/
      );
      expect(first.stderr).toContain(until);

      const second = await install.runAsync(['whoami'], registry.env);
      expect(second.status).toBe(1);
      expect(second.stderr).toContain("the binary didn't start");
      expect(second.stderr).toMatch(
        /Next download {3}held off until \d{4}-\d\d-\d\dT/
      );
      expect(second.stderr).toContain(until);
      expect(second.stderr).not.toContain('Downloading the Vercel CLI binary');
      expect(registry.hits).toHaveLength(2);

      // Agents see it in --json too.
      const json = await downloadError(install, registry.env);
      expect(json.data).toMatchObject({
        marker,
        heldOff: 'true',
        nextDownloadAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      });
      expect(registry.hits).toHaveLength(2);

      const dayAgo = new Date(Date.now() - 25 * 60 * 60 * 1000);
      utimesSync(marker!, dayAgo, dayAgo);
      const third = await install.runAsync(['whoami'], registry.env);
      expect(third.status).toBe(1);
      expect(registry.hits).toHaveLength(4);
    });

    // A binary that doesn't answer within the start limit may have been held
    // up by a security scan of the new file: that passes, so no marker.
    it('tries again on the next run after a start timeout', async () => {
      const registry = await startRegistry({
        body: '#!/bin/sh\nwhile :; do :; done\n',
      });
      const install = buildInstall({ fullCLI: true });
      const env = {
        ...registry.env,
        __VERCEL_NATIVE_DOWNLOAD_LIMITS_MS: 'start=300',
      };
      const first = await downloadError(install, env);
      expect(first.data.detail).toBe(
        "the binary didn't start within 0.3 seconds"
      );
      expect(first.data.marker).toBeUndefined();
      expect(binaryFailedMarker(install.root)).toBeUndefined();
      const hits = registry.hits.length;
      await downloadError(install, env);
      expect(registry.hits.length).toBeGreaterThan(hits);
    });

    it('tries again on every run after a network failure', async () => {
      const registry = await startRegistry({ metadataStatus: 503 });
      const install = buildInstall({ fullCLI: true });
      await install.runAsync(['whoami'], registry.env);
      const hits = registry.hits.length;
      expect(hits).toBeGreaterThan(0);
      const second = await install.runAsync(['whoami'], registry.env);
      expect(second.status).toBe(1);
      expect(registry.hits.length).toBeGreaterThan(hits);
      expect(binaryFailedMarker(install.root)).toBeUndefined();
    });

    // Like this repository: packages/cli outside any node_modules folder, in a
    // pnpm workspace with packages/cli-support beside it.
    async function runCheckout(
      registryEnv: Record<string, string>,
      {
        workspace = true,
        built = true,
      }: { workspace?: boolean; built?: boolean } = {}
    ) {
      const root = mkdtempSync(join(tmpdir(), 'vc-checkout-'));
      tempDirs.push(root);
      if (workspace) {
        writeFileSync(
          join(root, 'pnpm-workspace.yaml'),
          "packages:\n  - 'packages/*'\n"
        );
      }
      const checkout = join(root, 'packages', 'cli');
      mkdirSync(join(checkout, 'dist'), { recursive: true });
      writeFileSync(
        join(checkout, 'package.json'),
        JSON.stringify({ name: 'vercel', version: cliVersion })
      );
      for (const name of readdirSync(launcherDistDir)) {
        copyFileSync(join(launcherDistDir, name), join(checkout, 'dist', name));
      }
      const cliSupport = join(root, 'packages', 'cli-support');
      mkdirSync(cliSupport, { recursive: true });
      writeFileSync(
        join(cliSupport, 'package.json'),
        JSON.stringify({ name: '@vercel/cli-support', version: cliVersion })
      );
      if (built) symlinkSync(distDir, join(cliSupport, 'dist'), 'junction');
      return new Promise<{
        status: number | null;
        stdout: string;
        stderr: string;
      }>((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [join(checkout, 'dist', 'vc.js'), ...telemetryArgs],
          {
            cwd: root,
            env: { ...cleanEnv(root), ...registryEnv, ...telemetryEnv },
          }
        );
        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8').on('data', data => (stdout += data));
        child.stderr.setEncoding('utf8').on('data', data => (stderr += data));
        child.on('error', reject);
        child.on('close', status => resolve({ status, stdout, stderr }));
      });
    }

    it('never downloads for a repository checkout', async () => {
      const registry = await startRegistry();
      const result = await runCheckout(registry.env);
      expect(result.status, result.stderr).toBe(0);
      expect(launchEvents(result.stderr)).toEqual([
        'launcher:cli-support',
        `launcher_target:${hostTarget}`,
        'launcher_fallback:not_in_node_modules',
      ]);
      // A checkout runs the JS CLI on purpose; nothing to warn about.
      expect(result.stderr).not.toContain('Node.js is running this command');
      expect(registry.hits).toEqual([]);
    });

    it('says to build the JS CLI in a checkout without it', async () => {
      const registry = await startRegistry();
      const result = await runCheckout(registry.env, { built: false });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        "Couldn't start Vercel CLI. This repository's @vercel/cli-support isn't built."
      );
      expect(registry.hits).toEqual([]);
    });

    // Outside a pnpm workspace it's an install like any other, such as
    // Deno's, whose folders have no node_modules segment.
    it('downloads for a lookalike packages/cli outside a workspace', async () => {
      const registry = await startRegistry();
      const result = await runCheckout(registry.env, { workspace: false });
      expect(result.status, result.stderr).toBe(7);
      expect(result.stdout.trim()).toBe('NATIVE_RAN download');
      expect(registry.hits).toHaveLength(2);
    });

    it('downloads the binary for an opted-out user', async () => {
      const registry = await startRegistry();
      const install = buildInstall({ fullCLI: true });
      const result = await install.runAsync(['whoami'], {
        ...registry.env,
        VERCEL_CLI_USE_NATIVE_BINARY: '0',
      });
      expect(result.status, result.stderr).toBe(7);
      expect(result.stdout.trim()).toBe('NATIVE_RAN download');
      expect(result.stderr).toContain('no longer applies');
      expect(registry.hits).not.toEqual([]);
    });

    // vercel has no dependencies: the launcher bundles the cache path lookup
    // and the download.
    it('downloads and runs the binary with nothing else installed', async () => {
      const registry = await startRegistry();
      const install = buildInstall({ jsCli: false });
      expect(
        readdirSync(join(install.root, 'node_modules', '@vercel'))
      ).toEqual([]);
      const result = await install.runAsync(['whoami'], registry.env);
      expect(result.status, result.stderr).toBe(7);
      expect(result.stdout.trim()).toBe('NATIVE_RAN download');
      expect(cachedBinary(install.root)).toBeDefined();
    });

    it('runs a downloaded binary without warnings', async () => {
      const registry = await startRegistry();
      const result = await buildInstall({ fullCLI: true }).runAsync(
        ['whoami'],
        registry.env
      );
      expect(result.status, result.stderr).toBe(7);
      expect(result.stdout.trim()).toBe('NATIVE_RAN download');
      expect(result.stderr).not.toContain('!');
    });

    // Where the once-a-day opt-out warning keeps its stamp.
    describe('warning stamps', () => {
      const optOut = { VERCEL_CLI_USE_NATIVE_BINARY: '0' };

      it('warns once a day even before the config directory exists', () => {
        const install = buildInstall({ body: nativeBody });
        const first = install.run(['whoami'], optOut);
        expect(first.stderr).toContain('no longer applies');
        const second = install.run(['whoami'], optOut);
        expect(second.status).toBe(7);
        expect(second.stderr).not.toContain('no longer applies');
      });

      it('keeps the stamp in the cache directory when the config directory is unusable, never in the temp directory', () => {
        const install = buildInstall({ body: nativeBody });
        mkdirSync(dirname(install.configDir), { recursive: true });
        writeFileSync(install.configDir, '');
        const first = install.run(['whoami'], optOut);
        expect(first.stderr).toContain('no longer applies');
        const second = install.run(['whoami'], optOut);
        expect(second.stderr).not.toContain('no longer applies');
        expect(
          existsSync(
            join(
              install.root,
              'cache',
              'com.vercel.cli',
              '.native-opt-out-warned'
            )
          )
        ).toBe(true);
        // Node.js's compile cache may use the temp directory; the stamp never does.
        const tmp = join(install.root, 'tmp');
        const tmpFiles = existsSync(tmp)
          ? readdirSync(tmp, { recursive: true }).map(String)
          : [];
        expect(tmpFiles.filter(file => file.includes('warned'))).toEqual([]);
      });

      it('never warns with --json', () => {
        const install = buildInstall({ body: nativeBody });
        const result = install.run(['whoami', '--json'], optOut);
        expect(result.status).toBe(7);
        expect(result.stderr).not.toContain('no longer applies');
      });
    });
  }
);
