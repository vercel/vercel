import { lstat } from 'fs-extra';
import chalk from 'chalk';
import { homedir } from 'os';
import { resolve, sep } from 'path';
import toHumanPath from './humanize-path';
import type Client from './client';
import output from '../output-manager';
import { canPrompt } from './can-prompt';
import { outputActionRequired } from './agent-output';
import { AGENT_REASON, AGENT_STATUS } from './agent-output-constants';
import { realpath as realpathCallback } from 'node:fs';
import * as fs from 'node:fs/promises';
import { promisify } from 'node:util';

const realpathInJavaScript = promisify(realpathCallback);

/**
 * A helper function to validate the `rootDirectory` input.
 */
export async function validateRootDirectory(
  cwd: string,
  path: string,
  errorSuffix = ''
) {
  const pathStat = await lstat(path).catch(() => null);
  const suffix = errorSuffix ? ` ${errorSuffix}` : '';

  if (!pathStat) {
    output.error(
      `The provided path ${chalk.cyan(
        `“${toHumanPath(path)}”`
      )} does not exist.${suffix}`
    );
    return false;
  }

  if (!pathStat.isDirectory()) {
    output.error(
      `The provided path ${chalk.cyan(
        `“${toHumanPath(path)}”`
      )} is a file, but expected a directory.${suffix}`
    );
    return false;
  }

  // A symbolic link in `path` can take it out of the project.
  if (!(await resolvesInside(cwd, path))) {
    output.error(
      `The provided path ${chalk.cyan(
        `“${toHumanPath(path)}”`
      )} is outside of the project.${suffix}`
    );
    return false;
  }

  return true;
}

export default async function validatePaths(
  client: Client,
  paths: string[],
  { allowFiles = false }: { allowFiles?: boolean } = {}
): Promise<
  | { valid: true; path: string; isFile: boolean }
  | { valid: false; exitCode: number }
> {
  // can't deploy more than 1 path
  if (paths.length > 1) {
    output.error(`Can't deploy more than one path.`);
    return { valid: false, exitCode: 1 };
  }

  const path = paths[0];

  const pathStat = await lstat(path).catch(() => null);

  if (!pathStat) {
    output.error(`Could not find ${chalk.cyan(`“${toHumanPath(path)}”`)}`);
    return { valid: false, exitCode: 1 };
  }

  const isFile = pathStat.isFile();
  if (!pathStat.isDirectory() && !(allowFiles && isFile)) {
    output.fatal(
      allowFiles
        ? 'Deploy a regular file or directory. Symbolic links and special files are not supported as deployment paths.'
        : 'This command requires a directory. Use `vercel <file>` to deploy a single file.'
    );
    return { valid: false, exitCode: 1 };
  }

  const refusal = await confirmHomeDirectory(client, path);
  if (refusal) {
    return refusal;
  }

  return { valid: true, path, isFile };
}

/**
 * Validates the directory that a deploy uploads when a repository link
 * replaces `path`, the path that `validatePaths()` accepted, with the root of
 * the repository. The root must contain `path`, and it gets the
 * home-directory confirmation of a path that the user selects.
 */
export async function validateUploadRoot(
  client: Client,
  path: string,
  repoRoot: string | undefined
): Promise<{ valid: true; path: string } | { valid: false; exitCode: number }> {
  if (!repoRoot || repoRoot === path) {
    return { valid: true, path };
  }

  const [resolvedRoot, resolvedPath] = await Promise.all([
    resolveLinks(repoRoot),
    resolveLinks(path),
  ]);
  if (resolvedRoot === resolvedPath) {
    // The root is the directory that `validatePaths()` accepted.
    return { valid: true, path: repoRoot };
  }

  if (!rootContains(repoRoot, path, resolvedRoot, resolvedPath)) {
    output.error(repoRootOutsideMessage('deploy', path, repoRoot));
    return { valid: false, exitCode: 1 };
  }

  const refusal = await confirmHomeDirectory(
    client,
    repoRoot,
    `The repository link ${toHumanPath(resolve(repoRoot, '.vercel', 'repo.json'))} makes your home directory the directory to deploy.`
  );
  return refusal ?? { valid: true, path: repoRoot };
}

/**
 * Whether the root of a repository link contains `path`, the directory that
 * the user selected. Repository discovery walks up from `path`, or asks Git.
 * The Git configuration of a checkout (`core.worktree`) can make Git name a
 * directory that does not contain `path`.
 */
export async function repoRootContains(
  repoRoot: string,
  path: string
): Promise<boolean> {
  const [resolvedRoot, resolvedPath] = await Promise.all([
    resolveLinks(repoRoot),
    resolveLinks(path),
  ]);
  return rootContains(repoRoot, path, resolvedRoot, resolvedPath);
}

