import {
  findPackageJson,
  traverseUpDirectories,
  type FindPackageJsonResult,
  type TraverseUpDirectoriesProps,
} from './find-package-json';
export {
  findPackageJson,
  walkParentDirs,
  traverseUpDirectories,
  type FindPackageJsonResult,
  type TraverseUpDirectoriesProps,
  type WalkParentDirsProps,
} from './find-package-json';
import assert from 'assert';
import fs from 'fs-extra';
import path from 'path';
import Sema from 'async-sema';
import spawn from 'cross-spawn';
import {
  coerce,
  intersects,
  SemVer,
  validRange,
  parse,
  satisfies,
  gte,
  minVersion,
} from 'semver';
import { SpawnOptions } from 'child_process';
import { deprecate } from 'util';
import debug from '../debug';
import { NowBuildError } from '../errors';
import { Meta, PackageJson, NodeVersion, Config, BunVersion } from '../types';
import {
  getSupportedNodeVersion,
  getLatestNodeVersion,
  getAvailableNodeVersions,
  getSupportedBunVersion,
  isBunVersion,
} from './node-version';
import { readConfigFile } from './read-config-file';
import { cloneEnv } from '../clone-env';
import { markBuildStep } from '../build-step';
import json5 from 'json5';
import yaml from 'js-yaml';
import minimatch from 'minimatch';

export const VERCEL_TURBO_SETUP_ACTIVE_ENV = 'VERCEL_TURBO_SETUP_ACTIVE';

export function isTurboSetupActive(
  env: { [x: string]: string | undefined } = process.env
): boolean {
  return env[VERCEL_TURBO_SETUP_ACTIVE_ENV] === '1';
}

const NO_OVERRIDE = {
  detectedLockfile: undefined,
  detectedPackageManager: undefined,
  path: undefined,
};

export type CliType = 'yarn' | 'npm' | 'pnpm' | 'bun' | 'vlt';

export interface ScanParentDirsResult extends FindPackageJsonResult {
  /**
   * "yarn", "npm", or "pnpm" depending on the presence of lockfiles.
   */
  cliType: CliType;
  /**
   * The file path of the lockfile (`yarn.lock`, `package-lock.json`, or `pnpm-lock.yaml`)
   * or `undefined` if not found.
   */
  lockfilePath?: string;
  /**
   * The `lockfileVersion` number from lockfile (`package-lock.json` or `pnpm-lock.yaml`),
   * or `undefined` if not found.
   */
  lockfileVersion?: number;
  /**
   * The contents of the `packageManager` field from `package.json` if found.
   * The value may come from a different `package.json` file than the one
   * specified by `packageJsonPath`, in the case of a monorepo.
   */
  packageJsonPackageManager?: string;
  /**
   * The contents of the `devEngines` field from `package.json` if found.
   * May come from a different `package.json` than `packageJsonPath` in a monorepo.
   */
  packageJsonDevEngines?: PackageJson.DevEngines;
  /**
   * Whether Turborepo supports the `COREPACK_HOME` environment variable.
   * `undefined` if not a Turborepo project.
   */
  turboSupportsCorepackHome?: boolean;
}

const KNOWN_PACKAGE_MANAGER_NAMES = new Set<CliType>([
  'npm',
  'pnpm',
  'yarn',
  'bun',
]);

/**
 * Resolves the `name` of the intended package manager from a `package.json`
 * `devEngines.packageManager` field. That field may be a single dependency
 * object or an array of them (npm allows an array of acceptable options).
 * Returns the first entry with a name recognized by Vercel, or `undefined`
 * if the field is absent or none of the entries have a recognized name.
 */
export function getPackageManagerNameFromDevEngines(
  devEnginesPackageManager: PackageJson.DevEngines['packageManager']
): CliType | undefined {
  if (!devEnginesPackageManager) {
    return undefined;
  }

  const candidates = Array.isArray(devEnginesPackageManager)
    ? devEnginesPackageManager
    : [devEnginesPackageManager];

  for (const candidate of candidates) {
    const name = candidate?.name;
    if (name && KNOWN_PACKAGE_MANAGER_NAMES.has(name as CliType)) {
      return name as CliType;
    }
  }

  return undefined;
}

export interface WalkParentDirsMultiProps
  extends Required<TraverseUpDirectoriesProps> {
  /**
   * The name of the file to search for, typically `package.json` or `Gemfile`.
   */
  filenames: string[];
}

export interface SpawnOptionsExtended extends SpawnOptions {
  /**
   * Pretty formatted command that is being spawned for logging purposes.
   */
  prettyCommand?: string;

  /**
   * Returns instead of throwing an error when the process exits with a
   * non-0 exit code. When relevant, the returned object will include
   * the error code, stdout and stderr.
   */
  ignoreNon0Exit?: boolean;

  /**
   * Writable stream to pipe stdout to (e.g., for prefixing output in multi-service mode).
   * When provided, stdio is automatically set to 'pipe'.
   */
  outputStream?: NodeJS.WritableStream;

  /**
   * Writable stream to pipe stderr to (e.g., for prefixing output in multi-service mode).
   * When provided, stdio is automatically set to 'pipe'.
   */
  errorStream?: NodeJS.WritableStream;
}

export interface NpmInstallOutput {
  /**
   * Writable stream for stdout (e.g., for prefixing output in multi-service mode)
   */
  stdout?: NodeJS.WritableStream;
  /**
   * Writable stream for stderr (e.g., for prefixing output in multi-service mode)
   */
  stderr?: NodeJS.WritableStream;
}

export function spawnAsync(
  command: string,
  args: string[],
  opts: SpawnOptionsExtended = {}
) {
  return new Promise<void>((resolve, reject) => {
    const stderrLogs: Buffer[] = [];
    const hasCustomStreams = opts.outputStream || opts.errorStream;

    if (hasCustomStreams) {
      opts = { ...opts, stdio: ['inherit', 'pipe', 'pipe'] };
    } else {
      opts = { stdio: 'inherit', ...opts };
    }

    const child = spawn(command, args, opts);

    if (hasCustomStreams) {
      if (child.stdout && opts.outputStream) {
        child.stdout.pipe(opts.outputStream);
      }
      if (child.stderr && opts.errorStream) {
        child.stderr.pipe(opts.errorStream);
      }
    } else if (opts.stdio === 'pipe' && child.stderr) {
      child.stderr.on('data', data => stderrLogs.push(data));
    }

    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === 0 || opts.ignoreNon0Exit) {
        return resolve();
      }

      const cmd = opts.prettyCommand
        ? `Command "${opts.prettyCommand}"`
        : 'Command';
      reject(
        new NowBuildError({
          code: `BUILD_UTILS_SPAWN_${code || signal}`,
          message:
            opts.stdio === 'inherit' || hasCustomStreams
              ? `${cmd} exited with ${code || signal}`
              : stderrLogs.map(line => line.toString()).join(''),
        })
      );
    });
  });
}

function getShellCommand(command: string): string {
  // pkg rewrites shell commands starting with `node` to invoke the CLI binary.
  // Leading whitespace preserves shell semantics while preventing that rewrite:
  // user scripts must run with the Node executable selected by their PATH.
  return process.env.VERCEL_VC_NATIVE === '1' ? ` ${command}` : command;
}

export function spawnCommand(command: string, options: SpawnOptions = {}) {
  const opts = { ...options, prettyCommand: command };
  const shellCommand = getShellCommand(command);
  if (process.platform === 'win32') {
    return spawn('cmd.exe', ['/C', shellCommand], opts);
  }

  return spawn('sh', ['-c', shellCommand], opts);
}

export async function execCommand(command: string, options: SpawnOptions = {}) {
  const opts = { ...options, prettyCommand: command };
  const shellCommand = getShellCommand(command);
  if (process.platform === 'win32') {
    await spawnAsync('cmd.exe', ['/C', shellCommand], opts);
  } else {
    await spawnAsync('sh', ['-c', shellCommand], opts);
  }

  return true;
}

async function readProjectRootInfo({
  start,
  base,
}: TraverseUpDirectoriesProps): Promise<
  | {
      packageJson: PackageJson;
      rootDir: string;
    }
  | undefined
> {
  let curRootPackageJsonPath: string | undefined;
  for (const dir of traverseUpDirectories({ start, base })) {
    const packageJsonPath = path.join(dir, 'package.json');
    if (await fs.pathExists(packageJsonPath)) {
      curRootPackageJsonPath = packageJsonPath;
    }
  }
  return curRootPackageJsonPath
    ? {
        packageJson: await fs.readJson(curRootPackageJsonPath),
        rootDir: path.dirname(curRootPackageJsonPath),
      }
    : undefined;
}

/**
 * @deprecated Use `getNodeBinPaths()` instead.
 */
export async function getNodeBinPath({
  cwd,
}: {
  cwd: string;
}): Promise<string> {
  const { lockfilePath } = await scanParentDirs(cwd);
  const dir = path.dirname(lockfilePath || cwd);
  return path.join(dir, 'node_modules', '.bin');
}

export function getNodeBinPaths({
  start,
  base,
}: TraverseUpDirectoriesProps): string[] {
  return Array.from(traverseUpDirectories({ start, base })).map(dir =>
    path.join(dir, 'node_modules/.bin')
  );
}

