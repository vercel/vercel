import { promises as fs } from 'node:fs';
import { dirname, join, normalize, relative, resolve, sep } from 'node:path';
import minimatch from 'minimatch';
import { parse as parseToml } from 'smol-toml';
import { readConfigFile } from '@vercel/build-utils';
import { resolveInstallScopeRoot } from './build-concurrency';

/** `pyproject.toml` scripts `@vercel/python` runs instead of its own install. */
const INSTALL_SCRIPTS = ['vercel-install', 'now-install', 'install'];

/** `pyproject.toml` scripts `@vercel/python` runs as the build step. */
const BUILD_SCRIPTS = ['vercel-build', 'now-build', 'build'];

/**
 * A command that runs uv, which may lock or sync the workspace (e.g. `uv run`
 * re-locks a stale `uv.lock`) while another build reads it. A command can
 * still run uv through a script of its own, which this can't see.
 */
const RUNS_UV = /\buv\b/i;

/** Python manifests `@vercel/python` can install a service from. */
const PYTHON_MANIFESTS = [
  'pyproject.toml',
  'Pipfile.lock',
  'Pipfile',
  'requirements.frozen.txt',
  'requirements-frozen.txt',
  'requirements.txt',
  'requirements.in',
  join('requirements', 'prod.txt'),
];

interface Pyproject {
  project?: {
    name?: unknown;
    dependencies?: unknown;
    'optional-dependencies'?: unknown;
    dynamic?: unknown;
  };
  'dependency-groups'?: unknown;
  'build-system'?: {
    requires?: unknown;
    'build-backend'?: unknown;
    'backend-path'?: unknown;
  };
  tool?: {
    vercel?: { scripts?: Record<string, unknown> };
    hatch?: unknown;
    uv?: {
      package?: unknown;
      sources?: Record<string, unknown>;
      workspace?: { members?: unknown; exclude?: unknown };
      'dev-dependencies'?: unknown;
      'override-dependencies'?: unknown;
      'constraint-dependencies'?: unknown;
      'build-constraint-dependencies'?: unknown;
      'extra-build-dependencies'?: unknown;
    };
  };
}

interface UvLock {
  package?: unknown;
}

interface UvLockPackage {
  name?: unknown;
  source?: Record<string, unknown>;
  dependencies?: unknown;
  'optional-dependencies'?: unknown;
  'dev-dependencies'?: unknown;
}

function readPyproject(path: string): Promise<Pyproject | null> {
  return readConfigFile<Pyproject>(path, { silent: true });
}

/** PEP 503 package name normalization. */
function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

/** Every string nested in a TOML value. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === 'object') {
    return Object.values(value).flatMap(strings);
  }
  return [];
}

/** Whether a TOML value has any of `keys` at any depth. */
function hasAnyKey(value: unknown, keys: readonly string[]): boolean {
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(
    ([key, nested]) => keys.includes(key) || hasAnyKey(nested, keys)
  );
}

/**
 * Whether building a service's own project can't pull in packages its
 * manifest doesn't show. uv builds the project unless it's virtual, and a
 * build backend may then request more build requirements (setuptools
 * `setup_requires`, Hatch hooks, …), which could be a local package built in
 * its source directory. Only backends that never add any qualify.
 */
async function buildsWithoutExtraRequirements(
  pyproject: Pyproject,
  serviceDir: string
): Promise<boolean> {
  const buildSystem = pyproject['build-system'];
  const isPackage = pyproject.tool?.uv?.package ?? buildSystem !== undefined;
  if (isPackage === false) return true;
  // An in-tree backend can reuse any module name.
  if (buildSystem?.['backend-path'] !== undefined) return false;
  switch (buildSystem?.['build-backend']) {
    case 'uv_build':
    case 'flit_core.buildapi':
      return true;
    case 'hatchling.build': {
      // Hatch adds build requirements through its build `dependencies`
      // settings and through hooks.
      const hatch = pyproject.tool?.hatch as
        | { build?: unknown; metadata?: unknown }
        | undefined;
      return (
        !hasAnyKey(hatch?.build, ['dependencies', 'hooks']) &&
        !hasAnyKey(hatch?.metadata, ['hooks']) &&
        !(await exists(join(serviceDir, 'hatch.toml'))) &&
        !(await exists(join(serviceDir, 'hatch_build.py')))
      );
    }
    default:
      return false;
  }
}

/**
 * Whether a manifest leaves its dependencies to its build backend
 * (`project.dynamic`), so they can't be read from it. Unreadable counts too.
 */
function hasDynamicDependencies(pyproject: Pyproject | null): boolean {
  if (!pyproject) return true;
  const dynamic = pyproject.project?.dynamic;
  return (
    Array.isArray(dynamic) &&
    dynamic.some(
      field => field === 'dependencies' || field === 'optional-dependencies'
    )
  );
}