/**
 * The rule of `repoRootContains()`. The paths are compared as written and
 * with their symbolic links resolved: Git reports a resolved root, and the
 * selected path can have a symbolic link in it.
 */
function rootContains(
  repoRoot: string,
  path: string,
  resolvedRoot: string,
  resolvedPath: string
): boolean {
  return isInside(repoRoot, path) || isInside(resolvedRoot, resolvedPath);
}

/**
 * The error for a repository root that does not contain `path`. `action`
 * completes "Can't": `deploy`, `pull into`.
 */
export function repoRootOutsideMessage(
  action: string,
  path: string,
  repoRoot: string
): string {
  return `Can't ${action} ${toHumanPath(path)}. Git reports the repository root ${toHumanPath(repoRoot)}, which does not contain this directory. Check \`core.worktree\` in the Git configuration and the \`GIT_WORK_TREE\` environment variable.`;
}

/**
 * Whether `path` is `directory` or a path in it after symbolic links are
 * resolved. A check of the paths as written accepts a path that a symbolic
 * link in one of its components takes out of `directory`. A path that can't be
 * resolved, such as a path that does not exist, is not in `directory`.
 */
export async function resolvesInside(
  directory: string,
  path: string
): Promise<boolean> {
  const [base, target] = await Promise.all([
    resolveExisting(directory),
    resolveExisting(path),
  ]);
  return base !== null && target !== null && isInside(base, target);
}

/**
 * Whether `path` resolves to a directory that is `directory` or is in it.
 * See `resolvesInside()`.
 */
export async function resolvesToDirectoryInside(
  directory: string,
  path: string
): Promise<boolean> {
  const stat = await fs.stat(path).catch(() => null);
  return (
    Boolean(stat?.isDirectory()) && (await resolvesInside(directory, path))
  );
}

/**
 * The path with its symbolic links resolved, or `null` when the file system
 * can't resolve it. The native call fails on some file systems where the
 * JavaScript implementation works, for example some virtual drives on
 * Windows, so the JavaScript implementation gets the second try.
 */
async function resolveExisting(path: string): Promise<string | null> {
  try {
    return await fs.realpath(path);
  } catch {
    return realpathInJavaScript(path).catch(() => null);
  }
}

/**
 * Home-directory deployment always requires interactive confirmation,
 * even with --yes, to avoid accidentally uploading personal files.
 *
 * `cause` says why the home directory is the directory to deploy when the
 * user did not select it. Returns the refusal, or `null` when the deploy can
 * continue.
 */
async function confirmHomeDirectory(
  client: Client,
  path: string,
  cause?: string
): Promise<{ valid: false; exitCode: number } | null> {
  if (!(await isHomeDirectory(path))) {
    return null;
  }

  if (!canPrompt(client)) {
    const message = `Can't deploy your home directory without interactive confirmation. ${
      cause ? `${cause} Run` : 'Run from your project directory, or run'
    } in a terminal to confirm deploying your home directory.`;
    outputActionRequired(
      client,
      {
        status: AGENT_STATUS.ACTION_REQUIRED,
        reason: AGENT_REASON.INTERACTIVE_CONFIRMATION_REQUIRED,
        message,
        userActionRequired: true,
      },
      2
    );
    output.error(message);
    return { valid: false, exitCode: 2 };
  }

  if (cause) {
    output.warning(cause);
  }
  const shouldDeployHomeDirectory = await client.input.confirm(
    `You are deploying your home directory. Do you want to continue?`,
    false
  );

  if (!shouldDeployHomeDirectory) {
    output.print(`Canceled\n`);
    return { valid: false, exitCode: 0 };
  }

  return null;
}

/**
 * Whether `path` is the home directory. Resolved paths are compared too:
 * repository discovery through Git returns a resolved path, and a symbolic
 * link in `path` can lead to the home directory.
 */
async function isHomeDirectory(path: string): Promise<boolean> {
  const home = homedir();
  return (
    path === home || (await resolveLinks(path)) === (await resolveLinks(home))
  );
}

/** Resolves symbolic links. A path that can't be resolved stays as it is. */
function resolveLinks(path: string): Promise<string> {
  return fs.realpath(path).catch(() => path);
}

/** Whether `path` is `directory` or a path in it, after normalization. */
function isInside(directory: string, path: string): boolean {
  const base = resolve(directory);
  const target = resolve(path);
  return (
    target === base || target.startsWith(base.endsWith(sep) ? base : base + sep)
  );
}