async function chmodPlusX(fsPath: string) {
  const s = await fs.stat(fsPath);
  const newMode = s.mode | 64 | 8 | 1;
  if (s.mode === newMode) return;
  const base8 = newMode.toString(8).slice(-3);
  await fs.chmod(fsPath, base8);
}

export async function runShellScript(
  fsPath: string,
  args: string[] = [],
  spawnOpts?: SpawnOptions
) {
  assert(path.isAbsolute(fsPath));
  const destPath = path.dirname(fsPath);
  await chmodPlusX(fsPath);
  const command = `./${path.basename(fsPath)}`;
  await spawnAsync(command, args, {
    ...spawnOpts,
    cwd: destPath,
    prettyCommand: command,
  });
  return true;
}

/**
 * @deprecated Don't use this function directly.
 *
 * Use getEnvForPackageManager() instead when within a builder.
 */
export function getSpawnOptions(
  meta: Meta,
  nodeVersion: NodeVersion
): SpawnOptions {
  const opts = {
    env: cloneEnv(process.env),
  };

  if (isBunVersion(nodeVersion) || isTurboSetupActive(opts.env)) {
    return opts;
  }

  if (!meta.isDev) {
    let found = false;
    const oldPath = opts.env.PATH || process.env.PATH || '';

    const pathSegments = oldPath.split(path.delimiter).map(segment => {
      if (/^\/node[0-9]+\/bin/.test(segment)) {
        found = true;
        return `/node${nodeVersion.major}/bin`;
      }
      return segment;
    });

    if (!found) {
      // If we didn't find & replace, prepend at beginning of PATH
      pathSegments.unshift(`/node${nodeVersion.major}/bin`);
    }

    opts.env.PATH = pathSegments.filter(Boolean).join(path.delimiter);
  }

  return opts;
}

export async function getNodeVersion(
  destPath: string,
  fallbackVersion = process.env.VERCEL_PROJECT_SETTINGS_NODE_VERSION,
  config: Config = {},
  meta: Meta = {},
  availableVersions = getAvailableNodeVersions()
): Promise<NodeVersion | BunVersion> {
  // All the different versions/sources to consider
  const { packageJson } = await findPackageJson(destPath, true);
  const packageJsonNodeVersion = packageJson?.engines?.node;
  const packageJsonBunVersion = packageJson?.engines?.bun;

  const latestNodeVersion = getLatestNodeVersion(availableVersions);

  // Determine the target runtime
  let targetRuntime: 'node' | 'bun';
  if (packageJsonNodeVersion && packageJsonBunVersion) {
    // If package.json specifies both Node and Bun
    if (config.bunVersion) {
      // if vercel.json specifies a bun version, use bun
      targetRuntime = 'bun';
      console.warn(
        `Warning detected "engines": { "node": ..., "bun": ... } in \`package.json\`. Since "bunVersion" is set in \`vercel.json\`, using "bun".`
      );
    } else {
      // otherwise default to node
      targetRuntime = 'node';
      console.warn(
        `Warning detected "engines": { "node": ..., "bun": ... } in \`package.json\`. Defaulting to "node".`
      );
    }
  } else if (packageJsonNodeVersion) {
    targetRuntime = 'node';
    if (config.bunVersion) {
      console.warn(
        `Warning detected "engines": { "node": ... } in \`package.json\` and "bunVersion" in \`vercel.json\`. \`package.json\` takes precedence, using "node".`
      );
    }
  } else if (packageJsonBunVersion || config.bunVersion) {
    targetRuntime = 'bun';
  } else {
    // If no target runtime is determined, fallback to the configured node version
    targetRuntime = 'node';
  }

  // For `vercel dev`, return the latest node or bun version
  if (meta.isDev) {
    if (targetRuntime === 'node') {
      // Use the system-installed version of `node` in PATH for `vercel dev`
      latestNodeVersion.runtime = 'nodejs';
      return latestNodeVersion;
    } else {
      // Hard coded for now...
      return getSupportedBunVersion('1.x');
    }
  }

  // Get the version for the target runtime
  if (targetRuntime === 'node') {
    const configuredNodeVersion = config.nodeVersion ?? fallbackVersion;

    const supportedNodeVersion = await getSupportedNodeVersion(
      packageJsonNodeVersion || configuredNodeVersion,
      !packageJsonNodeVersion,
      availableVersions
    );

    if (packageJson?.engines?.node) {
      const { node } = packageJson.engines;
      if (
        configuredNodeVersion &&
        !intersects(configuredNodeVersion, supportedNodeVersion.range)
      ) {
        console.warn(
          `Warning: Due to "engines": { "node": "${node}" } in your \`package.json\` file, the Node.js Version defined in your Project Settings ("${configuredNodeVersion}") will not apply, Node.js Version "${supportedNodeVersion.range}" will be used instead. Learn More: https://vercel.link/node-version`
        );
      }

      if (coerce(node)?.raw === node) {
        console.warn(
          `Warning: Detected "engines": { "node": "${node}" } in your \`package.json\` with major.minor.patch, but only major Node.js Version can be selected. Learn More: https://vercel.link/node-version`
        );
      } else if (
        validRange(node) &&
        intersects(`${latestNodeVersion.major + 1}.x`, node)
      ) {
        console.warn(
          `Warning: Detected "engines": { "node": "${node}" } in your \`package.json\` that will automatically upgrade when a new major Node.js Version is released. Learn More: https://vercel.link/node-version`
        );
      }
    }
    return supportedNodeVersion;
  } else {
    // targetRuntime === 'bun'
    if (packageJsonBunVersion) {
      // engines.bun is set
      return getSupportedBunVersion(packageJsonBunVersion);
    }
    if (config.bunVersion) {
      // bunVersion is set in vercel.json
      return getSupportedBunVersion(config.bunVersion);
    }
    // default to 1.x as a fallback
    return getSupportedBunVersion('1.x');
  }
}

export async function scanParentDirs(
  destPath: string,
  readPackageJson = false,
  base = '/'
): Promise<ScanParentDirsResult> {
  assert(path.isAbsolute(destPath));

  const { packageJsonPath: pkgJsonPath, packageJson } = await findPackageJson(
    destPath,
    readPackageJson,
    base
  );
  const {
    paths: [
      yarnLockPath,
      npmLockPath,
      pnpmLockPath,
      bunLockTextPath,
      bunLockBinPath,
      vltLockPath,
    ],
    packageJsonPackageManager,
    packageJsonDevEngines,
  } = await walkParentDirsMulti({
    base,
    start: destPath,
    filenames: [
      'yarn.lock',
      'package-lock.json',
      'pnpm-lock.yaml',
      'bun.lock',
      'bun.lockb',
      'vlt-lock.json',
    ],
  });
  let lockfilePath: string | undefined;
  let lockfileVersion: number | undefined;
  let cliType: CliType;

  const bunLockPath = bunLockTextPath ?? bunLockBinPath;
  const [packageLockJson, pnpmLockYaml, bunLock, yarnLock, vltLock] =
    await Promise.all([
      npmLockPath
        ? readConfigFile<{ lockfileVersion: number }>(npmLockPath)
        : null,
      pnpmLockPath
        ? readConfigFile<{ lockfileVersion: number }>(pnpmLockPath)
        : null,
      bunLockPath ? fs.readFile(bunLockPath) : null,
      yarnLockPath ? fs.readFile(yarnLockPath, 'utf8') : null,
      vltLockPath ? readConfigFile(vltLockPath) : null,
    ]);

  const rootProjectInfo = readPackageJson
    ? await readProjectRootInfo({
        base,
        start: destPath,
      })
    : undefined;
  const turboVersionRange =
    rootProjectInfo?.packageJson?.devDependencies?.turbo;
  const turboSupportsCorepackHome = turboVersionRange
    ? await checkTurboSupportsCorepack(
        turboVersionRange,
        rootProjectInfo?.rootDir
      )
    : undefined;

  // Priority order is bun with yarn lock > yarn > pnpm > npm > bun > vlt (lowest priority)
  if (bunLock && yarnLock) {
    cliType = 'bun';
    lockfilePath = bunLockPath;
    lockfileVersion = bunLockTextPath
      ? resolveBunTextLockfileVersion(bunLock.toString('utf8'))
      : 0;
  } else if (yarnLock) {
    cliType = 'yarn';
    lockfilePath = yarnLockPath;
    lockfileVersion = parseYarnLockVersion(yarnLock);
  } else if (pnpmLockYaml) {
    cliType = 'pnpm';
    lockfilePath = pnpmLockPath;
    lockfileVersion = Number(pnpmLockYaml.lockfileVersion);
  } else if (packageLockJson) {
    cliType = 'npm';
    lockfilePath = npmLockPath;
    lockfileVersion = packageLockJson.lockfileVersion;
  } else if (bunLock) {
    cliType = 'bun';
    lockfilePath = bunLockPath;
    lockfileVersion = bunLockTextPath
      ? resolveBunTextLockfileVersion(bunLock.toString('utf8'))
      : 0;
  } else if (vltLock) {
    cliType = 'vlt';
    lockfilePath = vltLockPath;
  } else {
    cliType = detectPackageManagerNameWithoutLockfile(
      packageJsonPackageManager,
      turboSupportsCorepackHome,
      getPackageManagerNameFromDevEngines(packageJsonDevEngines?.packageManager)
    );
  }

  const packageJsonPath = pkgJsonPath || undefined;
  return {
    cliType,
    packageJson,
    packageJsonPackageManager,
    packageJsonDevEngines,
    lockfilePath,
    lockfileVersion,
    packageJsonPath,
    turboSupportsCorepackHome,
  };
}

