import {
  isValidProjectName as isValidVercelProjectName,
  PROJECT_NAME_RULES as VERCEL_PROJECT_NAME_RULES,
} from '../../util/deploy/single-file';

/**
 * Template runs also require a leading letter or digit, so names such as `..`
 * cannot slip past the availability check and fail only after the repository
 * was created.
 */
export function isValidProjectName(name: string): boolean {
  return /^[a-z0-9]/.test(name) && isValidVercelProjectName(name);
}

export const PROJECT_NAME_RULES = `${VERCEL_PROJECT_NAME_RULES} They must start with a letter or digit.`;

/** The env prefix a Blob store connection uses when the template sets none. */
export const DEFAULT_BLOB_ENV_PREFIX = 'BLOB';

/** The read-write token a Blob store connection adds to a project. */
export function blobTokenEnvKey(prefix?: string | null) {
  return `${prefix || DEFAULT_BLOB_ENV_PREFIX}_READ_WRITE_TOKEN`;
}

/** The environment a template run configures and deploys to. */
export function environmentTarget(production: boolean) {
  return production ? 'production' : 'preview';
}

/** A project name derived from a repository name, or undefined if none fits. */
export function deriveProjectName(repoName: string): string | undefined {
  const name = repoName
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .slice(0, 100)
    .replace(/^-+|-+$/g, '');
  return isValidProjectName(name) ? name : undefined;
}
