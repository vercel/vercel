import { promises as fs } from 'node:fs';
import { dirname, join, normalize, relative, sep } from 'node:path';
import { Writable } from 'node:stream';
import semver from 'semver';
import {
  getEnvForPackageManager,
  getNodeVersion,
  runNpmInstall,
  scanParentDirs,
  spawnAsync,
  type Config,
  type Meta,
  type NodeVersion,
  type WorkspaceInstallTarget,
} from '@vercel/build-utils';
import {
  LocalFileSystemDetector,
  resolveWorkspacePackageTargets,
} from '@vercel/fs-detectors';
import { resolveInstallScopeRoot } from './build-concurrency';

/**
 * Builders whose default install is a plain `runNpmInstall()` from the build's
 * directory that skips package manifests already in `meta.runNpmInstallSet`.
 */
const SHARED_INSTALL_BUILDERS = [
  '@vercel/next',
  '@vercel/backends',
  '@vercel/node',
  '@vercel/static-build',
];

/**
 * Frameworks that `@vercel/static-build` patches right before installing,
 * e.g. adding `@nuxtjs/web-vitals` to `package.json`, so their install can't
 * happen ahead of the build.
 */
const PRE_INSTALL_PATCHED_FRAMEWORKS = new Set(['nuxtjs', 'gatsby']);

/** The newest Next.js version that `@vercel/next` builds in legacy mode. */
const LAST_LEGACY_NEXT_VERSION = '7.0.2';

type WorkspaceType = 'npm' | 'pnpm' | 'yarn' | 'bun';

/**
 * How a package manager defines a workspace, and whether its effective
 * configuration lets one install at the workspace root install every
 * workspace member, like the per-build installs would.
 */
interface WorkspaceStrategy {
  definesWorkspace(
    installRoot: string,
    rootPackageJson: unknown
  ): Promise<boolean>;
  installsWholeWorkspace(
    installRoot: string,
    env: NodeJS.ProcessEnv
  ): Promise<boolean>;
  /**
   * Whether one install at the workspace root runs the same lifecycle
   * scripts as installing from each service's package. Assumed when absent.
   */
  runsServiceScripts?(options: {
    rootPackageJsonPath: string;
    servicePackageJsonPaths: ReadonlySet<string>;
  }): Promise<boolean>;
}

function hasWorkspacesField(rootPackageJson: unknown): boolean {
  return Boolean(
    rootPackageJson &&
      typeof rootPackageJson === 'object' &&
      (rootPackageJson as { workspaces?: unknown }).workspaces
  );
}

/**
 * `yarn install` (Classic and modern) and `bun install` install every
 * workspace, wherever in the project they run.
 */
const INSTALLS_EVERY_WORKSPACE: WorkspaceStrategy = {
  async definesWorkspace(_installRoot, rootPackageJson) {
    return hasWorkspacesField(rootPackageJson);
  },
  async installsWholeWorkspace() {
    return true;
  },
};