function parseYarnLockVersion(yarnLock: string) {
  if (!yarnLock.includes('__metadata:')) {
    return 1; // Yarn 1.x lockfiles did not have metadata version
  }

  try {
    const metadata = yaml.safeLoad(yarnLock).__metadata;
    return Number(metadata.version);
  } catch {
    return undefined;
  }
}

/**
 * Text `bun.lock` files historically used lockfileVersion 0 or 1; we treated
 * every text lockfile as internal version 1. Bun >= 1.4 writes version 2+,
 * which older binaries cannot parse, so surface those values as-is.
 */
function resolveBunTextLockfileVersion(bunLockText: string): number {
  const parsed = parseBunLockVersion(bunLockText);
  return parsed !== undefined && parsed >= 2 ? parsed : 1;
}

function parseBunLockVersion(bunLockText: string): number | undefined {
  try {
    const parsed = json5.parse(bunLockText);
    const version = Number(parsed?.lockfileVersion);
    return Number.isFinite(version) ? version : undefined;
  } catch {
    return undefined;
  }
}

function lockfileRequiresBun14(lockfileVersion: number | undefined): boolean {
  return typeof lockfileVersion === 'number' && lockfileVersion >= 2;
}

function bunBinaryDir(version: BunVersion): string {
  return `/bun${version.major}${
    version.minor === undefined ? '' : `.${version.minor}`
  }`;
}

async function checkTurboSupportsCorepack(
  turboVersionRange: string,
  rootDir: string
) {
  if (turboVersionSpecifierSupportsCorepack(turboVersionRange)) {
    return true;
  }

  // Check for both turbo.json and turbo.jsonc
  const turboJsonPath = path.join(rootDir, 'turbo.json');
  const turboJsoncPath = path.join(rootDir, 'turbo.jsonc');
  const [turboJsonExists, turboJsoncExists] = await Promise.all([
    fs.pathExists(turboJsonPath),
    fs.pathExists(turboJsoncPath),
  ]);

  let turboJson: null | unknown = null;
  let turboConfigPath: string | null = null;

  if (turboJsonExists) {
    turboConfigPath = turboJsonPath;
  } else if (turboJsoncExists) {
    turboConfigPath = turboJsoncPath;
  }

  if (turboConfigPath) {
    try {
      turboJson = json5.parse(await fs.readFile(turboConfigPath, 'utf8'));
    } catch (_err) {
      console.warn(
        `WARNING: Failed to parse ${path.basename(turboConfigPath)}`
      );
    }
  }

  const turboJsonIncludesCorepackHome =
    turboJson !== null &&
    typeof turboJson === 'object' &&
    'globalPassThroughEnv' in turboJson &&
    Array.isArray(turboJson.globalPassThroughEnv) &&
    turboJson.globalPassThroughEnv.includes('COREPACK_HOME');

  return turboJsonIncludesCorepackHome;
}

export function turboVersionSpecifierSupportsCorepack(
  turboVersionSpecifier: string
) {
  if (!validRange(turboVersionSpecifier)) {
    // Version specifiers can be things that aren't version ranges
    //   ex: "latest", "catalog:", tarball or git URLs
    // In these cases we can't easily determine if that version
    // supports corepack, so we assume it doesn't.
    return false;
  }
  const versionSupportingCorepack = '2.1.3';
  const minTurboBeingUsed = minVersion(turboVersionSpecifier);
  if (!minTurboBeingUsed) {
    return false;
  }
  return gte(minTurboBeingUsed, versionSupportingCorepack);
}

function detectPackageManagerNameWithoutLockfile(
  packageJsonPackageManager: string | undefined,
  turboSupportsCorepackHome: boolean | undefined,
  devEnginesPackageManagerName?: CliType
) {
  if (
    usingCorepack(
      process.env,
      packageJsonPackageManager,
      turboSupportsCorepackHome
    )
  ) {
    const corepackPackageManager = validateVersionSpecifier(
      packageJsonPackageManager
    );
    switch (corepackPackageManager?.packageName) {
      case 'npm':
      case 'pnpm':
      case 'yarn':
      case 'bun':
        return corepackPackageManager.packageName;
      case undefined:
        return 'npm';
      default:
        throw new Error(
          `Unknown package manager "${corepackPackageManager?.packageName}". Change your package.json "packageManager" field to a known package manager: npm, pnpm, yarn, bun.`
        );
    }
  }
  // The top-level `packageManager` (corepack) field always takes precedence
  // for backwards compatibility. Only fall back to `devEngines.packageManager`
  // when that field is absent, since modern tooling (pnpm, yarn, turborepo)
  // increasingly favors it over corepack and it supports version ranges.
  if (packageJsonPackageManager === undefined && devEnginesPackageManagerName) {
    return devEnginesPackageManagerName;
  }
  return 'npm';
}

export function usingCorepack(
  env: { [x: string]: string | undefined },
  packageJsonPackageManager: string | undefined,
  turboSupportsCorepackHome: boolean | undefined
) {
  if (isTurboSetupActive(env)) {
    return false;
  }
  if (
    env.ENABLE_EXPERIMENTAL_COREPACK !== '1' ||
    packageJsonPackageManager === undefined
  ) {
    return false;
  }
  if (turboSupportsCorepackHome === false) {
    console.warn(
      'Warning: Disabling corepack because it may break your project. To use corepack, either upgrade to `turbo@2.1.3+` or include `COREPACK_HOME` in `turbo.json#globalPassThroughEnv`.'
    );
    return false;
  }
  return true;
}

async function walkParentDirsMulti({
  base,
  start,
  filenames,
}: WalkParentDirsMultiProps): Promise<{
  paths: (string | undefined)[];
  packageJsonPackageManager?: string;
  packageJsonDevEngines?: PackageJson.DevEngines;
}> {
  let packageManager: string | undefined;
  let devEngines: PackageJson.DevEngines | undefined;

  for (const dir of traverseUpDirectories({ start, base })) {
    const fullPaths = filenames.map(f => path.join(dir, f));
    const existResults = await Promise.all(
      fullPaths.map(f => fs.pathExists(f))
    );
    const foundOneOrMore = existResults.some(b => b);
    const packageJsonPath = path.join(dir, 'package.json');
    const packageJson: PackageJson | null = await fs
      .readJSON(packageJsonPath)
      .catch(() => null);
    if (packageJson?.packageManager) {
      packageManager = packageJson.packageManager;
    }
    if (packageJson?.devEngines) {
      devEngines = packageJson.devEngines;
    }

    if (foundOneOrMore) {
      return {
        paths: fullPaths.map((f, i) => (existResults[i] ? f : undefined)),
        packageJsonPackageManager: packageManager,
        packageJsonDevEngines: devEngines,
      };
    }
  }

  return {
    paths: [],
    packageJsonPackageManager: packageManager,
    packageJsonDevEngines: devEngines,
  };
}

function isSet<T>(v: any): v is Set<T> {
  return v?.constructor?.name === 'Set';
}

function getInstallCommandForPackageManager(
  packageManager: CliType,
  args: string[]
) {
  switch (packageManager) {
    case 'npm':
      return {
        prettyCommand: 'npm install',
        commandArguments: args
          .filter(a => a !== '--prefer-offline')
          .concat(['install', '--no-audit']),
      };
    case 'pnpm':
      return {
        prettyCommand: 'pnpm install',
        // PNPM's install command is similar to NPM's but without the audit nonsense
        // @see options https://pnpm.io/cli/install
        // Do not pass `--unsafe-perm`: pnpm 11 treated it as a no-op, but
        // pnpm 12's Rust CLI rejects unknown flags.
        commandArguments: args
          .filter(a => a !== '--prefer-offline')
          .concat(['install']),
      };
    case 'bun':
      return {
        prettyCommand: 'bun install',
        // @see options https://bun.sh/docs/cli/install
        commandArguments: ['install', ...args],
      };
    case 'yarn':
      return {
        prettyCommand: 'yarn install',
        commandArguments: ['install', ...args],
      };
    case 'vlt':
      return {
        prettyCommand: 'vlt install',
        commandArguments: ['install', ...args],
      };
  }
}

async function runInstallCommand({
  packageManager,
  args,
  opts,
  output,
}: {
  packageManager: CliType;
  args: string[];
  opts: SpawnOptionsExtended;
  output?: NpmInstallOutput;
}) {
  const { commandArguments, prettyCommand } =
    getInstallCommandForPackageManager(packageManager, args);
  opts.prettyCommand = prettyCommand;

  if (process.env.NPM_ONLY_PRODUCTION) {
    // pnpm 12.0.0 rejected `--production` (only `--prod`); later 12.x restored
    // the alias. Prefer the documented flag so either binary works.
    commandArguments.push(
      packageManager === 'pnpm' ? '--prod' : '--production'
    );
  }

  opts.outputStream = output?.stdout;
  opts.errorStream = output?.stderr;

  await spawnAsync(packageManager, commandArguments, opts);
}

