import { NowBuildError } from '@vercel/build-utils';
import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';

/** Validate at the builder boundary, before handing local paths to an engine. */
export async function resolveBuildContext({
  repoRootPath,
  workPath,
  contextDir,
  dockerfilePath,
}: {
  repoRootPath?: string;
  workPath: string;
  contextDir: string;
  dockerfilePath: string;
}): Promise<string> {
  const [root, context, dockerfile] = await Promise.all([
    resolvePath(repoRootPath ?? workPath, 'repository root'),
    resolvePath(contextDir, 'container build context'),
    resolvePath(dockerfilePath, 'Dockerfile'),
  ]);
  for (const [label, target] of [
    ['Container build context', context],
    ['Dockerfile', dockerfile],
  ]) {
    const rel = relative(root, target);
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new NowBuildError({
        code: 'INVALID_CONTAINER_BUILD_CONTEXT',
        message: `${label} resolves outside the repository. Keep the build context and Dockerfile inside the repository, including symbolic link targets.`,
      });
    }
  }
  // Use the checked context, rather than following the original symlink again.
  // Keep the caller's Dockerfile path: its name selects Dockerfile-specific
  // .dockerignore rules, even when the Dockerfile itself is a symlink.
  return context;
}

async function resolvePath(path: string, label: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Dev callers must surface this failure, not fall back to a native command.
    throw new NowBuildError({
      code: 'INVALID_CONTAINER_BUILD_CONTEXT',
      message: `Cannot resolve ${label} "${path}"${code ? ` (${code})` : ''}. Check that it exists and any symbolic links have accessible targets.`,
    });
  }
}