const WORKSPACE_STRATEGIES: Record<WorkspaceType, WorkspaceStrategy> = {
  pnpm: {
    async definesWorkspace(installRoot) {
      return (
        (await readFileOrNull(join(installRoot, 'pnpm-workspace.yaml'))) !==
        null
      );
    },
    // pnpm resolves `recursive-install` from every source it reads (`.npmrc`
    // files, `pnpm-workspace.yaml`, `npm_config_*` variables), so anything
    // but a clear "on" keeps the per-build installs.
    async installsWholeWorkspace(installRoot, env) {
      const stdout = await captureStdout(
        'pnpm',
        ['config', 'get', 'recursive-install'],
        installRoot,
        env
      );
      return stdout !== null && ['', 'undefined', 'true'].includes(stdout);
    },
  },
  npm: {
    async definesWorkspace(_installRoot, rootPackageJson) {
      return hasWorkspacesField(rootPackageJson);
    },
    // A `workspace` setting (`.npmrc`, `npm_config_workspace`) narrows the
    // install to those workspaces. npm refuses to list its config while one
    // is set, so only a clean, unfiltered listing allows sharing.
    async installsWholeWorkspace(installRoot, env) {
      const stdout = await captureStdout(
        'npm',
        ['config', 'list', '--json'],
        installRoot,
        env
      );
      if (stdout === null) return false;
      try {
        const { workspace } = JSON.parse(stdout);
        return (
          workspace === undefined ||
          workspace === null ||
          (Array.isArray(workspace) && workspace.length === 0)
        );
      } catch {
        return false;
      }
    },
  },
  yarn: {
    ...INSTALLS_EVERY_WORKSPACE,
    // Yarn Classic's `--focus` installs a single workspace from its own
    // directory and refuses to run at the workspace root.
    async installsWholeWorkspace(installRoot, env) {
      return (
        !(await isYarnClassic(installRoot)) ||
        !(await mentionsYarnFocus(installRoot, env))
      );
    },
    // Yarn Classic runs some install scripts only for the package it installs
    // from: the root for a root install, each service's own package for the
    // per-build installs. So the scripts only match when no service other
    // than the root has any, and the root has none unless it is itself a
    // service. Modern Yarn runs the same scripts either way.
    async runsServiceScripts({ rootPackageJsonPath, servicePackageJsonPaths }) {
      if (!(await isYarnClassic(dirname(rootPackageJsonPath)))) return true;
      if (
        !servicePackageJsonPaths.has(rootPackageJsonPath) &&
        (await runsInstallCwdScripts(rootPackageJsonPath))
      ) {
        return false;
      }
      for (const path of servicePackageJsonPaths) {
        if (path === rootPackageJsonPath) continue;
        if (await runsInstallCwdScripts(path)) return false;
      }
      return true;
    },
  },
  bun: INSTALLS_EVERY_WORKSPACE,
};