function initializeSet(set: unknown) {
  if (!isSet<string>(set)) {
    return new Set<string>();
  }
  return set;
}

function checkIfAlreadyInstalled(
  runNpmInstallSet: unknown,
  packageJsonPath: string
) {
  const initializedRunNpmInstallSet = initializeSet(runNpmInstallSet);
  const alreadyInstalled = initializedRunNpmInstallSet.has(packageJsonPath);

  initializedRunNpmInstallSet.add(packageJsonPath);
  return { alreadyInstalled, runNpmInstallSet: initializedRunNpmInstallSet };
}

// Only allow one package install invocation to run concurrently
const installSema = new Sema(1);

function normalizeWorkspacePattern(value: string): string {
  return value
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\//, '')
    .replace(/\/+$/, '');
}

async function readWorkspacePatterns(
  workspaceRoot: string,
  cliType: CliType
): Promise<string[]> {
  const stringPatterns = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.filter(
          (pattern): pattern is string => typeof pattern === 'string'
        )
      : [];

  try {
    if (cliType === 'pnpm') {
      const content = await fs.readFile(
        path.join(workspaceRoot, 'pnpm-workspace.yaml'),
        'utf8'
      );
      const parsed = yaml.load(content) as { packages?: unknown } | undefined;
      return stringPatterns(parsed?.packages);
    }

    if (cliType === 'npm' || cliType === 'yarn' || cliType === 'bun') {
      const pkg = (await fs.readJSON(
        path.join(workspaceRoot, 'package.json')
      )) as {
        workspaces?: unknown;
      };
      if (Array.isArray(pkg.workspaces)) {
        return stringPatterns(pkg.workspaces);
      }
      if (pkg.workspaces && typeof pkg.workspaces === 'object') {
        return stringPatterns(
          (pkg.workspaces as { packages?: unknown }).packages
        );
      }
    }
  } catch {
    return [];
  }

  return [];
}

async function isWorkspaceMember(
  workspaceRoot: string,
  packageDir: string,
  cliType: CliType
): Promise<boolean> {
  const rel = path.relative(workspaceRoot, packageDir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return false;
  }

  const patterns = await readWorkspacePatterns(workspaceRoot, cliType);
  if (patterns.length === 0) {
    return false;
  }

  const normalizedRel = rel.replace(/\\/g, '/');
  const positives = patterns
    .filter(pattern => !pattern.startsWith('!'))
    .map(normalizeWorkspacePattern)
    .filter(Boolean);
  const negatives = patterns
    .filter(pattern => pattern.startsWith('!'))
    .map(pattern => normalizeWorkspacePattern(pattern.slice(1)))
    .filter(Boolean);

  return (
    positives.some(pattern => minimatch(normalizedRel, pattern)) &&
    !negatives.some(pattern => minimatch(normalizedRel, pattern))
  );
}

/**
 * Whether the `VERCEL_INSTALL_COMPLETED` marker covers the given
 * `package.json`. An unset path covers every default install. A set path
 * covers that exact file. A turbo setup workspace install also covers a
 * workspace member under that directory when its lockfile lives in the same
 * directory. Nested packages outside the workspace or with a closer lockfile
 * still install.
 */
async function installCompletedCovers(
  packageJsonPath: string | undefined,
  lockfilePath?: string,
  cliType?: CliType
): Promise<boolean> {
  if (process.env.VERCEL_INSTALL_COMPLETED !== '1') {
    return false;
  }
  const completedPath = process.env.VERCEL_INSTALL_COMPLETED_PATH;
  if (!completedPath) {
    return true;
  }
  if (packageJsonPath === undefined) {
    return false;
  }
  const normalizedCompleted = path.normalize(completedPath);
  const normalizedPkg = path.normalize(packageJsonPath);
  if (normalizedCompleted === normalizedPkg) {
    return true;
  }
  if (!isTurboSetupActive() || !lockfilePath || !cliType) {
    return false;
  }
  const completedDir = path.dirname(normalizedCompleted);
  if (path.normalize(path.dirname(lockfilePath)) !== completedDir) {
    return false;
  }
  return isWorkspaceMember(completedDir, path.dirname(normalizedPkg), cliType);
}

export async function isInstallCompletedForDir(
  destPath: string
): Promise<boolean> {
  if (process.env.VERCEL_INSTALL_COMPLETED !== '1') {
    return false;
  }
  const { packageJsonPath, lockfilePath, cliType } = await scanParentDirs(
    destPath,
    true
  );
  return installCompletedCovers(packageJsonPath, lockfilePath, cliType);
}

// Track paths where custom install commands have already run (module-level since no meta object)
let customInstallCommandSet: Set<string> | undefined;

/**
 * Reset the customInstallCommandSet. This should be called at the start of each build
 * to prevent custom install commands from being skipped due to the set persisting
 * across multiple builds in the same Node process (e.g., in unit tests).
 */
export function resetCustomInstallCommandSet(): void {
  customInstallCommandSet = undefined;
}

interface WorkspaceInstallOptions {
  targets: WorkspaceInstallTarget[];
}

export interface WorkspaceInstallTarget {
  installRoot?: string;
  isRoot?: boolean;
  name?: string;
  packageJsonPath: string;
  relativePath: string;
}

export function getWorkspaceInstallCommand({
  packageManager,
  targets,
  lockfileVersion,
}: {
  packageManager: CliType;
  targets: WorkspaceInstallTarget[];
  lockfileVersion: number | undefined;
}): { command: CliType; args: string[] } | null {
  let commandArguments: string[] | undefined;
  switch (packageManager) {
    case 'npm':
      commandArguments = [
        'install',
        '--no-audit',
        ...targets
          .filter(target => !target.isRoot)
          .map(target => `--workspace=${target.relativePath}`),
        ...(targets.some(target => target.isRoot)
          ? ['--include-workspace-root']
          : []),
      ];
      break;
    case 'pnpm':
      commandArguments = [
        'install',
        ...targets.flatMap(target => [
          '--filter',
          `{${target.relativePath}}...`,
        ]),
      ];
      break;
    case 'yarn':
      // `workspaces focus` is bundled by default starting with Yarn 4.
      if (detectYarnVersion(lockfileVersion) !== 'yarn@4.x') return null;
      if (targets.some(target => !target.name)) return null;
      commandArguments = [
        'workspaces',
        'focus',
        ...targets.map(target => target.name!),
      ];
      break;
    case 'bun':
      // Bun 1.3 matches no workspace (and exits 0) for pnpm-style `path...`
      // filters; plain path filters already install workspace dependencies.
      commandArguments = [
        'install',
        ...targets.flatMap(target => [
          '--filter',
          target.isRoot ? './' : `./${target.relativePath}`,
        ]),
      ];
      break;
  }

  if (!commandArguments) return null;

  if (process.env.NPM_ONLY_PRODUCTION) {
    commandArguments.push(
      packageManager === 'pnpm' ? '--prod' : '--production'
    );
  }
  return { command: packageManager, args: commandArguments };
}

async function runWorkspaceInstall({
  packageManager,
  targets,
  opts,
  lockfileVersion,
}: {
  packageManager: CliType;
  targets: WorkspaceInstallTarget[];
  opts: SpawnOptionsExtended;
  lockfileVersion: number | undefined;
}): Promise<boolean> {
  const installCommand = getWorkspaceInstallCommand({
    packageManager,
    targets,
    lockfileVersion,
  });
  if (!installCommand) return false;

  opts.prettyCommand = `${installCommand.command} ${installCommand.args.join(' ')}`;
  await spawnAsync(installCommand.command, installCommand.args, opts);
  return true;
}

