import { lstat, realpath } from 'fs/promises';
import { isAbsolute, relative, resolve, sep } from 'path';
import { NowBuildError } from './errors';
import type { Meta } from './types';

function contains(directory: string, file: string): boolean {
  const path = relative(directory, file);
  return (
    path === '' ||
    (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`))
  );
}

// A path that is missing has nothing to publish or protect, so its unresolved
// path is enough to compare against.
async function realpathOrSelf(path: string): Promise<string> {
  return realpath(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return path;
    throw error;
  });
}

interface ProtectedRoot {
  kind: 'daemon' | 'service';
  name: string;
  root: string;
  realRoot: string;
  /** Stays private even inside a publish directory in the root. */
  entrypoint?: string;
  realEntrypoint?: string;
}

export interface StaticPublishFilter {
  /** Resolves to `false` for a source file that must not be published. */
  canPublish: (sourcePath: string) => Promise<boolean>;
  /**
   * Glob `ignore` patterns, relative to the publish directory, for protected
   * roots inside it, so a glob doesn't walk them. They only match paths
   * lexically, so keep checking `canPublish` for symlinks. Calling this counts
   * those roots as skipped in `report`.
   */
  getIgnorePatterns: () => string[];
  /**
   * Prints a summary of the files skipped under other services' roots. Call
   * once, after collecting the static output.
   */
  report: (result: { published: number }) => void;
}

const DAEMON_WARNING =
  'Warning: Skipping static files under daemon roots. To publish them intentionally, copy them into a separate build output directory.';

function displayPath(projectRoot: string, path: string): string {
  return relative(projectRoot, path).split(sep).join('/') || '.';
}

async function createFilter({
  projectRoot,
  roots,
  publishPath,
  serviceName,
}: {
  projectRoot: string;
  roots: ProtectedRoot[];
  publishPath: string;
  serviceName?: string;
}): Promise<StaticPublishFilter> {
  const publish = resolve(publishPath);
  // Zero-config server apps publish an optional `public/`. A missing output
  // directory has nothing to publish, so its unresolved path is enough to
  // compare against.
  const realPublish = await realpathOrSelf(publish);
  const publisher = serviceName ? `Service "${serviceName}"` : 'The app';

  for (const root of roots) {
    if (publish !== root.root && realPublish !== root.realRoot) continue;
    if (root.kind === 'daemon') {
      throw new NowBuildError({
        code: 'INVALID_DAEMON_ROOT',
        message: `Can't build daemon "${root.name}": ${publisher} publishes "${relative(projectRoot, publish) || '.'}" as static files, but that is the daemon's root directory. Choose a separate output directory.`,
      });
    }
    throw new NowBuildError({
      code: 'INVALID_SERVICE_ROOT',
      message: `${publisher} publishes "${displayPath(projectRoot, publish)}" as static files, but that is the root directory of service "${root.name}". Set outputDirectory to a directory that contains only static files.`,
    });
  }

  // A publish directory strictly inside another root is a shared context: its
  // own files may be published, everything else under that root may not.
  const isExcludedBy = (
    root: ProtectedRoot,
    source: string,
    realSource: string
  ): boolean =>
    source === root.entrypoint ||
    realSource === root.realEntrypoint ||
    // Directory symlinks can expose protected sources the glob doesn't list.
    contains(source, root.root) ||
    contains(realSource, root.realRoot) ||
    (contains(root.root, source) &&
      (!contains(root.root, publish) || !contains(publish, source))) ||
    (contains(root.realRoot, realSource) &&
      (!contains(root.realRoot, realPublish) ||
        !contains(realPublish, realSource)));

  let warnedDaemons = false;
  const excludedServices = new Set<ProtectedRoot>();
  const markExcluded = (root: ProtectedRoot) => {
    if (root.kind === 'service') {
      excludedServices.add(root);
    } else if (!warnedDaemons) {
      console.warn(DAEMON_WARNING);
      warnedDaemons = true;
    }
  };

  const canPublish = async (sourcePath: string): Promise<boolean> => {
    const source = resolve(sourcePath);
    // Unresolvable sources must fail the build rather than bypass protection.
    const realSource = await realpath(source);
    let excluded = false;
    for (const root of roots) {
      if (!isExcludedBy(root, source, realSource)) continue;
      excluded = true;
      markExcluded(root);
    }
    return !excluded;
  };

  // Every file under a root inside the publish directory is
  // excluded, so a glob may skip it. Only existing roots are reported.
  const ignoredRoots = (
    await Promise.all(
      roots.map(async root => {
        const patterns = [
          ignorePattern(publish, root.root),
          ignorePattern(realPublish, root.realRoot),
        ].filter((pattern): pattern is string => pattern !== undefined);
        if (patterns.length === 0) return undefined;
        const exists = await lstat(root.root).then(
          () => true,
          () => false
        );
        return exists ? { root, patterns } : undefined;
      })
    )
  ).filter(
    (entry): entry is { root: ProtectedRoot; patterns: string[] } =>
      entry !== undefined
  );

  const getIgnorePatterns = () => {
    for (const { root } of ignoredRoots) markExcluded(root);
    return [...new Set(ignoredRoots.flatMap(({ patterns }) => patterns))];
  };

  const report = ({ published }: { published: number }) => {
    if (excludedServices.size === 0) return;
    // A service with several entrypoints has one root for each.
    const services = [
      ...new Set(
        roots
          .filter(root => excludedServices.has(root))
          .map(
            root => `"${root.name}" (${displayPath(projectRoot, root.root)})`
          )
      ),
    ].join(', ');
    const publishDir = displayPath(projectRoot, publish);
    if (published === 0) {
      console.warn(
        `Warning: ${publisher} publishes no static files: every file in "${publishDir}" is under the root of another service: ${services}. Set outputDirectory to a directory that contains only static files.`
      );
    } else {
      console.warn(
        `Warning: ${publisher} skipped static files in "${publishDir}" that are under the roots of other services: ${services}. To publish them, copy them into a separate output directory.`
      );
    }
  };

  return { canPublish, getIgnorePatterns, report };
}

// Characters with a meaning in glob patterns. Roots that contain them are left
// to the per-file check rather than escaped.
const GLOB_MAGIC = /[*?[\]{}()!+@\\]/;

function ignorePattern(publish: string, root: string): string | undefined {
  if (!contains(publish, root)) return undefined;
  const path = relative(publish, root).split(sep).join('/');
  if (GLOB_MAGIC.test(path)) return undefined;
  return path === '' ? '**' : `${path}/**`;
}

async function getDaemonRoots(
  context: Meta['daemonContext']
): Promise<ProtectedRoot[]> {
  if (!context) return [];
  const roots = await Promise.all(
    Object.entries(context.daemons).map(async ([name, daemon]) => {
      // A daemon that runs a prebuilt image builds nothing from the project,
      // so it has no sources to protect unless it sets a `root`, which stays
      // private like any daemon's.
      if (daemon.root === undefined) return undefined;
      const root = resolve(context.projectRoot, daemon.root);
      if (daemon.entrypoint === undefined) {
        const realRoot = await realpathOrSelf(root);
        return { kind: 'daemon' as const, name, root, realRoot };
      }
      const entrypoint = resolve(root, daemon.entrypoint);
      const [realRoot, realEntrypoint] = await Promise.all([
        realpath(root),
        realpath(entrypoint),
      ]);
      return {
        kind: 'daemon' as const,
        name,
        root,
        realRoot,
        entrypoint,
        realEntrypoint,
      };
    })
  );
  return roots.filter(
    (root): root is NonNullable<typeof root> => root !== undefined
  );
}

async function getServiceRoots(
  context: Meta['servicesContext'],
  serviceName: string | undefined
): Promise<ProtectedRoot[]> {
  if (!context) return [];
  return Promise.all(
    context.services
      .filter(service => service.name !== serviceName)
      .map(async service => {
        const root = resolve(context.projectRoot, service.root);
        const entrypoint =
          service.entrypoint === undefined
            ? undefined
            : resolve(root, service.entrypoint);
        const [realRoot, realEntrypoint] = await Promise.all([
          realpathOrSelf(root),
          entrypoint === undefined ? undefined : realpathOrSelf(entrypoint),
        ]);
        return {
          kind: 'service' as const,
          name: service.name,
          root,
          realRoot,
          entrypoint,
          realEntrypoint,
        };
      })
  );
}

/**
 * Prevents automatic static publishing from including the sources of daemons
 * and of the services in `meta.servicesContext` other than `serviceName`.
 *
 * - A protected root inside the publish directory is skipped entirely. A
 *   protected root equal to the publish directory fails the build.
 * - A publish directory strictly inside a protected root is a shared context:
 *   its own files may be published, except the root's entrypoint.
 */
export async function createStaticPublishFilter({
  meta,
  publishPath,
  serviceName,
}: {
  meta: Meta | undefined;
  publishPath: string;
  serviceName?: string;
}): Promise<StaticPublishFilter> {
  const [daemonRoots, serviceRoots] = await Promise.all([
    getDaemonRoots(meta?.daemonContext),
    getServiceRoots(meta?.servicesContext, serviceName),
  ]);
  const roots = [...daemonRoots, ...serviceRoots];
  if (roots.length === 0) {
    return {
      canPublish: async () => true,
      getIgnorePatterns: () => [],
      report: () => {},
    };
  }
  return createFilter({
    projectRoot:
      meta?.daemonContext?.projectRoot ??
      meta?.servicesContext?.projectRoot ??
      resolve(publishPath),
    roots,
    publishPath,
    serviceName,
  });
}
