import { access, constants, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type {
  LocalBinSearchDiagnostics,
  ResolutionDiagnostics,
  SkippedNodeModules,
} from './diagnostics';
import { getEnvPath, prependPathEntries, splitPath } from './envpath';
import { getErrorMessage, isMissingPathError } from './errutils';
import {
  getCanonicalPath,
  getCommandBase,
  getDirectoriesBetween,
  isNodeScript,
  isSubpath,
} from './fsutils';
import {
  getSkippedNodeModulesReason,
  getUnsafePackageBinReason,
  getUnsafePackageDirectoryReason,
  getUnsafePackageFileReason,
} from './safety';
import type { FindVercelCliOptions, VercelCliInvocation } from './types';

/**
 * Resolved executable path and source before conversion to invocation args.
 */
interface ResolvedCommand {
  realPath: string;
  source: VercelCliInvocation['source'];
}

/**
 * Internal result of CLI resolution, including successful and missing lookups.
 */
type VercelCliResolution = ResolvedVercelCliInvocation | MissingVercelCli;

/**
 * Successful CLI lookup result with diagnostics preserved for callers upstream.
 */
interface ResolvedVercelCliInvocation extends VercelCliInvocation {
  found: true;
  diagnostics: ResolutionDiagnostics;
}

/**
 * Missing CLI lookup result with diagnostics explaining skipped candidates.
 */
interface MissingVercelCli {
  found: false;
  diagnostics: ResolutionDiagnostics;
}

/**
 * Trusted local bin directories and the diagnostics collected while finding them.
 */
interface LocalBinSearch {
  directories: string[];
  diagnostics: LocalBinSearchDiagnostics;
}

/**
 * Ancestor directory walk result and the boundary that stopped traversal.
 */
interface AncestorDirectorySearch {
  directories: string[];
  stoppedAt: string;
  stopReason: LocalBinSearchDiagnostics['stopReason'];
  markerPath?: string;
}

/**
 * Project root marker used to stop local bin traversal.
 */
interface ProjectRootMarker {
  path: string;
}

/**
 * Result of validating the `vercel` package bin declaration.
 */
type LocalVercelPackageBinResult = { binPath: string } | { reason: string };

/**
 * Verified local package metadata needed to resolve the declared bin.
 */
interface LocalVercelPackage {
  realNodeModulesDirectory: string;
  realPackageDirectory: string;
  packageJson: { name?: unknown; bin?: unknown };
}

/**
 * Classification for a concrete PATH hit that may be a local bin candidate.
 */
type PathLocalBinCandidate = { directory: string } | { reason: string } | null;

/**
 * A PATH entry that is not searched because the checkout could supply it.
 */
interface SkippedPathEntry {
  directory: string;
  reason: string;
}

// Cache misses too so repeated calls do not keep rescanning PATH in long-lived
// processes. Callers can clear the cache to force re-resolution after installs.
const cliInvocationCache = new Map<string, Promise<VercelCliResolution>>();

/**
 * Resolves the Vercel CLI from the nearest `node_modules/.bin` directories
 * first, then falls back to the provided `PATH`.
 *
 * Returns `null` when no usable CLI executable can be found.
 */
export async function findVercelCli(
  options: FindVercelCliOptions = {}
): Promise<VercelCliInvocation | null> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const pathValue = options.path ?? getEnvPath(process.env);
  const localBin = options.localBin !== false;
  const resolution = await resolveCachedCliInvocation(cwd, pathValue, localBin);

  return resolution.found ? toVercelCliInvocation(resolution) : null;
}

/**
 * Resolves and caches the full CLI resolution, including miss diagnostics.
 */
export function resolveCachedCliInvocation(
  cwd: string,
  pathValue: string,
  localBin = true
): Promise<
  | ResolvedVercelCliInvocation
  | {
      found: false;
      diagnostics: ResolutionDiagnostics;
    }
> {
  const cacheKey = getCliInvocationCacheKey(cwd, pathValue, localBin);

  if (cliInvocationCache.has(cacheKey)) {
    return cliInvocationCache.get(cacheKey)!;
  }

  const resolution = resolveCliInvocation(cwd, pathValue, localBin).catch(
    error => {
      cliInvocationCache.delete(cacheKey);
      throw error;
    }
  );

  cliInvocationCache.set(cacheKey, resolution);
  return resolution;
}