export async function runNpmInstall(
  destPath: string,
  args: string[] = [],
  spawnOpts?: SpawnOptions,
  meta?: Meta,
  projectCreatedAt?: number,
  output?: NpmInstallOutput,
  workspaceInstall?: WorkspaceInstallOptions
): Promise<boolean> {
  if (meta?.isDev) {
    debug('Skipping dependency installation because dev mode is enabled');
    return false;
  }

  assert(path.isAbsolute(destPath));

  try {
    await installSema.acquire();
    const {
      cliType,
      packageJsonPath,
      packageJson,
      lockfilePath,
      lockfileVersion,
      packageJsonPackageManager,
      packageJsonDevEngines,
      turboSupportsCorepackHome,
    } = await scanParentDirs(destPath, true);

    if (!packageJsonPath) {
      debug(
        `Skipping dependency installation because no package.json was found for ${destPath}`
      );
      return false;
    }

    // Only allow `runNpmInstall()` to run once per `package.json`
    // when doing a default install (no additional args).
    const defaultInstall = args.length === 0;
    const installAlreadyCompleted =
      defaultInstall &&
      (await installCompletedCovers(packageJsonPath, lockfilePath, cliType));
    const workspaceInstallRoot = lockfilePath
      ? path.dirname(lockfilePath)
      : undefined;
    const workspaceCandidates =
      process.env.VERCEL_EXPERIMENTAL_WORKSPACE_SCOPED_INSTALLS === '1' &&
      !installAlreadyCompleted &&
      defaultInstall &&
      meta &&
      workspaceInstall &&
      workspaceInstallRoot
        ? workspaceInstall.targets.filter(
            target =>
              target.installRoot &&
              path.normalize(target.installRoot) ===
                path.normalize(workspaceInstallRoot)
          )
        : null;
    const workspaceTargets =
      workspaceCandidates?.length &&
      getWorkspaceInstallCommand({
        packageManager: cliType,
        targets: workspaceCandidates,
        lockfileVersion,
      })
        ? workspaceCandidates
        : null;

    if (workspaceTargets?.length && meta) {
      const installed = initializeSet(meta.runNpmInstallSet);
      if (
        workspaceTargets.every(target => installed.has(target.packageJsonPath))
      ) {
        return false;
      }
    } else if (packageJsonPath && defaultInstall) {
      // VERCEL_INSTALL_COMPLETED indicates install already ran for the root,
      // so we add that path to the set to prevent duplicate installs while
      // still allowing subdirectory installs to proceed.
      if (installAlreadyCompleted) {
        debug(
          `Skipping dependency installation for ${packageJsonPath} because VERCEL_INSTALL_COMPLETED is set`
        );
        if (meta) {
          const runNpmInstallSet = initializeSet(meta.runNpmInstallSet);
          runNpmInstallSet.add(packageJsonPath);
          meta.runNpmInstallSet = runNpmInstallSet;
        }
        return false;
      }
      if (meta) {
        const { alreadyInstalled, runNpmInstallSet } = checkIfAlreadyInstalled(
          meta.runNpmInstallSet,
          packageJsonPath
        );
        if (alreadyInstalled) {
          return false;
        }
        meta.runNpmInstallSet = runNpmInstallSet;
      }
    }

    // if yarn 3 or 4, disable global cache so build cache can cache deps
    if (cliType === 'yarn') {
      const yarnVersion = detectYarnVersion(lockfileVersion);
      if (['yarn@3.x', 'yarn@4.x'].includes(yarnVersion)) {
        await spawnAsync(
          'yarn',
          ['config', 'set', 'enableGlobalCache', 'false'],
          { cwd: destPath, env: spawnOpts?.env }
        );
      }
    }

    const installTime = Date.now();
    markBuildStep('INSTALLING_DEPENDENCIES', output?.stdout);
    if (output?.stdout) {
      output.stdout.write('Installing dependencies...\n');
    } else {
      console.log('Installing dependencies...');
    }
    debug(`Installing to ${destPath}`);

    const opts: SpawnOptionsExtended = { cwd: destPath, ...spawnOpts };
    const env = cloneEnv(opts.env || process.env);
    delete env.NODE_ENV;
    opts.env = getEnvForPackageManager({
      cliType,
      lockfileVersion,
      packageJsonPackageManager,
      packageJsonDevEngines,
      env,
      packageJsonEngines: packageJson?.engines,
      turboSupportsCorepackHome,
      projectCreatedAt,
    });

    const maySeeDynamicRequireYarnBug =
      !isTurboSetupActive(env) &&
      process.env?.ENABLE_EXPERIMENTAL_COREPACK &&
      packageJson?.packageManager?.startsWith('yarn') &&
      packageJson?.type === 'module';

    if (maySeeDynamicRequireYarnBug) {
      console.warn(
        `Warning: This project may see "Error: Dynamic require of "util" is not supported". To avoid this error, remove \`"type": "module"\` from your package.json file, or use \`yarnPath\` instead of Corepack. Learn more: https://vercel.com/docs/errors/error-list#yarn-dynamic-require-of-util-is-not-supported`
      );
    }

    if (workspaceTargets?.length && workspaceInstallRoot && meta) {
      const scopedOpts = { ...opts, cwd: workspaceInstallRoot };
      const installed = await runWorkspaceInstall({
        packageManager: cliType,
        targets: workspaceTargets,
        opts: scopedOpts,
        lockfileVersion,
      });
      if (installed) {
        const installedPackages = initializeSet(meta.runNpmInstallSet);
        for (const target of workspaceTargets) {
          installedPackages.add(target.packageJsonPath);
        }
        meta.runNpmInstallSet = installedPackages;
        debug(`Install complete [${Date.now() - installTime}ms]`);
        return true;
      }
    }

    await runInstallCommand({
      packageManager: cliType,
      args,
      opts,
      output,
    });

    debug(`Install complete [${Date.now() - installTime}ms]`);
    return true;
  } finally {
    installSema.release();
  }
}

/**
 * Older Bun binaries cannot parse lockfileVersion 2+ and silently ignore the
 * lockfile. If the resolved runtime is still the generic 1.x (or an older
 * minor), bump the install binary to Bun 1.4.
 */
function resolveEffectiveBunVersion(
  nodeVersion: BunVersion,
  lockfileVersion: number | undefined
): BunVersion {
  const requiresBun14 =
    lockfileRequiresBun14(lockfileVersion) &&
    (nodeVersion.minor === undefined || nodeVersion.minor < 4);
  return requiresBun14 ? getSupportedBunVersion('1.4.x') : nodeVersion;
}

/**
 * Prepares the input environment based on the used package manager and lockfile
 * versions.
 */
export function getEnvForPackageManager({
  cliType,
  lockfileVersion,
  packageJsonPackageManager,
  packageJsonDevEngines,
  nodeVersion,
  env,
  packageJsonEngines,
  turboSupportsCorepackHome,
  projectCreatedAt,
}: {
  cliType: CliType;
  lockfileVersion: number | undefined;
  packageJsonPackageManager?: string | undefined;
  packageJsonDevEngines?: PackageJson.DevEngines;
  nodeVersion?: NodeVersion | BunVersion;
  env: { [x: string]: string | undefined };
  packageJsonEngines?: PackageJson.Engines;
  turboSupportsCorepackHome?: boolean | undefined;
  projectCreatedAt?: number | undefined;
}) {
  if (isTurboSetupActive(env)) {
    debug(
      'Detected active turbo setup environment. Skipping package manager PATH overrides.'
    );
    return { ...env };
  }

  const corepackEnabled = usingCorepack(
    env,
    packageJsonPackageManager,
    turboSupportsCorepackHome
  );

  const {
    detectedLockfile,
    detectedPackageManager,
    path: newPath,
  } = getPathOverrideForPackageManager({
    cliType,
    lockfileVersion,
    corepackPackageManager: packageJsonPackageManager,
    packageJsonDevEngines,
    corepackEnabled,
    nodeVersion,
    packageJsonEngines,
    projectCreatedAt,
  });

  if (corepackEnabled) {
    debug(
      `Detected corepack use for "${packageJsonPackageManager}". Not overriding package manager version.`
    );
  } else {
    debug(
      `Detected ${detectedPackageManager}. Added "${newPath}" to path. Based on assumed package manager "${cliType}", lockfile "${detectedLockfile}", and lockfileVersion "${lockfileVersion}"`
    );
  }

  const newEnv: { [x: string]: string | undefined } = {
    ...env,
  };

  const bunRuntimePath =
    nodeVersion && isBunVersion(nodeVersion)
      ? bunBinaryDir(resolveEffectiveBunVersion(nodeVersion, lockfileVersion))
      : undefined;

  const alreadyInPath = (newPath: string) => {
    const oldPath = env.PATH ?? '';
    return oldPath.split(path.delimiter).includes(newPath);
  };

  const hasSelectedBunPath =
    cliType === 'bun' &&
    nodeVersion === undefined &&
    (env.PATH ?? '')
      .split(path.delimiter)
      .some(segment => /^\/bun\d+(?:\.\d+)?$/.test(segment));

  const pathsToPrepend = Array.from(
    new Set(
      [newPath, bunRuntimePath].filter((value): value is string => !!value)
    )
  ).filter(
    value => !alreadyInPath(value) && !(hasSelectedBunPath && value === newPath)
  );

  if (pathsToPrepend.length > 0) {
    // Ensure that the binaries of the detected package manager are at the
    // beginning of the `$PATH`.
    const oldPath = env.PATH + '';
    newEnv.PATH = `${pathsToPrepend.join(path.delimiter)}${
      oldPath ? path.delimiter : ''
    }${oldPath}`;

    if (
      newPath &&
      pathsToPrepend.includes(newPath) &&
      detectedLockfile &&
      detectedPackageManager
    ) {
      const versionString =
        cliType === 'pnpm' ? `version ${lockfileVersion} ` : '';
      const pin = resolveCompatiblePnpmPin({
        cliType,
        lockfileVersion,
        packageJsonDevEngines,
        corepackPackageManager: packageJsonPackageManager,
      });
      const usedPin =
        Boolean(pin) &&
        detectedPackageManager === pin?.override.detectedPackageManager;
      const lockfileDefault = detectPackageManager(
        cliType,
        lockfileVersion,
        projectCreatedAt,
        nodeVersion
      );
      const usedEnginesSelector =
        Boolean(packageJsonEngines?.pnpm) &&
        !usedPin &&
        detectedPackageManager !== lockfileDefault?.detectedPackageManager;
      const detectedV9PnpmLockfile =
        detectedLockfile === 'pnpm-lock.yaml' && lockfileVersion === 9;

      if (usedPin && pin) {
        const pinField =
          pin.source === 'devEngines'
            ? 'package.json#devEngines.packageManager'
            : `package.json#packageManager ${packageJsonPackageManager}`;
        console.log(
          `Detected \`${detectedLockfile}\` ${versionString}generated by ${detectedPackageManager} from ${pinField}`
        );
      } else if (usedEnginesSelector) {
        console.log(
          `Detected \`${detectedLockfile}\` ${versionString}generated by ${detectedPackageManager} from package.json#engines.pnpm ${packageJsonEngines?.pnpm}`
        );
      } else if (detectedV9PnpmLockfile) {
        console.log(
          `Detected \`${detectedLockfile}\` ${lockfileVersion} which may be generated by pnpm@9.x, pnpm@10.x, pnpm@11.x, or pnpm@12.x\nUsing ${detectedPackageManager} based on project creation date\nTo use a different version, set package.json#packageManager or package.json#devEngines.packageManager`
        );
      } else {
        console.log(
          `Detected \`${detectedLockfile}\` ${versionString}generated by ${detectedPackageManager}`
        );
      }
    }
  }

  if (cliType === 'yarn' && !env.YARN_NODE_LINKER) {
    newEnv.YARN_NODE_LINKER = 'node-modules';
  }

  return newEnv;
}

