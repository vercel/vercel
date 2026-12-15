import { promises as fs } from 'node:fs';
import { dirname, join, normalize, sep } from 'node:path';
import { readConfigFile } from '@vercel/build-utils';

/**
 * Run `fn` over `items` with at most `limit` in flight.
 *
 * The first error is rethrown, and later errors go to
 * `onSecondaryError`.
 */
export async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T, enqueue: (item: T) => void) => Promise<void>,
  onSecondaryError?: (err: unknown, item: T) => void
): Promise<void> {
  const queue = [...items];
  const max = Math.max(limit, 1);
  let active = 0;
  let failed = false;
  let firstError: unknown;
  await new Promise<void>(finish => {
    const enqueue = (item: T): void => {
      queue.push(item);
      pump();
    };
    const pump = (): void => {
      while (active < max && queue.length > 0 && !failed) {
        const item = queue.shift()!;
        active++;
        fn(item, enqueue).then(
          () => {
            active--;
            pump();
          },
          err => {
            active--;
            if (failed) {
              onSecondaryError?.(err, item);
            } else {
              failed = true;
              firstError = err;
            }
            pump();
          }
        );
      }
      if (active === 0) finish();
    };
    pump();
  });
  if (failed) throw firstError;
}

/**
 * Create the inner install-scope key (toolchain, install directory, install command)
 * used to dedup installs so builds sharing it run the same install in the same place,
 * so after the sub-scope's leader the rest can skip it.
 */
export function getInstallScopeKey({
  toolchain,
  installDirectory,
  installCommand,
}: {
  toolchain: string;
  installDirectory: string;
  installCommand: string | null | undefined;
}): string {
  return JSON.stringify([
    toolchain,
    normalize(installDirectory),
    typeof installCommand === 'string'
      ? ['cmd', installCommand.trim()]
      : 'default',
  ]);
}

const NODE_LOCKFILES = [
  'pnpm-lock.yaml',
  'yarn.lock',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'bun.lock',
  'bun.lockb',
  'vlt-lock.json',
];

/** Whether a `pyproject.toml` defines a uv workspace, in any TOML form. */
async function isUvWorkspaceRoot(pyprojectPath: string): Promise<boolean> {
  if (!(await fileExists(pyprojectPath))) return false;
  const pyproject = await readConfigFile<{
    tool?: { uv?: { workspace?: unknown } };
  }>(pyprojectPath, { silent: true });
  // An unparseable manifest can't rule out a workspace, so group by it.
  return pyproject === null || pyproject.tool?.uv?.workspace !== undefined;
}