/**
 * Removes internal resolution diagnostics from a successful CLI lookup result.
 */
export function toVercelCliInvocation(
  resolution: ResolvedVercelCliInvocation
): VercelCliInvocation {
  return {
    command: resolution.command,
    commandArgs: resolution.commandArgs,
    source: resolution.source,
  };
}

/**
 * Clears cached positive and negative CLI resolutions.
 *
 * Call this after installing or removing the CLI in a long-lived process that
 * needs to re-resolve the executable from disk.
 */
export function clearVercelCliLookupCache() {
  cliInvocationCache.clear();
}

/**
 * Clears one cached CLI resolution for retry after a stale executable failed.
 */
export function clearCachedCliInvocation(
  cwd: string,
  pathValue: string,
  localBin = true
) {
  cliInvocationCache.delete(getCliInvocationCacheKey(cwd, pathValue, localBin));
}

/**
 * Resolves the CLI invocation from local bins first, then the provided PATH.
 * Without local bins, PATH entries the checkout could supply are not searched
 * either.
 */
async function resolveCliInvocation(
  cwd: string,
  pathValue: string,
  localBin: boolean
): Promise<VercelCliResolution> {
  const localBinSearch = await getLocalBinSearch(cwd);
  const trustedLocalBins: LocalBinSearch = localBin
    ? localBinSearch
    : { directories: [], diagnostics: localBinSearch.diagnostics };
  const diagnostics: ResolutionDiagnostics = {
    localBinSearch: localBinSearch.diagnostics,
    skippedLocalBins: [],
  };
  let resolvedPath = prependPathEntries(
    pathValue,
    trustedLocalBins.directories
  );

  if (!localBin) {
    const stripped = await stripCheckoutPathEntries(
      cwd,
      pathValue,
      localBinSearch.diagnostics
    );

    resolvedPath = stripped.pathValue;
    for (const skipped of stripped.skippedEntries) {
      recordSkippedLocalBin(diagnostics, skipped.directory, skipped.reason);
    }
  }

  for (const command of getVercelCommandNames()) {
    const resolvedCommand = await findCommandInPath(
      command,
      resolvedPath,
      cwd,
      trustedLocalBins,
      diagnostics
    );
    if (!resolvedCommand) {
      continue;
    }

    if (isNodeScript(resolvedCommand.realPath)) {
      return {
        found: true,
        command: process.execPath,
        commandArgs: [resolvedCommand.realPath],
        source: resolvedCommand.source,
        diagnostics,
      };
    }

    return {
      found: true,
      command: resolvedCommand.realPath,
      commandArgs: [],
      source: resolvedCommand.source,
      diagnostics,
    };
  }

  return { found: false, diagnostics };
}

/**
 * Resolves the first usable command from PATH, validating local bins specially.
 */
async function findCommandInPath(
  command: string,
  pathValue: string,
  cwd: string,
  localBinSearch: LocalBinSearch,
  diagnostics: ResolutionDiagnostics
): Promise<ResolvedCommand | null> {
  for (const directory of splitPath(pathValue)) {
    const candidate = getPathCommandCandidate(directory, command, cwd);

    try {
      const canAccess = await canAccessCommandCandidate(
        candidate,
        localBinSearch,
        diagnostics
      );

      if (canAccess) {
        const resolvedCommand = await resolveCommandCandidate(
          command,
          candidate,
          localBinSearch,
          diagnostics
        );

        if (resolvedCommand) {
          return resolvedCommand;
        }
      }
    } catch {
      // The candidate can change between access, stat, and realpath. Treat it
      // like an unusable PATH entry and keep searching.
    }
  }

  return null;
}

/**
 * Builds an absolute candidate path for one PATH entry and command name.
 */
function getPathCommandCandidate(
  directory: string,
  command: string,
  cwd: string
): string {
  const candidateDirectory = path.isAbsolute(directory)
    ? directory
    : path.resolve(cwd, directory);

  return path.join(candidateDirectory, command);
}