type DetectedPnpmVersion =
  | 'not found'
  | 'pnpm 6'
  | 'pnpm 7'
  | 'pnpm 8'
  | 'pnpm 9'
  | 'pnpm 10'
  | 'pnpm 11';

export const PNPM_10_PREFERRED_AT = new Date('2025-02-27T20:00:00Z');
// Rolled back from 2026-08-19: pnpm 11 defaults to minimumReleaseAge of 1 day,
// which broke unpinned new projects installing freshly published packages.
export const PNPM_11_PREFERRED_AT = new Date('2027-03-01T20:00:00Z');

// When a new major writes lockfile version 9.0, add it to the
// "which may be generated by" log line in `getEnvForPackageManager`.
const INSTALLED_PNPM_MAJORS = [12, 11, 10, 9, 8, 7, 6] as const;

type PnpmPathOverride = {
  path: string;
  detectedLockfile: string;
  detectedPackageManager: string;
  pnpmVersionRange: string;
};

function pnpmPathOverride(major: number): PnpmPathOverride {
  return {
    path: `/pnpm${major}/node_modules/.bin`,
    detectedLockfile: 'pnpm-lock.yaml',
    detectedPackageManager: `pnpm@${major}.x`,
    pnpmVersionRange: `${major}.x`,
  };
}

/**
 * pnpm 6–10 are in every current build image. Newer majors are added
 * independently, so only select them when the binary directory exists.
 * That lets detection ship before `/pnpmN` is rolled out without `ENOENT`.
 * Unpinned lockfile 9.0 still defaults to 9/10/11 by createdAt; 12 is
 * pin-only (`packageManager` / `devEngines` / `engines.pnpm`).
 */
function isPnpmMajorAvailable(major: number): boolean {
  if (major <= 10) {
    return true;
  }
  return fs.existsSync(`/pnpm${major}`);
}

function nodeSupportsPnpm11Default(
  nodeVersion?: NodeVersion | BunVersion
): boolean {
  if (!nodeVersion || isBunVersion(nodeVersion)) {
    return true;
  }
  return nodeVersion.major >= 22;
}

function detectPnpmVersion(
  lockfileVersion: number | undefined,
  projectCreatedAt: number | undefined,
  nodeVersion?: NodeVersion | BunVersion
): DetectedPnpmVersion {
  switch (true) {
    case lockfileVersion === undefined:
      return 'not found';
    case lockfileVersion === 5.3:
      return 'pnpm 6';
    case lockfileVersion === 5.4:
      return 'pnpm 7';
    case lockfileVersion === 6.0 || lockfileVersion === 6.1:
      return 'pnpm 8';
    case lockfileVersion === 7.0:
      return 'pnpm 9';
    case lockfileVersion === 9.0: {
      if (
        projectCreatedAt &&
        projectCreatedAt >= PNPM_11_PREFERRED_AT.getTime() &&
        nodeSupportsPnpm11Default(nodeVersion) &&
        isPnpmMajorAvailable(11)
      ) {
        return 'pnpm 11';
      }
      if (
        projectCreatedAt &&
        projectCreatedAt >= PNPM_10_PREFERRED_AT.getTime()
      ) {
        return 'pnpm 10';
      }
      return 'pnpm 9';
    }
    default:
      return 'not found';
  }
}

function detectYarnVersion(lockfileVersion: number | undefined) {
  if (lockfileVersion) {
    if ([1].includes(lockfileVersion)) {
      return 'yarn@1.x';
    } else if ([4, 5].includes(lockfileVersion)) {
      return 'yarn@2.x';
    } else if ([6, 7].includes(lockfileVersion)) {
      return 'yarn@3.x';
    } else if (lockfileVersion >= 8) {
      // Yarn 4 minors keep bumping the lockfile version (4.14 writes 9, 4.16 writes 10).
      return 'yarn@4.x';
    }
  }
  return 'unknown yarn';
}

function validLockfileForPackageManager(
  cliType: CliType,
  lockfileVersion: number,
  packageManagerVersion: SemVer
) {
  const packageManagerMajorVersion = packageManagerVersion.major;
  switch (cliType) {
    case 'npm':
    case 'bun':
    case 'yarn':
    case 'vlt':
      return true;
    case 'pnpm':
      switch (packageManagerMajorVersion) {
        case 12:
        case 11:
        case 10:
          return lockfileVersion === 9.0;
        case 9:
          // bug in pnpm 9.0.0 causes incompatibility with lockfile version 6.0
          if (
            '9.0.0' === packageManagerVersion.version &&
            lockfileVersion === 6.0
          ) {
            return false;
          }
          return [6.0, 7.0, 9.0].includes(lockfileVersion);
        case 8:
          return [6.0, 6.1].includes(lockfileVersion);
        case 7:
          return [5.3, 5.4].includes(lockfileVersion);
        case 6:
          return [5.3, 5.4].includes(lockfileVersion);
        default:
          return true;
      }
  }
}

function lockfileCompatibleWithPnpm(
  lockfileVersion: number | undefined,
  packageManagerVersion: SemVer
) {
  if (lockfileVersion === undefined) {
    return true;
  }
  return validLockfileForPackageManager(
    'pnpm',
    lockfileVersion,
    packageManagerVersion
  );
}

function highestInstalledPnpmMajor(
  versionRange: string,
  lockfileVersion: number | undefined
): number | undefined {
  if (!validRange(versionRange)) {
    return undefined;
  }
  for (const major of INSTALLED_PNPM_MAJORS) {
    if (!isPnpmMajorAvailable(major)) {
      continue;
    }
    if (!intersects(`${major}.x`, versionRange)) {
      continue;
    }
    // pnpm 9.0.0 cannot read lockfile 6.0; use 9.0.1 as the representative.
    const versionForLockfile = parse(major === 9 ? '9.0.1' : `${major}.0.0`);
    if (
      !versionForLockfile ||
      !lockfileCompatibleWithPnpm(lockfileVersion, versionForLockfile)
    ) {
      continue;
    }
    return major;
  }
  return undefined;
}

function resolveDevEnginesPnpmRange(
  devEngines: PackageJson.DevEngines | undefined
): string | undefined {
  if (!devEngines?.packageManager) {
    return undefined;
  }
  const entries = Array.isArray(devEngines.packageManager)
    ? devEngines.packageManager
    : [devEngines.packageManager];
  const pnpm = entries.find(entry => entry.name === 'pnpm' && entry.version);
  return pnpm?.version;
}

function resolveCompatiblePnpmPin({
  cliType,
  lockfileVersion,
  packageJsonDevEngines,
  corepackPackageManager,
}: {
  cliType: CliType;
  lockfileVersion: number | undefined;
  packageJsonDevEngines?: PackageJson.DevEngines;
  corepackPackageManager?: string;
}):
  | { override: PnpmPathOverride; source: 'devEngines' | 'packageManager' }
  | undefined {
  if (cliType !== 'pnpm') {
    return undefined;
  }

  const devEnginesRange = resolveDevEnginesPnpmRange(packageJsonDevEngines);
  if (devEnginesRange) {
    const major = highestInstalledPnpmMajor(devEnginesRange, lockfileVersion);
    if (major !== undefined) {
      return { override: pnpmPathOverride(major), source: 'devEngines' };
    }
  }

  const parsed = validateVersionSpecifier(corepackPackageManager);
  if (parsed?.packageName === 'pnpm') {
    if (
      lockfileCompatibleWithPnpm(lockfileVersion, parsed.packageVersion) &&
      isPnpmMajorAvailable(parsed.packageVersion.major)
    ) {
      return {
        override: pnpmPathOverride(parsed.packageVersion.major),
        source: 'packageManager',
      };
    }
  }

  return undefined;
}

/**
 * Helper to get the binary paths that link to the used package manager.
 * Note: Make sure it doesn't contain any `console.log` calls.
 */