/** Whether a `vlt.json` declares workspaces. */
async function isVltWorkspaceRoot(vltJsonPath: string): Promise<boolean> {
  if (!(await fileExists(vltJsonPath))) return false;
  try {
    const vltJson = JSON.parse(await fs.readFile(vltJsonPath, 'utf8'));
    return !vltJson || typeof vltJson !== 'object' || 'workspaces' in vltJson;
  } catch {
    return true;
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await fs.stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Toolchains whose installs only mutate the service's own directory,
 * so cross-directory services may build concurrently.
 */
const SERVICE_DIR_TOOLCHAINS = new Set(['go', 'ruby', 'rust', 'container']);

/**
 * Resolve the outer install scope root for a service directory which is
 * the directory a package manager invoked from `serviceDir` actually operates on.
 */
export async function resolveInstallScopeRoot({
  toolchain,
  serviceDir,
  ceilingDir,
}: {
  toolchain: string;
  serviceDir: string;
  ceilingDir: string;
}): Promise<string> {
  if (toolchain !== 'node' && toolchain !== 'python') {
    return SERVICE_DIR_TOOLCHAINS.has(toolchain)
      ? normalize(serviceDir)
      : normalize(ceilingDir);
  }

  const ceiling = normalize(ceilingDir);
  let dir = normalize(serviceDir);
  // Bail if the walk can't stop at the ceiling: it would escape toward the
  // filesystem root and pick up unrelated markers (e.g. $HOME/package.json).
  if (dir !== ceiling && !dir.startsWith(ceiling + sep)) {
    return dir;
  }

  let nearestLockfileDir: string | undefined;
  let nearestPackageJsonDir: string | undefined;
  let done = false;
  while (!done) {
    if (toolchain === 'node') {
      if (nearestLockfileDir === undefined) {
        for (const lockfile of NODE_LOCKFILES) {
          if (await fileExists(join(dir, lockfile))) {
            nearestLockfileDir = dir;
            break;
          }
        }
      }
      if (await fileExists(join(dir, 'pnpm-workspace.yaml'))) return dir;
      if (await isVltWorkspaceRoot(join(dir, 'vlt.json'))) return dir;
      try {
        const pkg = JSON.parse(
          await fs.readFile(join(dir, 'package.json'), 'utf8')
        );
        if (pkg && typeof pkg === 'object') {
          if ('workspaces' in pkg) return dir;
          nearestPackageJsonDir ??= dir;
        }
      } catch {
        // no package.json here (or unparseable), so keep walking
      }
    } else if (await isUvWorkspaceRoot(join(dir, 'pyproject.toml'))) {
      return dir;
    }
    const parent = dirname(dir);
    done = dir === ceiling || parent === dir;
    dir = parent;
  }
  return nearestLockfileDir ?? nearestPackageJsonDir ?? normalize(serviceDir);
}

/** A build's resolved two-level install scope. */
export interface InstallScope {
  /**
   * Toolchain-qualified install root as Serialization boundary where 2 builds
   * with different outer keys may install concurrently.
   */
  outerKey: string;
  /**
   * Dedup unit, after this sub-scope's leader, its remaining builds'
   * installs are no-ops.
   */
  innerKey: string;
  /**
   * Whether this sub-scope's non-leader builds may fan out concurrently once
   * the leader finishes: their installs no longer write anything the scope
   * shares (a Node install becomes a no-op, a uv member installs into its
   * own environment).
   */
  siblingsSkipInstall: boolean;
  /**
   * This build's install writes nothing the scope shares (its dependencies
   * were installed before the builds started, or it installs into its own
   * environment). Builds of a scope run independently only when every build
   * in it is preinstalled.
   */
  preinstalled?: boolean;
}

export interface RunBuildsWithConcurrencyOptions<T> {
  builds: readonly T[];
  concurrency: number;
  /** Whether a build may run in a forked worker. */
  isEligible(build: T): boolean;
  /** Only called for eligible builds when `forceSingleChain` is false. */
  resolveScope(build: T): Promise<InstallScope>;
  /**
   * Run every eligible build on one chain for builds that read shared state
   * from siblings writes.
   */
  forceSingleChain: boolean;
  runBuild(build: T, concurrent: boolean): Promise<void>;
  log(message: string): void;
  reportSecondaryError(err: unknown, build: T): void;
}

/**
 * The build scheduler that runs builds concurrently while installs sharing a
 * scope stay serialized.
 *
 * Ineligible builds run sequentially after the parallel phase, matching their
 * `sortBuilders` position.
 */
export async function runBuildsWithConcurrency<T>({
  builds,
  concurrency,
  isEligible,
  resolveScope,
  forceSingleChain,
  runBuild,
  log,
  reportSecondaryError,
}: RunBuildsWithConcurrencyOptions<T>): Promise<void> {
  if (concurrency <= 1) {
    for (const build of builds) {
      await runBuild(build, false);
    }
    return;
  }

  const parallelBuilds: T[] = [];
  const sequentialBuilds: T[] = [];
  for (const build of builds) {
    (isEligible(build) ? parallelBuilds : sequentialBuilds).push(build);
  }

  if (parallelBuilds.length > 0) {
    let chains: T[][];
    let siblingsOf: Map<T, T[]>;
    let scopeCount: number;
    if (forceSingleChain) {
      chains = [parallelBuilds];
      siblingsOf = new Map();
      scopeCount = 1;
    } else {
      const scopeByBuild = new Map<T, InstallScope>();
      for (const build of parallelBuilds) {
        scopeByBuild.set(build, await resolveScope(build));
      }
      ({ chains, siblingsOf } = groupIntoScopeChains(
        parallelBuilds,
        build => scopeByBuild.get(build)!
      ));
      scopeCount = new Set(
        Array.from(scopeByBuild.values(), scope => scope.outerKey)
      ).size;
    }

    // A chain runs one build at a time; a leader's deferred siblings run side
    // by side once it finishes.
    const atOnce = Math.min(
      concurrency,
      chains.reduce(
        (sum, chain) =>
          sum + Math.max(1, siblingsOf.get(chain[0]!)?.length ?? 0),
        0
      )
    );
    log(
      `Running ${parallelBuilds.length} builds across ${scopeCount} install scope${scopeCount === 1 ? '' : 's'}, up to ${atOnce} at a time (concurrency ${concurrency})`
    );
    let abortedRun = false;
    const activeBuildOfChain = new Map<T[], T>();

    // Chains run concurrently, builds within a chain sequentially. When a
    // build with deferred siblings finishes, their installs no longer write
    // shared state (e.g. its meta merge-back made Node installs no-ops), so
    // they join the pool as single-build chains.
    await runWithConcurrency(
      chains,
      concurrency,
      async (chain, enqueue) => {
        for (const build of chain) {
          if (abortedRun) return;
          activeBuildOfChain.set(chain, build);
          try {
            await runBuild(build, true);
          } catch (err) {
            abortedRun = true;
            throw err;
          }
          const siblings = siblingsOf.get(build);
          if (siblings) {
            for (const sibling of siblings) enqueue([sibling]);
          }
        }
      },
      (err, chain) => {
        const build = activeBuildOfChain.get(chain);
        if (build !== undefined) reportSecondaryError(err, build);
      }
    );
  }

  // In-process-only builds run AFTER the parallel phase.
  for (const build of sequentialBuilds) {
    await runBuild(build, false);
  }
}

/**
 * Group items into install-scope chains.
 *
 * `chains` holds one entry per OUTER scope in first-seen order, or one
 * single-item chain per item of a scope whose items are all preinstalled,
 * `siblingsOf` maps a leader to the deferred siblings, so they are runnable
 * as soon as that leader finishes.
 *
 * Siblings skip their install but still read the dependencies their leader
 * installed, so they only fan out when their leader is the only build in the
 * outer scope that installs. Otherwise a later install in the same scope
 * could rewrite (or prune) those dependencies mid-build, and the scope keeps
 * every build on its chain in order, as a sequential build would.
 */
export function groupIntoScopeChains<T>(
  items: readonly T[],
  scopeOf: (item: T) => InstallScope
): { chains: T[][]; siblingsOf: Map<T, T[]> } {
  // Outer scopes, in first-seen order.
  const groupByOuter = new Map<string, T[]>();
  const scopes = new Map<T, InstallScope>();
  for (const item of items) {
    const scope = scopeOf(item);
    scopes.set(item, scope);
    const group = groupByOuter.get(scope.outerKey) ?? [];
    group.push(item);
    groupByOuter.set(scope.outerKey, group);
  }

  const chains: T[][] = [];
  const siblingsOf = new Map<T, T[]>();
  for (const group of groupByOuter.values()) {
    // Preinstalled builds only run independently when nothing else in their
    // scope installs; one install would still rewrite what they read.
    if (group.every(item => scopes.get(item)!.preinstalled)) {
      for (const item of group) chains.push([item]);
      continue;
    }
    const [leader, ...rest] = group as [T, ...T[]];
    const leaderScope = scopes.get(leader)!;
    const onlyLeaderInstalls = rest.every(item => {
      const scope = scopes.get(item)!;
      return (
        scope.innerKey === leaderScope.innerKey && scope.siblingsSkipInstall
      );
    });
    if (onlyLeaderInstalls && rest.length > 0) {
      chains.push([leader]);
      siblingsOf.set(leader, rest);
    } else {
      chains.push(group);
    }
  }
  return { chains, siblingsOf };
}
