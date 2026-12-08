import fs from 'fs-extra';
import { dirname, join, relative } from 'path';
import { glob, normalizePath, NowBuildError } from '@vercel/build-utils';

/**
 * Fails a build whose functions bundle more than one release of the Workflow
 * SDK runtime (`@workflow/core`).
 *
 * Every function in a deployment shares the deployment's Workflow runs: the
 * function that starts a run writes its event log, and the workflow and step
 * routes replay it. When two releases of `@workflow/core` end up in one
 * deployment, a run written by one is replayed by the other, and the two can
 * disagree on step IDs, event shapes or the spec version. The run then fails
 * with `CORRUPTED_EVENT_LOG`. This happens when a dependency pins its own
 * `workflow` (installed as a nested copy), or when a framework that vendors
 * the runtime into its own `dist`, such as eve, is installed at more than one
 * version across the deployment's functions.
 *
 * Workflow's own builders refuse this for the bundles they write, but they do
 * not see output that another bundler finishes (a Next.js route that calls
 * `start()`, eve's agents). This check sees the whole deployment output.
 *
 * Copies are found two ways:
 *
 * - Releases of `@workflow/core` that include vercel/workflow#5911 carry a
 *   string literal `__WORKFLOW_CORE_COPY__@<version>__` that survives
 *   bundling and minification, so JavaScript files in each function are
 *   scanned for it.
 * - A function that ships `node_modules/@workflow/core` unbundled is
 *   attributed that package's `package.json` version, which also covers
 *   releases older than the marker.
 */

/** Set to `1` to downgrade the error to a warning. Shared with Workflow's builders. */
export const ALLOW_MIXED_WORKFLOW_CORE_VERSIONS_ENV =
  'WORKFLOW_ALLOW_MIXED_CORE_VERSIONS';

// Keep in sync with `@workflow/core/copy-marker` in vercel/workflow.
const MARKER_PREFIX = '__WORKFLOW_CORE_COPY__@';
const MARKER_PATTERN = new RegExp(`${MARKER_PREFIX}([^_\\s"'\`\\\\]+)__`, 'g');

const CORE_PACKAGE_SEGMENT = '/node_modules/@workflow/core/';

/** Read files with bounded concurrency so large outputs don't exhaust fds. */
const READ_CONCURRENCY = 32;

interface Output {
  debug(value: string): void;
  warn(message: string): void;
}

/**
 * Whether the project depends on the Workflow SDK or on a framework that
 * bundles it. Scanning is skipped otherwise, so builds that cannot contain
 * the runtime pay nothing.
 */