export function getPathOverrideForPackageManager({
  cliType,
  lockfileVersion,
  corepackPackageManager,
  packageJsonDevEngines,
  corepackEnabled = true,
  nodeVersion,
  packageJsonEngines,
  projectCreatedAt,
}: {
  cliType: CliType;
  lockfileVersion: number | undefined;
  corepackPackageManager: string | undefined;
  packageJsonDevEngines?: PackageJson.DevEngines;
  corepackEnabled?: boolean;
  nodeVersion?: NodeVersion | BunVersion;
  packageJsonEngines?: PackageJson.Engines;
  projectCreatedAt?: number;
}): {
  /**
   * Which lockfile was detected.
   */
  detectedLockfile: string | undefined;
  /**
   * Detected package manager that generated the found lockfile.
   */
  detectedPackageManager: string | undefined;
  /**
   * Value of $PATH that includes the binaries for the detected package manager.
   * Undefined if no $PATH are necessary.
   */
  path: string | undefined;
} {
  const detectedPackageManger = detectPackageManager(
    cliType,
    lockfileVersion,
    projectCreatedAt,
    nodeVersion
  );

  const usingCorepack = corepackPackageManager && corepackEnabled;
  if (usingCorepack) {
    validateCorepackPackageManager(
      cliType,
      lockfileVersion,
      corepackPackageManager,
      packageJsonEngines?.pnpm
    );

    // corepack is going to take care of it; do nothing special
    return NO_OVERRIDE;
  }

  const pin = resolveCompatiblePnpmPin({
    cliType,
    lockfileVersion,
    packageJsonDevEngines,
    corepackPackageManager,
  });
  let selected = pin?.override ?? detectedPackageManger;

  if (cliType === 'pnpm' && packageJsonEngines?.pnpm) {
    selected = applyEnginesPnpm({
      enginesPnpm: packageJsonEngines.pnpm,
      selected,
      usedPin: Boolean(pin),
      lockfileVersion,
    });
  }

  if (
    cliType === 'bun' &&
    detectedPackageManger &&
    nodeVersion &&
    isBunVersion(nodeVersion)
  ) {
    const effectiveBunVersion = resolveEffectiveBunVersion(
      nodeVersion,
      lockfileVersion
    );
    return {
      ...detectedPackageManger,
      path: bunBinaryDir(effectiveBunVersion),
      detectedPackageManager: `bun@${effectiveBunVersion.range}`,
    };
  }

  return selected ?? NO_OVERRIDE;
}

function applyEnginesPnpm({
  enginesPnpm,
  selected,
  usedPin,
  lockfileVersion,
}: {
  enginesPnpm: string;
  selected: ReturnType<typeof detectPackageManager> | PnpmPathOverride;
  usedPin: boolean;
  lockfileVersion: number | undefined;
}): ReturnType<typeof detectPackageManager> | PnpmPathOverride {
  const selectedRange =
    selected && 'pnpmVersionRange' in selected
      ? selected.pnpmVersionRange
      : undefined;

  if (selectedRange && validRange(selectedRange) && validRange(enginesPnpm)) {
    if (intersects(selectedRange, enginesPnpm)) {
      if (!usedPin) {
        warnEnginesPnpmWithoutPin();
      }
      return selected;
    }

    if (!usedPin) {
      const major = highestInstalledPnpmMajor(enginesPnpm, lockfileVersion);
      if (major !== undefined) {
        return pnpmPathOverride(major);
      }
      if (
        shouldDeferPnpmMajorUntilImageHasBinary(enginesPnpm, lockfileVersion)
      ) {
        warnEnginesPnpmWithoutPin();
        return selected;
      }
    }

    throw new Error(
      `Detected pnpm "${selectedRange}" is not compatible with the engines.pnpm "${enginesPnpm}" in your package.json. Set package.json#packageManager or package.json#devEngines.packageManager to a compatible pnpm version, or remove package.json#engines.pnpm.`
    );
  }

  if (!usedPin) {
    warnEnginesPnpmWithoutPin();
  }
  return selected;
}

function warnEnginesPnpmWithoutPin() {
  console.warn(
    `Using package.json#engines.pnpm without corepack and package.json#packageManager could lead to failed builds with ERR_PNPM_UNSUPPORTED_ENGINE. Learn more: https://vercel.com/docs/errors/error-list#pnpm-engine-unsupported`
  );
}

function shouldDeferPnpmMajorUntilImageHasBinary(
  enginesPnpm: string,
  lockfileVersion: number | undefined
): boolean {
  for (const major of INSTALLED_PNPM_MAJORS) {
    if (major <= 10) {
      continue;
    }
    if (isPnpmMajorAvailable(major) || !intersects(`${major}.x`, enginesPnpm)) {
      continue;
    }
    const version = parse(`${major}.0.0`);
    if (version && lockfileCompatibleWithPnpm(lockfileVersion, version)) {
      return true;
    }
  }
  return false;
}

function validateCorepackPackageManager(
  cliType: CliType,
  lockfileVersion: number | undefined,
  corepackPackageManager: string,
  enginesPnpmVersionRange: string | undefined
) {
  const validatedCorepackPackageManager = validateVersionSpecifier(
    corepackPackageManager
  );
  if (!validatedCorepackPackageManager) {
    throw new Error(
      `Intended corepack defined package manager "${corepackPackageManager}" is not a valid semver value.`
    );
  }

  if (cliType !== validatedCorepackPackageManager.packageName) {
    throw new Error(
      `Detected package manager "${cliType}" does not match intended corepack defined package manager "${validatedCorepackPackageManager.packageName}". Change your lockfile or "package.json#packageManager" value to match.`
    );
  }

  if (cliType === 'pnpm' && enginesPnpmVersionRange) {
    const pnpmWithinEngineRange = satisfies(
      validatedCorepackPackageManager.packageVersion,
      enginesPnpmVersionRange
    );
    if (!pnpmWithinEngineRange) {
      // pnpm would throw PNPM_UNSUPPORTED_ENGINE with
      // an unhelpful message. This catches that case
      // and throws a more helpful message.
      throw new Error(
        `The version of pnpm specified in package.json#packageManager (${validatedCorepackPackageManager.packageVersion}) must satisfy the version range in package.json#engines.pnpm (${enginesPnpmVersionRange}).`
      );
    }
  }

  if (lockfileVersion) {
    const lockfileValid = validLockfileForPackageManager(
      cliType,
      lockfileVersion,
      validatedCorepackPackageManager.packageVersion
    );
    if (!lockfileValid) {
      throw new Error(
        `Detected lockfile "${lockfileVersion}" which is not compatible with the intended corepack package manager "${corepackPackageManager}". Update your lockfile or change to a compatible corepack version.`
      );
    }
  }
}

function validateVersionSpecifier(version?: string) {
  if (!version) {
    return undefined;
  }

  const [before, after, ...extra] = version.split('@');

  if (extra.length) {
    // should not have more than one `@`
    return undefined;
  }

  if (!before) {
    // should have a package before the `@`
    return undefined;
  }

  if (!after) {
    // should have a version after the `@`
    return undefined;
  }

  const packageVersion = parse(after);
  if (!packageVersion) {
    // the version after the `@` should be a valid semver value
    return undefined;
  }

  return {
    packageName: before,
    packageVersion,
  };
}

export function detectPackageManager(
  cliType: CliType,
  lockfileVersion: number | undefined,
  projectCreatedAt?: number,
  nodeVersion?: NodeVersion | BunVersion
) {
  switch (cliType) {
    case 'npm':
      // npm will be used, but we're going to let the version of Node.js
      // that's installed manage which version of npm will be used. So,
      // from this function's perspective, we're not specifying a version
      // of npm that will be used.
      return undefined;
    case 'pnpm': {
      const detected = detectPnpmVersion(
        lockfileVersion,
        projectCreatedAt,
        nodeVersion
      );
      switch (detected) {
        case 'pnpm 6':
          return pnpmPathOverride(6);
        case 'pnpm 7':
          return pnpmPathOverride(7);
        case 'pnpm 8':
          return pnpmPathOverride(8);
        case 'pnpm 9':
          return pnpmPathOverride(9);
        case 'pnpm 10':
          return pnpmPathOverride(10);
        case 'pnpm 11':
          return pnpmPathOverride(11);
        default:
          return undefined;
      }
    }
    case 'bun': {
      // Bun >= 1.4 writes lockfileVersion 2+, which `/bun1` (1.3.x) cannot
      // parse. Select `/bun1.4` from the lockfile the same way pnpm versions
      // are inferred from pnpm-lock.yaml.
      if (lockfileRequiresBun14(lockfileVersion)) {
        return {
          path: '/bun1.4',
          detectedLockfile: 'bun.lock',
          detectedPackageManager: 'bun@1.4.x',
        };
      }
      return {
        path: '/bun1',
        detectedLockfile: lockfileVersion === 0 ? 'bun.lockb' : 'bun.lock',
        detectedPackageManager: 'bun@1.x',
      };
    }
    case 'yarn':
      // yarn always uses the default version in the build container
      // which is why there's no `path` here
      return {
        path: undefined,
        detectedLockfile: 'yarn.lock',
        detectedPackageManager: detectYarnVersion(lockfileVersion),
      };
    case 'vlt':
      return {
        path: undefined,
        detectedLockfile: 'vlt-lock.json',
        detectedPackageManager: 'vlt@0.x',
      };
  }
}

/**
 * Helper to get the binary paths that link to the used package manager.
 * Note: Make sure it doesn't contain any `console.log` calls.
 * @deprecated use `getEnvForPackageManager` instead
 */