/**
 * PATH probing treats absent candidates as normal. Permission failures are only
 * useful when they explain why a local project bin was rejected.
 */
async function canAccessCommandCandidate(
  candidate: string,
  localBinSearch: LocalBinSearch,
  diagnostics: ResolutionDiagnostics
): Promise<boolean> {
  try {
    await access(
      candidate,
      process.platform === 'win32'
        ? constants.F_OK
        : constants.F_OK | constants.X_OK
    );
    return true;
  } catch (error) {
    if (!isMissingPathError(error)) {
      await recordInaccessibleLocalBinCandidate(
        candidate,
        error,
        localBinSearch,
        diagnostics
      );
    }

    return false;
  }
}

/**
 * Preserve local-bin access failures as diagnostics. Global PATH entries keep
 * the usual shell lookup behavior and are ignored when they cannot be used.
 */
async function recordInaccessibleLocalBinCandidate(
  candidate: string,
  error: unknown,
  localBinSearch: LocalBinSearch,
  diagnostics: ResolutionDiagnostics
) {
  const localBinCandidate = await classifyPathLocalBinCandidate(
    candidate,
    localBinSearch.directories
  );

  if (!localBinCandidate) {
    return;
  }

  recordSkippedLocalBin(
    diagnostics,
    candidate,
    'reason' in localBinCandidate
      ? localBinCandidate.reason
      : `local bin is not accessible: ${getErrorMessage(error)}`
  );
}

/**
 * Global candidates can be returned directly. Local bins must resolve through
 * the installed `vercel` package so a spoofed shim cannot be invoked.
 */
async function resolveCommandCandidate(
  command: string,
  candidate: string,
  localBinSearch: LocalBinSearch,
  diagnostics: ResolutionDiagnostics
): Promise<ResolvedCommand | null> {
  if (!(await stat(candidate)).isFile()) {
    return null;
  }

  const realPath = await realpath(candidate);
  const localBinCandidate = await classifyPathLocalBinCandidate(
    candidate,
    localBinSearch.directories
  );

  if (!localBinCandidate) {
    return { realPath, source: 'path' };
  }

  if ('reason' in localBinCandidate) {
    recordSkippedLocalBin(diagnostics, candidate, localBinCandidate.reason);
    return null;
  }

  const localPackageBinResult = await getLocalVercelPackageBin(
    command,
    localBinCandidate.directory
  );

  if ('reason' in localPackageBinResult) {
    recordSkippedLocalBin(diagnostics, candidate, localPackageBinResult.reason);
    return null;
  }

  return { realPath: localPackageBinResult.binPath, source: 'local-bin' };
}

/**
 * Adds a rejected local bin candidate to lookup diagnostics.
 */
function recordSkippedLocalBin(
  diagnostics: ResolutionDiagnostics,
  candidate: string,
  reason: string
) {
  diagnostics.skippedLocalBins.push({ candidate, reason });
}

/**
 * Returns platform-specific executable names for the canonical Vercel command.
 */
function getVercelCommandNames(): string[] {
  // Intentionally resolve only the canonical `vercel` binary. `vc` is a
  // convenience alias for interactive use, but callers should not depend on it
  // being present in every installation layout.
  const commandBases = ['vercel'];

  if (process.platform !== 'win32') {
    return commandBases;
  }

  const extensions = ['.cmd', '.exe', ''];
  return commandBases.flatMap(command =>
    extensions.map(extension => `${command}${extension}`)
  );
}

/**
 * Builds the trusted local `.bin` directories to prepend before scanning PATH.
 * Unsafe ancestor `node_modules` directories are rejected at this discovery
 * phase and kept as diagnostics for not-found errors.
 */