export async function projectUsesWorkflow(dirs: string[]): Promise<boolean> {
  for (const dir of new Set(dirs)) {
    let pkg: Record<string, unknown>;
    try {
      pkg = await fs.readJSON(join(dir, 'package.json'));
    } catch {
      continue;
    }
    for (const field of [
      'dependencies',
      'devDependencies',
      'optionalDependencies',
      'peerDependencies',
    ]) {
      const deps = pkg[field];
      if (!deps || typeof deps !== 'object') continue;
      for (const name of Object.keys(deps)) {
        if (
          name === 'workflow' ||
          name === 'eve' ||
          name.startsWith('@workflow/')
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Find the `@workflow/core` versions in a Build Output API directory, mapped
 * to the functions that contain each one.
 */
export async function findWorkflowCoreVersions({
  outputDir,
  repoRootPath,
}: {
  outputDir: string;
  repoRootPath: string;
}): Promise<Map<string, Set<string>>> {
  const vcConfigs = Object.keys(
    await glob('**/.vc-config.json', { cwd: outputDir })
  ).filter(path => !path.includes('.rsc.func'));

  // Source file → functions that ship it, so a file shared by many functions
  // (common with traced `node_modules`) is read once.
  const fileFunctions = new Map<string, Set<string>>();
  const addFile = (file: string, fn: string) => {
    let fns = fileFunctions.get(file);
    if (!fns) {
      fns = new Set();
      fileFunctions.set(file, fns);
    }
    fns.add(fn);
  };

  for (const vcConfig of vcConfigs) {
    const funcDir = dirname(join(outputDir, vcConfig));
    const fn = normalizePath(relative(outputDir, funcDir));
    for (const fsRef of Object.values(
      await glob('**', { cwd: funcDir, nodir: true })
    )) {
      addFile(fsRef.fsPath, fn);
    }
    let filePathMap: unknown;
    try {
      filePathMap = (await fs.readJSON(join(outputDir, vcConfig))).filePathMap;
    } catch {
      continue;
    }
    if (filePathMap && typeof filePathMap === 'object') {
      for (const source of Object.values(filePathMap)) {
        if (typeof source === 'string') {
          addFile(join(repoRootPath, source), fn);
        }
      }
    }
  }

  const versions = new Map<string, Set<string>>();
  const addVersion = (version: string, fns: Iterable<string>) => {
    let set = versions.get(version);
    if (!set) {
      set = new Set();
      versions.set(version, set);
    }
    for (const fn of fns) set.add(fn);
  };

  const packageVersions = new Map<string, Promise<string | undefined>>();
  const readPackageVersion = (packageRoot: string) => {
    let cached = packageVersions.get(packageRoot);
    if (!cached) {
      cached = fs
        .readJSON(join(packageRoot, 'package.json'))
        .then((pkg: { version?: unknown }) =>
          typeof pkg.version === 'string' ? pkg.version : undefined
        )
        .catch(() => undefined);
      packageVersions.set(packageRoot, cached);
    }
    return cached;
  };

  const entries = [...fileFunctions];
  let next = 0;
  const worker = async () => {
    while (next < entries.length) {
      const entry = entries[next++];
      if (!entry) break;
      const [file, fns] = entry;
      const normalized = normalizePath(file);
      const coreIndex = normalized.lastIndexOf(CORE_PACKAGE_SEGMENT);
      if (coreIndex !== -1) {
        const version = await readPackageVersion(
          file.slice(0, coreIndex + CORE_PACKAGE_SEGMENT.length - 1)
        );
        if (version) addVersion(version, fns);
      }
      if (!/\.[cm]?js$/.test(normalized)) continue;
      let source: string;
      try {
        source = await fs.readFile(file, 'utf8');
      } catch {
        continue;
      }
      if (!source.includes(MARKER_PREFIX)) continue;
      for (const match of source.matchAll(MARKER_PATTERN)) {
        if (match[1]) addVersion(match[1], fns);
      }
    }
  };
  await Promise.all(Array.from({ length: READ_CONCURRENCY }, worker));

  return versions;
}

/**
 * Throw when the build output contains more than one `@workflow/core`
 * version. With {@link ALLOW_MIXED_WORKFLOW_CORE_VERSIONS_ENV} set to `1`,
 * warn instead.
 */
export async function checkWorkflowCoreVersions({
  outputDir,
  repoRootPath,
  workPath,
  output,
}: {
  outputDir: string;
  repoRootPath: string;
  workPath: string;
  output: Output;
}): Promise<string[]> {
  if (!(await projectUsesWorkflow([workPath, repoRootPath]))) {
    return [];
  }
  const versions = await findWorkflowCoreVersions({ outputDir, repoRootPath });
  const sorted = [...versions.keys()].sort();
  output.debug(
    `Workflow SDK runtime versions in build output: ${sorted.join(', ') || 'none'}`
  );
  if (sorted.length <= 1) return sorted;

  const lines = sorted.map(version => {
    const fns = [...(versions.get(version) ?? [])].sort();
    const shown = fns.slice(0, 5).join(', ');
    const more = fns.length > 5 ? ` and ${fns.length - 5} more` : '';
    return `  - ${version}: ${shown}${more}`;
  });
  const message = `This deployment bundles more than one version of the Workflow SDK runtime (@workflow/core):\n${lines.join('\n')}\nA run started by one version and replayed by another can fail with CORRUPTED_EVENT_LOG. Install a single version of \`workflow\` for the project, including in packages that bundle it, such as eve. Set ${ALLOW_MIXED_WORKFLOW_CORE_VERSIONS_ENV}=1 to downgrade this error to a warning.`;

  if (process.env[ALLOW_MIXED_WORKFLOW_CORE_VERSIONS_ENV] === '1') {
    output.warn(message);
    return sorted;
  }
  throw new NowBuildError({
    code: 'WORKFLOW_MIXED_CORE_VERSIONS',
    message,
  });
}