export function getPathForPackageManager({
  cliType,
  lockfileVersion,
  env,
}: {
  cliType: CliType;
  lockfileVersion: number | undefined;
  env: { [x: string]: string | undefined };
}): {
  /**
   * Which lockfile was detected.
   */
  detectedLockfile: string | undefined;
  /**
   * Detected package manager that generated the found lockfile.
   */
  detectedPackageManager: string | undefined;
  /**
   * Value of $PATH that includes the binaries for the detected package manager.
   * Undefined if no $PATH are necessary.
   */
  path: string | undefined;
  /**
   * Set if yarn was identified as package manager and `YARN_NODE_LINKER`
   * environment variable was not found on the input environment.
   */
  yarnNodeLinker: string | undefined;
} {
  if (isTurboSetupActive(env)) {
    return {
      detectedLockfile: undefined,
      detectedPackageManager: undefined,
      path: undefined,
      yarnNodeLinker: undefined,
    };
  }

  // This is not the correct check for whether or not corepack is being used. For that, you'd have to check
  // the package.json's `packageManager` property. However, this deprecated function is keeping it's old,
  // broken behavior.
  const corepackEnabled = env.ENABLE_EXPERIMENTAL_COREPACK === '1';

  let overrides = getPathOverrideForPackageManager({
    cliType,
    lockfileVersion,
    corepackPackageManager: undefined,
  });

  if (corepackEnabled) {
    // this is essentially always overriding the value of `override`, but that's what was happening
    // in this deprecated function before
    overrides = NO_OVERRIDE;
  }

  const alreadyInPath = (newPath: string) => {
    const oldPath = env.PATH ?? '';
    return oldPath.split(path.delimiter).includes(newPath);
  };

  switch (true) {
    case cliType === 'yarn' && !env.YARN_NODE_LINKER:
      return { ...overrides, yarnNodeLinker: 'node-modules' };
    case alreadyInPath(overrides.path ?? ''):
      return {
        detectedLockfile: undefined,
        detectedPackageManager: undefined,
        path: undefined,
        yarnNodeLinker: undefined,
      };
    default:
      return { ...overrides, yarnNodeLinker: undefined };
  }
}

export async function runCustomInstallCommand({
  destPath,
  installCommand,
  spawnOpts,
  projectCreatedAt,
}: {
  destPath: string;
  installCommand: string;
  spawnOpts?: SpawnOptions;
  projectCreatedAt?: number;
}): Promise<boolean> {
  const normalizedPath = path.normalize(destPath);

  const { alreadyInstalled, runNpmInstallSet } = checkIfAlreadyInstalled(
    customInstallCommandSet,
    normalizedPath
  );
  customInstallCommandSet = runNpmInstallSet;

  if (alreadyInstalled) {
    debug(
      `Skipping custom install command for ${normalizedPath} because it was already run`
    );
    return false;
  }

  const {
    cliType,
    lockfilePath,
    lockfileVersion,
    packageJson,
    packageJsonPath,
    packageJsonPackageManager,
    packageJsonDevEngines,
    turboSupportsCorepackHome,
  } = await scanParentDirs(destPath, true);

  // Skip if VERCEL_INSTALL_COMPLETED covers this install root (e.g., the
  // vercel.ts config compilation install already ran for it)
  if (await installCompletedCovers(packageJsonPath, lockfilePath, cliType)) {
    debug(
      `Skipping custom install command for ${normalizedPath} because VERCEL_INSTALL_COMPLETED is set`
    );
    return false;
  }

  markBuildStep('INSTALLING_DEPENDENCIES');
  console.log(`Running "install" command: \`${installCommand}\`...`);
  const env = getEnvForPackageManager({
    cliType,
    lockfileVersion,
    packageJsonPackageManager,
    packageJsonDevEngines,
    env: spawnOpts?.env || {},
    packageJsonEngines: packageJson?.engines,
    turboSupportsCorepackHome,
    projectCreatedAt,
  });
  debug(`Running with $PATH:`, env?.PATH || '');
  await execCommand(installCommand, {
    ...spawnOpts,
    env,
    cwd: destPath,
  });
  return true;
}

export async function runPackageJsonScript(
  destPath: string,
  scriptNames: string | Iterable<string>,
  spawnOpts?: SpawnOptions,
  projectCreatedAt?: number
) {
  assert(path.isAbsolute(destPath));

  const {
    packageJson,
    cliType,
    lockfileVersion,
    packageJsonPackageManager,
    packageJsonDevEngines,
    turboSupportsCorepackHome,
  } = await scanParentDirs(destPath, true);
  const scriptName = getScriptName(
    packageJson,
    typeof scriptNames === 'string' ? [scriptNames] : scriptNames
  );
  if (!scriptName) return false;

  debug('Running user script...');
  const runScriptTime = Date.now();

  const opts: SpawnOptionsExtended = {
    cwd: destPath,
    ...spawnOpts,
    env: getEnvForPackageManager({
      cliType,
      lockfileVersion,
      packageJsonPackageManager,
      packageJsonDevEngines,
      env: cloneEnv(process.env, spawnOpts?.env),
      packageJsonEngines: packageJson?.engines,
      turboSupportsCorepackHome,
      projectCreatedAt,
    }),
  };

  if (cliType === 'npm') {
    opts.prettyCommand = `npm run ${scriptName}`;
  } else if (cliType === 'pnpm') {
    opts.prettyCommand = `pnpm run ${scriptName}`;
  } else if (cliType === 'bun') {
    opts.prettyCommand = `bun run ${scriptName}`;
  } else if (cliType === 'vlt') {
    opts.prettyCommand = `vlt run ${scriptName}`;
  } else {
    opts.prettyCommand = `yarn run ${scriptName}`;
  }

  markBuildStep('BUILDING');
  console.log(`Running "${opts.prettyCommand}"`);
  await spawnAsync(cliType, ['run', scriptName], opts);

  debug(`Script complete [${Date.now() - runScriptTime}ms]`);
  return true;
}

export async function runBundleInstall(
  destPath: string,
  args: string[] = [],
  spawnOpts?: SpawnOptions,
  meta?: Meta
) {
  if (meta && meta.isDev) {
    debug('Skipping dependency installation because dev mode is enabled');
    return;
  }

  assert(path.isAbsolute(destPath));
  const opts = { ...spawnOpts, cwd: destPath, prettyCommand: 'bundle install' };

  await spawnAsync('bundle', args.concat(['install']), opts);
}

export type PipInstallResult =
  | { installed: false }
  | {
      installed: true;
      /**
       * The directory where packages were installed.
       * Add this to PYTHONPATH when running Python commands.
       */
      targetDir: string;
    };

function hasPythonArg(args: string[]): boolean {
  return args.some(
    arg =>
      arg === '--python' || arg.startsWith('--python=') || arg.startsWith('-p')
  );
}

async function resolvePythonExecutable(
  spawnOpts?: SpawnOptions
): Promise<string | undefined> {
  const opts: SpawnOptions = {
    ...spawnOpts,
    stdio: ['ignore', 'pipe', 'ignore'],
  };

  for (const command of ['python3', 'python']) {
    const executable = await new Promise<string | undefined>(resolve => {
      const child = spawn(
        command,
        ['-c', 'import sys; print(sys.executable)'],
        opts
      );
      let stdout = '';
      child.stdout?.on('data', chunk => {
        stdout += chunk.toString();
      });
      child.on('error', () => resolve(undefined));
      child.on('close', code => {
        const resolved = code === 0 ? stdout.trim() : '';
        resolve(resolved || undefined);
      });
    });
    if (executable) {
      return executable;
    }
  }

  return undefined;
}

export async function runPipInstall(
  destPath: string,
  args: string[] = [],
  spawnOpts?: SpawnOptions,
  meta?: Meta
): Promise<PipInstallResult> {
  if (meta && meta.isDev) {
    debug('Skipping dependency installation because dev mode is enabled');
    return { installed: false };
  }

  assert(path.isAbsolute(destPath));

  // Install to a target directory so we can set PYTHONPATH to point to it
  const targetDir = path.join(destPath, '.vercel_python_packages');

  const opts = {
    ...spawnOpts,
    cwd: destPath,
    prettyCommand: 'uv pip install',
  };

  // Pin `uv pip install` to the active `python3`/`python` interpreter path so
  // `UV_PYTHON_PREFERENCE=managed` does not resolve against a newer managed
  // Python than the build script invokes.
  const pythonArgs: string[] = [];
  const env = spawnOpts?.env ?? process.env;
  if (!hasPythonArg(args) && !env.UV_PYTHON?.trim()) {
    const pythonExecutable = await resolvePythonExecutable({
      ...spawnOpts,
      cwd: destPath,
    });
    if (pythonExecutable) {
      pythonArgs.push('--python', pythonExecutable);
    }
  }

  await spawnAsync(
    'uv',
    ['pip', 'install', ...pythonArgs, '--target', targetDir, ...args],
    opts
  );

  return { installed: true, targetDir };
}

export function getScriptName(
  pkg: Pick<PackageJson, 'scripts'> | null | undefined,
  possibleNames: Iterable<string>
): string | undefined {
  if (pkg?.scripts) {
    for (const name of possibleNames) {
      if (name in pkg.scripts) {
        return name;
      }
    }
  }
  return undefined;
}

/**
 * @deprecate installDependencies() is deprecated.
 * Please use runNpmInstall() instead.
 */
export const installDependencies = deprecate(
  runNpmInstall,
  'installDependencies() is deprecated. Please use runNpmInstall() instead.'
);