export async function getLocalBinSearch(cwd: string): Promise<LocalBinSearch> {
  const searchRoot = await getCanonicalPath(path.resolve(cwd));
  const ancestorSearch = await getAncestorDirectorySearch(searchRoot);
  const skippedNodeModules: SkippedNodeModules[] = [];
  const directories: string[] = [];

  for (const directory of ancestorSearch.directories) {
    const nodeModulesDirectory = path.join(directory, 'node_modules');
    const parentDirectories =
      ancestorSearch.stopReason === 'project-root-marker'
        ? getDirectoriesBetween(ancestorSearch.stoppedAt, directory)
        : getDirectoriesBetween(directory, searchRoot);
    const skippedReason = await getSkippedNodeModulesReason(
      nodeModulesDirectory,
      parentDirectories
    );

    if (skippedReason) {
      skippedNodeModules.push({
        directory: nodeModulesDirectory,
        reason: skippedReason,
      });
      continue;
    }

    directories.push(path.join(nodeModulesDirectory, '.bin'));
  }

  return {
    directories,
    diagnostics: {
      searchRoot,
      stoppedAt: ancestorSearch.stoppedAt,
      stopReason: ancestorSearch.stopReason,
      markerPath: ancestorSearch.markerPath,
      skippedNodeModules,
    },
  };
}

/**
 * Drops the PATH entries a checkout could supply, so it cannot provide
 * executables, neither as the resolved CLI nor on the child process PATH:
 * entries inside the checkout, any `node_modules/.bin` directory, and relative
 * entries. Only the first kind depends on where the checkout ends.
 */
export async function stripCheckoutPathEntries(
  cwd: string,
  pathValue: string,
  diagnostics: LocalBinSearchDiagnostics
): Promise<{ pathValue: string; skippedEntries: SkippedPathEntry[] }> {
  // The whole checkout stays excluded, even when it contains the home
  // directory or the running Node executable. Neither makes a directory in
  // it trusted: a file next to them can still come from the checkout.
  const checkoutRoot =
    diagnostics.stopReason === 'project-root-marker'
      ? diagnostics.stoppedAt
      : diagnostics.searchRoot;
  const entries: string[] = [];
  const skippedEntries: SkippedPathEntry[] = [];

  for (const entry of splitPath(pathValue)) {
    const directory = path.resolve(cwd, entry);
    const canonicalDirectory = await getCanonicalPath(directory);
    const reason = getSkippedPathEntryReason(
      entry,
      directory,
      canonicalDirectory,
      checkoutRoot
    );

    if (reason) {
      skippedEntries.push({ directory, reason });
    } else {
      entries.push(entry);
    }
  }

  return { pathValue: entries.join(path.delimiter), skippedEntries };
}

/**
 * Returns why a PATH entry is not trusted without local bins, if it is not.
 */
function getSkippedPathEntryReason(
  entry: string,
  directory: string,
  canonicalDirectory: string,
  checkoutRoot: string
): string | null {
  if (isSubpath(checkoutRoot, canonicalDirectory)) {
    return 'PATH entry is inside the project';
  }

  if (isNodeModulesBin(directory) || isNodeModulesBin(canonicalDirectory)) {
    return 'PATH entry is a node_modules/.bin directory';
  }

  if (!path.isAbsolute(entry)) {
    return 'PATH entry is relative';
  }

  return null;
}

/**
 * Returns whether `directory` is a `node_modules/.bin` directory.
 */
function isNodeModulesBin(directory: string): boolean {
  return (
    path.basename(directory) === '.bin' &&
    path.basename(path.dirname(directory)) === 'node_modules'
  );
}

/**
 * Walks ancestor directories until a project marker or filesystem root is hit.
 */
async function getAncestorDirectorySearch(
  cwd: string
): Promise<AncestorDirectorySearch> {
  const directories = [];
  let current = path.resolve(cwd);

  while (true) {
    directories.push(current);

    const marker = await getProjectRootMarker(current);

    if (marker) {
      return {
        directories,
        stoppedAt: current,
        stopReason: 'project-root-marker',
        markerPath: marker.path,
      };
    }

    const parent = path.dirname(current);
    if (parent === current) {
      return {
        directories,
        stoppedAt: current,
        stopReason: 'filesystem-root',
      };
    }
    current = parent;
  }
}

/**
 * Returns the project root marker used to stop local bin traversal.
 */