/** A `.yarnrc` line, outside a comment, that sets `--focus` in any way. */
const YARN_FOCUS_SETTING = /^[^#]*--(?:install\.)?focus\b/m;

/** The rc files Yarn Classic reads for a command run in `cwd`. */
function getYarnRcPaths(cwd: string, env: NodeJS.ProcessEnv): string[] {
  const paths: string[] = [];
  for (let dir = cwd; ; dir = dirname(dir)) {
    paths.unshift(join(dir, '.yarnrc'), join(dir, '.yarnrc.yml'));
    if (dirname(dir) === dir) break;
  }
  if (process.platform !== 'win32') {
    paths.push('/etc/yarn/config', '/etc/yarnrc');
  }
  const home = process.platform === 'win32' ? env.USERPROFILE : env.HOME;
  if (home) {
    paths.push(
      join(home, '.config', 'yarn', 'config'),
      join(home, '.yarn', 'config'),
      join(home, '.yarnrc'),
      join(home, '.yarnrc.yml')
    );
  }
  if (env.YARN_CONFIG) paths.push(env.YARN_CONFIG);
  return paths;
}

/**
 * Whether any rc file Yarn Classic reads for an install at `installRoot` sets
 * `--focus`. Any value counts, so a setting that turns it off still keeps
 * the per-service installs.
 */
async function mentionsYarnFocus(
  installRoot: string,
  env: NodeJS.ProcessEnv
): Promise<boolean> {
  for (const path of getYarnRcPaths(installRoot, env)) {
    const rc = await readFileOrNull(path);
    if (rc !== null && YARN_FOCUS_SETTING.test(rc)) return true;
  }
  return false;
}

/**
 * Whether the workspace installs with Yarn Classic, decided like the build
 * does: a v1 lockfile and no `packageManager` naming Yarn 2 or later.
 */
async function isYarnClassic(installRoot: string): Promise<boolean> {
  const lockfile = await readFileOrNull(join(installRoot, 'yarn.lock'));
  if (lockfile?.includes('__metadata:')) return false;
  const raw = await readFileOrNull(join(installRoot, 'package.json'));
  try {
    const packageManager = JSON.parse(raw ?? '{}')?.packageManager;
    const major = /^yarn@(\d+)/.exec(String(packageManager ?? ''))?.[1];
    return major === undefined || Number(major) < 2;
  } catch {
    return true;
  }
}

/**
 * Scripts Yarn Classic may run for the package it installs from but not for
 * the other workspace packages: it always runs `prepare` and `prepublish`
 * only for the former, and once dependencies are up to date it skips the
 * install hooks of every package but the one it installs from.
 */
const INSTALL_CWD_SCRIPTS = [
  'prepare',
  'prepublish',
  'preinstall',
  'install',
  'postinstall',
];

/**
 * Whether this package has install scripts that Yarn Classic may run only
 * when installing from its directory. A `binding.gyp` gives a package an implicit
 * `node-gyp rebuild` install.
 */
async function runsInstallCwdScripts(
  packageJsonPath: string
): Promise<boolean> {
  return (
    (await hasScripts(packageJsonPath, INSTALL_CWD_SCRIPTS)) ||
    (await readFileOrNull(join(dirname(packageJsonPath), 'binding.gyp'))) !==
      null
  );
}

/** Whether a `package.json` defines any of `names`; unreadable counts too. */
async function hasScripts(
  packageJsonPath: string,
  names: readonly string[]
): Promise<boolean> {
  const raw = await readFileOrNull(packageJsonPath);
  if (raw === null) return true;
  try {
    const scripts = JSON.parse(raw)?.scripts;
    return names.some(name => typeof scripts?.[name] === 'string');
  } catch {
    return true;
  }
}

function isWorkspaceType(cliType: string): cliType is WorkspaceType {
  return cliType in WORKSPACE_STRATEGIES;
}

export interface SharedInstallCandidate<T> {
  build: T;
  /** The builder spec, e.g. `@vercel/next` or `@vercel/node@5.0.0`. */
  builderUse: string;
  /** The service's framework, if it was resolved before the build. */
  framework?: string | null;
  /** Directory the service is built in. */
  serviceDir: string;
  /** Directory the builder runs its dependency install from. */
  installDir: string;
  /** Whether the build keeps the default dependency install. */
  defaultInstall: boolean;
}

export interface SharedWorkspaceInstall<T> {
  installRoot: string;
  builds: T[];
  /** Environment to run the install with, as the builds would. */
  env: NodeJS.ProcessEnv;
  /** `package.json` files whose default installs this install covers. */
  packageJsonPaths: string[];
}

async function readFileOrNull(path: string): Promise<string | null> {
  try {
    return await fs.readFile(path, 'utf8');
  } catch {
    return null;
  }
}

/** Trimmed stdout of a command, or `null` if it fails or times out. */
async function captureStdout(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv
): Promise<string | null> {
  let stdout = '';
  try {
    await spawnAsync(command, args, {
      cwd,
      env,
      timeout: 60_000,
      outputStream: new Writable({
        write(chunk, _encoding, callback) {
          stdout += chunk.toString();
          callback();
        },
      }),
      errorStream: new Writable({
        write(_chunk, _encoding, callback) {
          callback();
        },
      }),
    });
  } catch {
    return null;
  }
  return stdout.trim();
}

function isBuilder(builderUse: string, name: string): boolean {
  return builderUse === name || builderUse.startsWith(`${name}@`);
}

function canShareInstall(candidate: SharedInstallCandidate<unknown>): boolean {
  if (!candidate.defaultInstall) return false;
  if (isBuilder(candidate.builderUse, '@vercel/static-build')) {
    return (
      typeof candidate.framework === 'string' &&
      !PRE_INSTALL_PATCHED_FRAMEWORKS.has(candidate.framework)
    );
  }
  return SHARED_INSTALL_BUILDERS.some(name =>
    isBuilder(candidate.builderUse, name)
  );
}

async function usesLegacyNext(installDir: string): Promise<boolean> {
  const raw = await readFileOrNull(join(installDir, 'package.json'));
  if (raw === null) return false;
  let range: unknown;
  try {
    const pkg = JSON.parse(raw);
    range = pkg?.dependencies?.next ?? pkg?.devDependencies?.next;
  } catch {
    return false;
  }
  return (
    typeof range === 'string' &&
    semver.validRange(range) !== null &&
    semver.intersects(range, `<=${LAST_LEGACY_NEXT_VERSION}`)
  );
}

/**
 * Find npm, pnpm, Yarn, and Bun workspaces whose services can share one
 * install, so their builds can run concurrently instead of queueing behind
 * each other's installs.
 *
 * A workspace only qualifies when every candidate in it keeps the default
 * install of a supported builder, the services build in distinct directories
 * on the same Node.js version, and one install at the workspace root installs
 * every service's dependencies. Anything else keeps the per-build installs.
 */
export async function planSharedWorkspaceInstalls<T>({
  candidates,
  repoRootPath,
  config,
  meta,
  projectCreatedAt,
  workspaceInstallTargets = [],
  onSkip,
}: {
  candidates: readonly SharedInstallCandidate<T>[];
  repoRootPath: string;
  /** Build config used to pick the Node.js version for the install. */
  config: Config;
  meta: Meta;
  projectCreatedAt?: number;
  workspaceInstallTargets?: readonly WorkspaceInstallTarget[];
  /** Called with why a workspace with several services keeps their installs. */
  onSkip?: (installRoot: string, reason: string) => void;
}): Promise<SharedWorkspaceInstall<T>[]> {
  const groups = new Map<string, SharedInstallCandidate<T>[]>();
  for (const candidate of candidates) {
    const installRoot = await resolveInstallScopeRoot({
      toolchain: 'node',
      serviceDir: candidate.serviceDir,
      ceilingDir: repoRootPath,
    });
    const group = groups.get(installRoot) ?? [];
    group.push(candidate);
    groups.set(installRoot, group);
  }

  const installs: SharedWorkspaceInstall<T>[] = [];
  for (const [installRoot, group] of groups) {
    const install = await planGroup({
      installRoot,
      group,
      repoRootPath,
      config,
      meta,
      projectCreatedAt,
      targetPaths: new Set(
        workspaceInstallTargets
          .filter(
            target =>
              target.installRoot &&
              normalize(target.installRoot) === installRoot
          )
          .map(target => normalize(target.packageJsonPath))
      ),
    });
    if (typeof install === 'string') onSkip?.(installRoot, install);
    else if (install) installs.push(install);
  }
  return installs;
}

function describeService(
  candidate: SharedInstallCandidate<unknown>,
  repoRootPath: string
): string {
  return `"${relative(repoRootPath, candidate.serviceDir) || '.'}"`;
}

/** Why a candidate's builder can't use a shared install, if it can't. */
function getUnsharedInstallReason(
  candidate: SharedInstallCandidate<unknown>,
  repoRootPath: string
): string | undefined {
  if (canShareInstall(candidate)) return undefined;
  const service = describeService(candidate, repoRootPath);
  if (!candidate.defaultInstall) {
    return `${service} has its own install command`;
  }
  if (isBuilder(candidate.builderUse, '@vercel/static-build')) {
    return typeof candidate.framework === 'string'
      ? `${service} uses ${candidate.framework}, whose build changes package.json before installing`
      : `${service} has no detected framework`;
  }
  return `${service} is built by ${candidate.builderUse}, which runs its own install`;
}

async function planGroup<T>({
  installRoot,
  group,
  repoRootPath,
  config,
  meta,
  projectCreatedAt,
  targetPaths,
}: {
  installRoot: string;
  group: SharedInstallCandidate<T>[];
  repoRootPath: string;
  config: Config;
  meta: Meta;
  projectCreatedAt?: number;
  targetPaths: Set<string>;
}): Promise<SharedWorkspaceInstall<T> | string | undefined> {
  const [first] = group;
  // A lone service has no install to share.
  if (!first || group.length < 2) return undefined;
  for (const candidate of group) {
    const reason = getUnsharedInstallReason(candidate, repoRootPath);
    if (reason) return reason;
  }
  const serviceDirs = new Set(group.map(c => normalize(c.serviceDir)));
  if (serviceDirs.size !== group.length) {
    return 'several services build from the same directory';
  }

  const rootPackageJsonPath = join(installRoot, 'package.json');
  const rawRootPackageJson = await readFileOrNull(rootPackageJsonPath);
  let rootPackageJson: unknown;
  try {
    rootPackageJson =
      rawRootPackageJson === null ? null : JSON.parse(rawRootPackageJson);
  } catch {
    rootPackageJson = null;
  }
  if (rootPackageJson === null) {
    return 'the workspace root has no readable package.json';
  }

  const packageJsonPaths = new Set([rootPackageJsonPath]);
  const servicePackageJsonPaths = new Set<string>();
  let workspaceType: WorkspaceType | undefined;
  for (const candidate of group) {
    const service = describeService(candidate, repoRootPath);
    if (
      isBuilder(candidate.builderUse, '@vercel/next') &&
      (await usesLegacyNext(candidate.installDir))
    ) {
      return `${service} uses a legacy Next.js version`;
    }
    const { cliType, lockfilePath, packageJsonPath } = await scanParentDirs(
      candidate.installDir,
      false,
      repoRootPath
    );
    if (!isWorkspaceType(cliType)) {
      return `${service} installs with ${cliType}, which doesn't support a shared install`;
    }
    if (workspaceType !== undefined && cliType !== workspaceType) {
      return 'the services install with different package managers';
    }
    if (
      !lockfilePath ||
      normalize(dirname(lockfilePath)) !== installRoot ||
      !packageJsonPath
    ) {
      return `${service} doesn't install from the workspace root's lockfile`;
    }
    workspaceType = cliType;
    packageJsonPaths.add(normalize(packageJsonPath));
    servicePackageJsonPaths.add(normalize(packageJsonPath));
  }
  if (!workspaceType) return undefined;
  const strategy = WORKSPACE_STRATEGIES[workspaceType];
  if (!(await strategy.definesWorkspace(installRoot, rootPackageJson))) {
    return `the workspace root doesn't define a ${workspaceType} workspace`;
  }
  if (
    strategy.runsServiceScripts &&
    !(await strategy.runsServiceScripts({
      rootPackageJsonPath,
      servicePackageJsonPaths,
    }))
  ) {
    return `a ${workspaceType} install at the workspace root would run different lifecycle scripts than each service's own install`;
  }

  // A root install skips packages outside the workspace patterns, so every
  // service's package must be a workspace member. Bun also fails a root
  // install over a member without a name, which an install from the member's
  // own directory doesn't.
  const memberDirs = Array.from(packageJsonPaths)
    .filter(path => path !== rootPackageJsonPath)
    .map(path => relative(installRoot, dirname(path)));
  if (memberDirs.length > 0) {
    const members = await resolveWorkspacePackageTargets({
      fs: new LocalFileSystemDetector(installRoot),
      targetPaths: memberDirs,
      type: workspaceType,
    });
    if (!members) return 'a service is not a member of the workspace';
    if (
      workspaceType === 'bun' &&
      members.some(member => !member.isRoot && !member.name)
    ) {
      return "a service's package has no name";
    }
  }

  // Workspace-scoped installs only install their targets, so every build must
  // install from a target for the shared install to cover it.
  if (targetPaths.size > 0) {
    for (const path of packageJsonPaths) {
      if (!targetPaths.has(path)) {
        return 'the workspace-scoped install would not cover every service';
      }
    }
    for (const path of targetPaths) packageJsonPaths.add(path);
  }

  // A build's own install also reads package-manager config from the
  // directories between it and the workspace root (e.g. a service `.yarnrc`
  // with `production false`), which an install at the root never sees.
  for (const candidate of group) {
    const configPath = await findMemberPackageManagerConfig(
      candidate.installDir,
      installRoot
    );
    if (configPath) {
      return `${describeService(candidate, repoRootPath)} has its own package-manager config (${relative(repoRootPath, configPath)})`;
    }
  }

  // Each build installs with its own Node.js version, so one install can only
  // stand in for builds that agree on it.
  let nodeVersion: NodeVersion | undefined;
  for (const candidate of group) {
    const candidateVersion = await getNodeVersion(
      getNodeVersionDir(candidate),
      undefined,
      config,
      meta
    );
    if (nodeVersion && candidateVersion.runtime !== nodeVersion.runtime) {
      return `the services need different Node.js versions (${nodeVersion.range} and ${candidateVersion.range})`;
    }
    nodeVersion = candidateVersion;
  }

  const env = await getInstallEnv({
    installRoot,
    nodeVersion: nodeVersion!,
    projectCreatedAt,
  });
  if (!(await strategy.installsWholeWorkspace(installRoot, env))) {
    return `couldn't confirm that a ${workspaceType} install at the workspace root installs every service`;
  }

  return {
    installRoot,
    builds: group.map(c => c.build),
    env,
    packageJsonPaths: Array.from(packageJsonPaths),
  };
}

/**
 * The directory a builder resolves its Node.js version from: `@vercel/backends`
 * uses the service directory, the other builders the entrypoint's directory.
 */
function getNodeVersionDir(candidate: SharedInstallCandidate<unknown>): string {
  return isBuilder(candidate.builderUse, '@vercel/backends')
    ? candidate.serviceDir
    : candidate.installDir;
}

// Bun reads only the root `bunfig.toml` during an install, from either
// directory, so a service's own `bunfig.toml` changes nothing.
const PACKAGE_MANAGER_CONFIG_FILES = ['.npmrc', '.yarnrc', '.yarnrc.yml'];

/**
 * The first package-manager config file in a directory from `installDir` up
 * to (not including) `installRoot`, if there is one.
 */
async function findMemberPackageManagerConfig(
  installDir: string,
  installRoot: string
): Promise<string | undefined> {
  let dir = normalize(installDir);
  while (dir.startsWith(installRoot + sep)) {
    for (const file of PACKAGE_MANAGER_CONFIG_FILES) {
      const path = join(dir, file);
      if ((await readFileOrNull(path)) !== null) return path;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

async function getInstallEnv({
  installRoot,
  nodeVersion,
  projectCreatedAt,
}: {
  installRoot: string;
  nodeVersion: NodeVersion;
  projectCreatedAt?: number;
}): Promise<NodeJS.ProcessEnv> {
  const {
    cliType,
    lockfileVersion,
    packageJsonPackageManager,
    packageJsonDevEngines,
    turboSupportsCorepackHome,
  } = await scanParentDirs(installRoot, true);
  return getEnvForPackageManager({
    cliType,
    lockfileVersion,
    packageJsonPackageManager,
    packageJsonDevEngines,
    nodeVersion,
    env: process.env,
    turboSupportsCorepackHome,
    projectCreatedAt,
  });
}

/**
 * Run a planned workspace install, then record the package manifests it
 * covers in `meta.runNpmInstallSet` so the builds skip their own installs.
 */
export async function runSharedWorkspaceInstall<T>({
  install,
  meta,
  projectCreatedAt,
  workspaceInstallTargets = [],
}: {
  install: SharedWorkspaceInstall<T>;
  meta: Meta;
  projectCreatedAt?: number;
  workspaceInstallTargets?: WorkspaceInstallTarget[];
}): Promise<void> {
  // A scratch `meta` so a failed install never marks anything as installed.
  await runNpmInstall(
    install.installRoot,
    [],
    { env: install.env },
    { runNpmInstallSet: new Set<string>() },
    projectCreatedAt,
    undefined,
    { targets: workspaceInstallTargets }
  );

  const installed =
    meta.runNpmInstallSet instanceof Set
      ? (meta.runNpmInstallSet as Set<string>)
      : new Set<string>();
  for (const path of install.packageJsonPaths) installed.add(path);
  meta.runNpmInstallSet = installed;
}
