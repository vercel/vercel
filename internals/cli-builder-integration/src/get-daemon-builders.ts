import { realpath, stat } from 'fs/promises';
import { isAbsolute, join } from 'path';
import {
  type Builder,
  type DaemonConfig,
  getDaemonImageRepository,
  NowBuildError,
  normalizePath,
  normalizeVcrImageRef,
  splitDockerfileEntrypoint,
} from '@vercel/build-utils';
import { isOutside } from './is-outside';

/**
 * Moves a `#stage` in each daemon's `entrypoint`, like `Dockerfile#worker`,
 * into `buildTarget`, so `entrypoint` is a plain Dockerfile path from here on.
 */
export function splitDaemonEntrypoints(
  daemons: Record<string, DaemonConfig> | undefined
): Record<string, DaemonConfig & { buildTarget?: string }> | undefined {
  if (daemons === undefined) return undefined;
  return Object.fromEntries(
    Object.entries(daemons).map(([name, daemon]) => {
      // A prebuilt `image` has no Dockerfile to split.
      if (daemon.entrypoint === undefined) return [name, daemon];
      const { path, buildTarget } = splitDockerfileEntrypoint(
        daemon.entrypoint
      );
      return [
        name,
        buildTarget === undefined
          ? daemon
          : { ...daemon, entrypoint: path, buildTarget },
      ];
    })
  );
}

/**
 * Daemons whose names differ only in repeated dashes, like `a-b` and `a--b`,
 * resolve to the same image repository, so they can't both be built.
 */
export function validateDaemonImageRepositories(
  daemons: Record<string, DaemonConfig> | undefined
): void {
  const owners = new Map<string, string>();
  for (const [name, daemon] of Object.entries(daemons ?? {})) {
    // A prebuilt image isn't pushed, so it claims no repository.
    if (daemon.image !== undefined) continue;
    const repository = getDaemonImageRepository(name);
    const owner = owners.get(repository);
    if (owner !== undefined) {
      throw new NowBuildError({
        code: 'INVALID_DAEMONS',
        message: `Can't build daemon "${name}": daemon "${owner}" uses the same image repository "${repository}". Rename one of them.`,
      });
    }
    owners.set(repository, name);
  }
}

/** One `@vercel/container` build per daemon. */
export async function getDaemonBuilders({
  workPath,
  repoRootPath = workPath,
  daemons,
  files,
}: {
  workPath: string;
  /**
   * A daemon `root` can point above `workPath` up to here, such as `../..` in
   * a monorepo, when those files are in the build.
   */
  repoRootPath?: string;
  daemons: Record<string, DaemonConfig> | undefined;
  files: string[];
}): Promise<Builder[]> {
  if (daemons === undefined) return [];
  const root = await realpath(workPath);
  const repoRoot = await realpath(repoRootPath);
  return Promise.all(
    Object.entries(daemons).map(async ([name, daemon]) => {
      if (daemon.image !== undefined) {
        // An untagged ref means `:latest`; Build Output carries it explicitly.
        const image = normalizeVcrImageRef(daemon.image);
        // `src` names no file, but must be unique per build and must not look
        // like a Dockerfile.
        return {
          src: `.vercel/daemons/${name}/<image>`,
          use: '@vercel/container',
          config: { daemon: { name, ...daemon, image }, handler: image },
        };
      }
      // vercel.json validation requires both without an `image`.
      const daemonRoot = daemon.root ?? '.';
      const source = normalizePath(join(daemonRoot, daemon.entrypoint ?? ''));
      // `files` only lists the project, so sources above it are checked on disk.
      const aboveProject = source.startsWith('../');
      const invalidSource = (reason: string) =>
        new NowBuildError({
          code: 'INVALID_DAEMON_ROOT',
          message: `Can't build daemon "${name}": "${source}" ${reason}`,
        });
      const notInProject = invalidSource(
        "isn't in the project files. Check `root` and `entrypoint`, and that .vercelignore doesn't exclude it."
      );
      if (
        isAbsolute(daemonRoot) ||
        (!aboveProject && !files.includes(source))
      ) {
        throw notInProject;
      }
      // Reject Dockerfiles that resolve outside the project, or outside the
      // repository for sources above the project, through symlinks.
      const dockerfile = await realpath(join(workPath, source)).catch(() => {
        throw notInProject;
      });
      if (isOutside(aboveProject ? repoRoot : root, dockerfile)) {
        throw invalidSource(
          aboveProject
            ? 'is outside the repository.'
            : 'is a symlink to a file outside the project.'
        );
      }
      // The root is the image's build context. A `root` like `../../..` with a
      // matching `entrypoint` would otherwise send everything above the
      // repository to the image build.
      const invalidRoot = (reason: string) =>
        new NowBuildError({
          code: 'INVALID_DAEMON_ROOT',
          message: `Can't build daemon "${name}": \`root\` "${daemonRoot}" ${reason}`,
        });
      const context = await realpath(join(workPath, daemonRoot)).catch(
        () => undefined
      );
      if (!context || !(await stat(context)).isDirectory()) {
        throw invalidRoot("isn't a directory.");
      }
      if (isOutside(repoRoot, context)) {
        throw invalidRoot('is outside the repository.');
      }
      return {
        src: source,
        use: '@vercel/container',
        config: { daemon: { name, ...daemon } },
      };
    })
  );
}