/** A PEP 508 direct reference to a local file or directory. */
const LOCAL_DIRECT_REFERENCE = /@\s*(?:file:|\.{0,2}[\\/]|[A-Za-z]:[\\/])/;

/**
 * Whether a manifest installs any package from a local directory: through
 * `[tool.uv.sources]` (another workspace member, a path, or a `file:` URL),
 * or a direct reference in any requirement. uv builds such a package in its
 * source directory, so builds sharing it can't run at the same time.
 */
function usesLocalPackages(pyproject: Pyproject): boolean {
  const hasLocalSource = Object.values(pyproject.tool?.uv?.sources ?? {}).some(
    entry =>
      (Array.isArray(entry) ? entry : [entry]).some(
        source =>
          Boolean(source) &&
          typeof source === 'object' &&
          ('workspace' in source ||
            'path' in source ||
            /^file:/i.test(String((source as { url?: unknown }).url ?? '')))
      )
  );
  const uv = pyproject.tool?.uv;
  const requirements = strings([
    pyproject.project?.dependencies,
    pyproject.project?.['optional-dependencies'],
    pyproject['dependency-groups'],
    pyproject['build-system']?.requires,
    uv?.['dev-dependencies'],
    uv?.['override-dependencies'],
    uv?.['constraint-dependencies'],
    uv?.['build-constraint-dependencies'],
    uv?.['extra-build-dependencies'],
  ]);
  return (
    hasLocalSource ||
    requirements.some(requirement => LOCAL_DIRECT_REFERENCE.test(requirement))
  );
}

/**
 * Whether a workspace lockfile resolves any package that is built from a
 * local directory and that more than one service could build: a local
 * package other than the services' own projects that something depends on,
 * or a service another service depends on. Unreadable lockfiles count too.
 */