async function getProjectRootMarker(
  directory: string
): Promise<ProjectRootMarker | null> {
  const gitPath = path.join(directory, '.git');

  try {
    await stat(gitPath);
    return { path: gitPath };
  } catch {}

  return null;
}

/**
 * Returns the trusted local bin directory that contains `filePath`, if any.
 */
async function getLocalBinDirectory(
  filePath: string,
  localBinDirectories: string[]
): Promise<string | null> {
  const resolvedFilePath = path.resolve(filePath);
  let canonicalFilePath = resolvedFilePath;

  try {
    canonicalFilePath = path.join(
      await realpath(path.dirname(resolvedFilePath)),
      path.basename(resolvedFilePath)
    );
  } catch {}

  for (let localBinDirectory of localBinDirectories) {
    try {
      localBinDirectory = await realpath(localBinDirectory);
    } catch {}

    if (canonicalFilePath.startsWith(`${localBinDirectory}${path.sep}`)) {
      return localBinDirectory;
    }
  }

  return null;
}

/**
 * Detects whether `filePath` is located inside a `node_modules/.bin` directory.
 */
async function getNodeModulesBinDirectory(
  filePath: string
): Promise<string | null> {
  const candidateDirectory = path.resolve(path.dirname(filePath));
  const directories = [candidateDirectory];

  try {
    const canonicalDirectory = await realpath(candidateDirectory);

    if (!directories.includes(canonicalDirectory)) {
      directories.push(canonicalDirectory);
    }
  } catch {}

  for (const directory of directories) {
    if (
      path.basename(directory) === '.bin' &&
      path.basename(path.dirname(directory)) === 'node_modules'
    ) {
      return directory;
    }
  }

  return null;
}

/**
 * Classifies a concrete PATH hit after command lookup. This catches local
 * `node_modules/.bin` entries that arrived from the user's PATH instead of the
 * trusted local-bin discovery phase above.
 */
async function classifyPathLocalBinCandidate(
  filePath: string,
  localBinDirectories: string[]
): Promise<PathLocalBinCandidate> {
  const localBinDirectory = await getLocalBinDirectory(
    filePath,
    localBinDirectories
  );

  if (localBinDirectory) {
    return { directory: localBinDirectory };
  }

  const nodeModulesBinDirectory = await getNodeModulesBinDirectory(filePath);

  if (!nodeModulesBinDirectory) {
    return null;
  }

  const nodeModulesDirectory = path.dirname(nodeModulesBinDirectory);
  const skippedReason = await getSkippedNodeModulesReason(nodeModulesDirectory);

  if (skippedReason) {
    return { reason: `local node_modules is ${skippedReason}` };
  }

  return { reason: 'local bin is outside project lookup boundary' };
}

/**
 * Validates that a local bin resolves to the installed `vercel` package bin.
 */
async function getLocalVercelPackageBin(
  command: string,
  localBinDirectory: string
): Promise<LocalVercelPackageBinResult> {
  const commandBase = getCommandBase(command);
  const nodeModulesDirectory = path.dirname(localBinDirectory);

  if (
    commandBase !== 'vercel' ||
    path.basename(nodeModulesDirectory) !== 'node_modules'
  ) {
    return { reason: 'not a local vercel bin' };
  }

  try {
    const localPackage = await getLocalVercelPackage(nodeModulesDirectory);

    if ('reason' in localPackage) {
      return localPackage;
    }

    const packageJsonResult = await readLocalVercelPackageJson(
      localPackage.realPackageDirectory
    );

    if ('reason' in packageJsonResult) {
      return packageJsonResult;
    }

    localPackage.packageJson = packageJsonResult.packageJson;

    return await getDeclaredLocalVercelPackageBin(localPackage, commandBase);
  } catch (error) {
    return {
      reason: `could not validate local vercel package: ${getErrorMessage(error)}`,
    };
  }
}

/**
 * Resolves and validates the local `vercel` package directory.
 */