async function lockSharesLocalPackages(
  root: string,
  serviceDirs: Set<string>
): Promise<boolean> {
  let lock: UvLock;
  try {
    lock = parseToml(await fs.readFile(join(root, 'uv.lock'), 'utf8'));
  } catch {
    return true;
  }
  if (!Array.isArray(lock.package)) return true;
  const packages = lock.package.filter(
    (pkg): pkg is UvLockPackage =>
      Boolean(pkg) && typeof pkg === 'object' && typeof pkg.name === 'string'
  );
  const serviceNames = new Set<string>();
  const sharedLocalNames = new Set<string>();
  for (const pkg of packages) {
    const name = normalizeName(pkg.name as string);
    for (const kind of ['directory', 'editable', 'path', 'virtual']) {
      const sourcePath = pkg.source?.[kind];
      if (typeof sourcePath !== 'string') continue;
      if (serviceDirs.has(resolve(root, sourcePath))) {
        serviceNames.add(name);
      } else if (kind !== 'virtual') {
        sharedLocalNames.add(name);
      }
    }
  }
  for (const pkg of packages) {
    const self = normalizeName(pkg.name as string);
    const dependencyNames = [
      pkg.dependencies,
      pkg['optional-dependencies'],
      pkg['dev-dependencies'],
    ].flatMap(value =>
      (Array.isArray(value) ? [value] : Object.values(value ?? {})).flatMap(
        list =>
          Array.isArray(list)
            ? list.flatMap(dep =>
                dep && typeof dep.name === 'string'
                  ? [normalizeName(dep.name)]
                  : []
              )
            : []
      )
    );
    for (const dependency of dependencyNames) {
      if (sharedLocalNames.has(dependency)) return true;
      if (serviceNames.has(dependency) && dependency !== self) return true;
    }
  }
  return false;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

/** Whether the workspace's `members` and `exclude` patterns include `dir`. */
function isWorkspaceMember(
  workspace: { members?: unknown; exclude?: unknown },
  root: string,
  dir: string
): boolean {
  const path = relative(root, dir).split(sep).join('/');
  const matches = (pattern: string) =>
    minimatch(path, pattern.replace(/^\.\//, '').replace(/\/$/, ''));
  return (
    stringList(workspace.members).some(matches) &&
    !stringList(workspace.exclude).some(matches)
  );
}

export interface UvWorkspaceCandidate<T> {
  build: T;
  /** The builder spec, e.g. `@vercel/python`. */
  builderUse: string;
  /** Directory the service is built in. */
  serviceDir: string;
  /** Directory of the service's entrypoint. */
  entrypointDir: string;
  /** Whether the build keeps the default dependency install. */
  defaultInstall: boolean;
  /** The service's own build command, if it has one. */
  buildCommand?: string | null;
}

export interface UvWorkspaceBuilds<T> {
  /**
   * Builds that may run alongside any other build of their workspace: the
   * workspace lockfile already exists, so none of them writes shared files.
   */
  independent: Set<T>;
  /**
   * Builds that share one install scope per workspace: the first one locks
   * the workspace, after which the rest no longer write shared files and may
   * run alongside each other.
   */
  lockedByFirst: Set<T>;
}

async function exists(path: string): Promise<boolean> {
  try {
    await fs.stat(path);
    return true;
  } catch {
    return false;
  }
}

function isPythonBuilder(builderUse: string): boolean {
  return (
    builderUse === '@vercel/python' || builderUse.startsWith('@vercel/python@')
  );
}

/**
 * Whether a service installs its own uv workspace member the default way:
 * its own `pyproject.toml` (not one converted from other manifests, which
 * `@vercel/python` writes into the workspace), no install script, no
 * packages from local directories, and no other Python manifest between its
 * entrypoint and the service directory.
 */
async function installsOwnMember(
  candidate: UvWorkspaceCandidate<unknown>
): Promise<boolean> {
  if (!candidate.defaultInstall || !isPythonBuilder(candidate.builderUse)) {
    return false;
  }
  const serviceDir = normalize(candidate.serviceDir);
  let dir = normalize(candidate.entrypointDir);
  if (dir !== serviceDir && !dir.startsWith(serviceDir + sep)) return false;
  while (dir !== serviceDir) {
    for (const manifest of PYTHON_MANIFESTS) {
      if (await exists(join(dir, manifest))) return false;
    }
    dir = dirname(dir);
  }
  const pyprojectPath = join(serviceDir, 'pyproject.toml');
  if (!(await exists(pyprojectPath))) return false;
  const pyproject = await readPyproject(pyprojectPath);
  if (!pyproject || typeof pyproject.project?.name !== 'string') return false;
  if (usesLocalPackages(pyproject)) return false;
  if (!(await buildsWithoutExtraRequirements(pyproject, serviceDir))) {
    return false;
  }
  const scripts = pyproject.tool?.vercel?.scripts ?? {};
  if (INSTALL_SCRIPTS.some(name => Boolean(scripts[name]))) return false;
  const buildCommands = [
    candidate.buildCommand,
    ...BUILD_SCRIPTS.map(name => scripts[name]),
  ];
  return !buildCommands.some(
    command => typeof command === 'string' && RUNS_UV.test(command)
  );
}

/**
 * Find Python services in uv workspaces whose builds don't need to wait for
 * each other: each one installs its own workspace member into its own
 * virtual environment, so they only share the workspace lockfile.
 *
 * A workspace only qualifies when every Python build in it installs its own
 * member the default way from a distinct service directory, and no package
 * is installed from a local directory (such as a shared workspace library),
 * which concurrent builds would build in the same place. Anything else keeps
 * its builds in order, one at a time.
 */
export async function planUvWorkspaceBuilds<T>({
  candidates,
  repoRootPath,
}: {
  candidates: readonly UvWorkspaceCandidate<T>[];
  repoRootPath: string;
}): Promise<UvWorkspaceBuilds<T>> {
  const groups = new Map<string, UvWorkspaceCandidate<T>[]>();
  for (const candidate of candidates) {
    const root = await resolveInstallScopeRoot({
      toolchain: 'python',
      serviceDir: candidate.serviceDir,
      ceilingDir: repoRootPath,
    });
    const group = groups.get(root) ?? [];
    group.push(candidate);
    groups.set(root, group);
  }

  const independent = new Set<T>();
  const lockedByFirst = new Set<T>();
  for (const [root, group] of groups) {
    if (group.length < 2) continue;
    const serviceDirs = new Set(group.map(c => normalize(c.serviceDir)));
    if (serviceDirs.size !== group.length || serviceDirs.has(root)) continue;
    // Workspace sources declared at the root apply to every member.
    const rootPyproject = await readPyproject(join(root, 'pyproject.toml'));
    const workspace = rootPyproject?.tool?.uv?.workspace;
    if (!rootPyproject || !workspace || usesLocalPackages(rootPyproject)) {
      continue;
    }
    if (
      ![...serviceDirs].every(dir => isWorkspaceMember(workspace, root, dir))
    ) {
      continue;
    }
    const eligible = await Promise.all(group.map(installsOwnMember));
    if (!eligible.every(Boolean)) continue;
    if (await exists(join(root, 'uv.lock'))) {
      // The lockfile shows every local package the services resolve to,
      // including ones only reachable through other packages.
      if (await lockSharesLocalPackages(root, serviceDirs)) continue;
      for (const candidate of group) independent.add(candidate.build);
    } else {
      // Without a lockfile only the manifests show the local packages, and
      // dependencies a build backend supplies don't appear in them.
      const pyprojects = await Promise.all(
        [...serviceDirs].map(dir => readPyproject(join(dir, 'pyproject.toml')))
      );
      if ([rootPyproject, ...pyprojects].some(hasDynamicDependencies)) {
        continue;
      }
      for (const candidate of group) lockedByFirst.add(candidate.build);
    }
  }
  return { independent, lockedByFirst };
}