async function getLocalVercelPackage(
  nodeModulesDirectory: string
): Promise<LocalVercelPackage | { reason: string }> {
  const packageDirectory = path.join(nodeModulesDirectory, 'vercel');
  const realNodeModulesDirectory = await realpath(nodeModulesDirectory);
  const realPackageDirectory = await realpath(packageDirectory);

  if (!isSubpath(realNodeModulesDirectory, realPackageDirectory)) {
    return {
      reason: 'local vercel package resolves outside local node_modules',
    };
  }

  const unsafePackageDirectoryReason = await getUnsafePackageDirectoryReason(
    realNodeModulesDirectory,
    realPackageDirectory
  );

  if (unsafePackageDirectoryReason) {
    return {
      reason: `local vercel package is unsafe: ${unsafePackageDirectoryReason}`,
    };
  }

  return {
    realNodeModulesDirectory,
    realPackageDirectory,
    packageJson: {},
  };
}

/**
 * Reads and validates the local `vercel` package metadata file.
 */
async function readLocalVercelPackageJson(
  realPackageDirectory: string
): Promise<
  { packageJson: { name?: unknown; bin?: unknown } } | { reason: string }
> {
  const packageJsonPath = path.join(realPackageDirectory, 'package.json');
  const realPackageJsonPath = await realpath(packageJsonPath);

  if (!isSubpath(realPackageDirectory, realPackageJsonPath)) {
    return { reason: 'local vercel package.json resolves outside package' };
  }

  const unsafePackageJsonReason = await getUnsafePackageFileReason(
    realPackageDirectory,
    realPackageJsonPath
  );

  if (unsafePackageJsonReason) {
    return {
      reason: `local vercel package.json is unsafe: ${unsafePackageJsonReason}`,
    };
  }

  const packageJson = JSON.parse(
    await readFile(realPackageJsonPath, 'utf8')
  ) as {
    name?: unknown;
    bin?: unknown;
  };

  if (packageJson.name !== 'vercel') {
    return {
      reason: 'local vercel package.json does not have name "vercel"',
    };
  }

  return { packageJson };
}

/**
 * Resolves and validates the bin declared by the local `vercel` package.
 */
async function getDeclaredLocalVercelPackageBin(
  localPackage: LocalVercelPackage,
  commandBase: string
): Promise<LocalVercelPackageBinResult> {
  const { packageJson, realNodeModulesDirectory, realPackageDirectory } =
    localPackage;

  const binTarget = getPackageBinTarget(packageJson, commandBase);

  if (!binTarget) {
    return { reason: 'local vercel package does not declare bin.vercel' };
  }

  const declaredBinPath = path.resolve(realPackageDirectory, binTarget);
  const realDeclaredBinPath = await realpath(declaredBinPath);

  if (!isSubpath(realPackageDirectory, realDeclaredBinPath)) {
    return { reason: 'local vercel package bin resolves outside package' };
  }

  const unsafePackageBinReason = await getUnsafePackageBinReason(
    realNodeModulesDirectory,
    realPackageDirectory,
    realDeclaredBinPath
  );

  if (unsafePackageBinReason) {
    return {
      reason: `local vercel package bin is unsafe: ${unsafePackageBinReason}`,
    };
  }

  if (process.platform !== 'win32' && !isNodeScript(realDeclaredBinPath)) {
    try {
      await access(realDeclaredBinPath, constants.F_OK | constants.X_OK);
    } catch (error) {
      return {
        reason: `local vercel package bin is not executable: ${getErrorMessage(error)}`,
      };
    }
  }

  return { binPath: realDeclaredBinPath };
}

/**
 * Reads the declared bin target for the requested command from package data.
 */
function getPackageBinTarget(
  packageJson: { bin?: unknown },
  command: string
): string | null {
  const bin = packageJson.bin;

  if (typeof bin === 'string') {
    return command === 'vercel' ? bin : null;
  }

  if (bin && typeof bin === 'object') {
    const target = (bin as Record<string, unknown>)[command];

    if (typeof target === 'string') {
      return target;
    }
  }

  return null;
}

/**
 * Builds the cache key for a lookup rooted at `cwd` and a PATH value.
 */
function getCliInvocationCacheKey(
  cwd: string,
  pathValue: string,
  localBin: boolean
): string {
  return `${cwd}\0${pathValue}\0${localBin ? 'local-bin' : 'path-only'}`;
}
