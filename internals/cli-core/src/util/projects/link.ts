import fs from 'fs';
import { join, relative } from 'path';
import { ensureDir } from 'fs-extra';
import { promisify } from 'util';

import getProjectByIdOrName from '../projects/get-project-by-id-or-name';
import getOrgById from './get-org-by-id';
import type Client from '../client';
import { getAppTokenTeam } from '../app';
import {
  EnvFileSymlinkError,
  InvalidToken,
  isAPIError,
  ProjectNotFound,
} from '../errors-ts';
import { warnEnvFileSymlink } from '../env/env-file-symlink';
import type {
  Project,
  ProjectLinked,
  ProjectLinkResult,
  Org,
  ProjectLink,
} from '@vercel-internals/types';
import { prependEmoji, emoji, type EmojiLabel } from '../emoji';
import {
  getWriteCheckRoot,
  inspectWritableFile,
  isDirectory,
  writeFileNoFollow,
} from '../fs';
import { NowBuildError, getPlatformEnv } from '@vercel/build-utils';
import outputCode from '../output/code';
import { isErrnoException, isError } from '@vercel/error-utils';
import { findProjectsFromPath, getRepoLink } from '../link/repo';
import { addToGitIgnore } from '../link/add-to-gitignore';
import type { RepoProjectConfig } from '../link/repo';
import output from '../../output-manager';
import { printAlignedLabel } from '../output/print-aligned-label';
import { remoteText } from '../output/remote-text';
import { resolveProjectCwd } from './find-project-root';

const readFile = promisify(fs.readFile);
const lstat = promisify(fs.lstat);

export const VERCEL_DIR = '.vercel';
export const VERCEL_DIR_FALLBACK = '.now';
export const VERCEL_DIR_README = 'README.txt';
export const VERCEL_DIR_PROJECT = 'project.json';
export const VERCEL_DIR_REPO = 'repo.json';

export interface OwnerLookupUnavailableProjectLinked extends ProjectLinked {
  orgId?: string;
  ownerLookupUnavailable: true;
  projectRead?: true;
  projectRootDirectory?: string;
}

export function isOwnerLookupUnavailableLink(
  link: ProjectLinked
): link is OwnerLookupUnavailableProjectLinked {
  return (
    'ownerLookupUnavailable' in link && link.ownerLookupUnavailable === true
  );
}

export interface RemoteLookupSkippedProjectLinked extends ProjectLinked {
  org: Org & { slug: '' };
  remoteLookupSkipped: true;
}

export function isRemoteLookupSkippedLink(
  link: ProjectLinked
): link is RemoteLookupSkippedProjectLinked {
  return 'remoteLookupSkipped' in link && link.remoteLookupSkipped === true;
}

/**
 * A link whose project was just read from the API (for example a `.vercel`
 * link without local project metadata, or `VERCEL_PROJECT_ID`), so callers can
 * reuse it instead of fetching the project again.
 */
export interface ProjectReadProjectLinked extends ProjectLinked {
  projectRead: true;
}

export function isProjectReadLink(
  link: ProjectLinked
): link is ProjectReadProjectLinked {
  return 'projectRead' in link && link.projectRead === true;
}

/**
 * A `team_unauthorized` refusal of the owner lookup: the token can use the
 * team's resources but can't read the team itself (for example, an app token
 * without `read:team`).
 */
export function isOwnerLookupUnavailableError(error: unknown): boolean {
  return (
    isAPIError(error) &&
    error.status === 403 &&
    error.code === 'team_unauthorized'
  );
}

/** A 403 for the resource itself, not for a missing or invalid token. */
export function isForbiddenLookup(error: unknown): boolean {
  return (
    isAPIError(error) &&
    error.status === 403 &&
    !error.missingToken &&
    !error.invalidToken
  );
}

// Project links allow additional settings, but these identifiers (and an
// optional display name) must be nonempty strings.
function isValidProjectLink(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const link = value as Record<string, unknown>;
  return (
    typeof link.projectId === 'string' &&
    link.projectId.length > 0 &&
    typeof link.orgId === 'string' &&
    link.orgId.length > 0 &&
    (link.projectName === undefined ||
      (typeof link.projectName === 'string' && link.projectName.length > 0))
  );
}

// The fields of a per-directory link. The CLI writes no other field to
// `.vercel/project.json` (`linkFolderToProject()`, `writeProjectSettings()`).
const PROJECT_LINK_FIELDS = ['projectId', 'orgId', 'projectName', 'settings'];

/**
 * Decodes the content of `.vercel/project.json` into the fields of a
 * per-directory link. The file is checkout content, so each other field is
 * dropped. `repoRoot` and `projectRootDirectory` belong to a repository link:
 * they come from repository discovery (`getProjectLinkFromRepoLink()`), never
 * from this file, so a `project.json` can't move a command to a directory that
 * the user did not select. A value that is not an object stays as it is:
 * `getLinkFromDir()` reads it as no link.
 */
function decodeProjectLink(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }
  const link: Record<string, unknown> = {};
  for (const field of PROJECT_LINK_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(value, field)) {
      link[field] = (value as Record<string, unknown>)[field];
    }
  }
  return link;
}

/**
 * Returns the `<cwd>/.vercel` directory for the current project
 * with a fallback to <cwd>/.now` if it exists.
 *
 * Throws an error if *both* `.vercel` and `.now` directories exist.
 */
export function getVercelDirectory(cwd: string): string {
  const possibleDirs = [join(cwd, VERCEL_DIR), join(cwd, VERCEL_DIR_FALLBACK)];
  const existingDirs = possibleDirs.filter(d => isDirectory(d));
  if (existingDirs.length > 1) {
    throw new NowBuildError({
      code: 'CONFLICTING_CONFIG_DIRECTORIES',
      message:
        'Both `.vercel` and `.now` directories exist. Please remove the `.now` directory.',
      link: 'https://vercel.link/combining-old-and-new-config',
    });
  }
  return existingDirs[0] || possibleDirs[0];
}

export async function assertNotSymlinkedConfigPath(
  path: string
): Promise<void> {
  const stat = await lstat(path).catch(() => null);
  if (stat?.isSymbolicLink()) {
    throw new NowBuildError({
      code: 'UNSAFE_CONFIG_DIRECTORY',
      message: `Refusing to modify ${path} because it is a symbolic link.`,
    });
  }
}

/**
 * Throws `UnsafeWritePathError` when the path of a link file
 * (`.vercel/<name>`) of `directory` has a symbolic link below `root`, or when
 * the file is not a regular file. Get `root` from `getWriteCheckRoot()`: a
 * directory argument can go through a symbolic link. Call this before the
 * first change, so that a refusal changes nothing.
 */
export async function inspectLinkFiles(
  directory: string,
  names: string[],
  root: string = directory
): Promise<void> {
  for (const name of names) {
    await inspectWritableFile(join(directory, VERCEL_DIR, name), root);
  }
}

export async function getProjectLink(
  client: Client,
  path: string,
  projectName?: string,
  projectNameIsExplicit?: boolean
): Promise<ProjectLink | null> {
  // Prefer an explicit per-directory link (`.vercel/project.json`) over a
  // repository-level link (`.vercel/repo.json`). This prevents scenarios where
  // a freshly-created local link (e.g. after `vc link`) is ignored and the
  // user is re-prompted to select a repo-linked project again.
  // When `projectNameIsExplicit` is true, the caller is resolving a user-
  // supplied `--project` value, so mismatched local links must not win.
  const dirLink = await getLinkFromDir(getVercelDirectory(path));
  if (dirLink) {
    if (!projectNameIsExplicit || !projectName) {
      return dirLink;
    }

    if (
      dirLink.projectId === projectName ||
      dirLink.projectName === projectName
    ) {
      return dirLink;
    }
  }
  return await getProjectLinkFromRepoLink(
    client,
    path,
    projectName,
    projectNameIsExplicit
  );
}

async function getProjectLinkFromRepoLink(
  client: Client,
  path: string,
  projectName?: string,
  projectNameIsExplicit?: boolean
): Promise<ProjectLink | null> {
  const repoLink = await getRepoLink(client, path);
  if (!repoLink?.repoConfig) {
    return null;
  }
  const projects = findProjectsFromPath(
    repoLink.repoConfig.projects,
    relative(repoLink.rootPath, path)
  );
  let project: RepoProjectConfig | undefined;

  if (projectName && projectNameIsExplicit) {
    project = repoLink.repoConfig.projects.find(
      p => p.id === projectName || p.name === projectName
    );
  } else if (projects.length === 1) {
    project = projects[0];
  } else {
    const selectableProjects =
      projects.length > 0 ? projects : repoLink.repoConfig.projects;

    // If --project flag was provided, match by ID or name
    if (projectName) {
      project = selectableProjects.find(
        p => p.id === projectName || p.name === projectName
      );
    }

    // Fall back to interactive selection if no project was found
    if (!project) {
      if (client.nonInteractive) {
        if (selectableProjects.length === 1) {
          project = selectableProjects[0];
        } else {
          return null;
        }
      } else {
        project = await client.input.select({
          message: `Please select a Project:`,
          // repo.json is checkout content, so its names are untrusted text.
          choices: selectableProjects.map(p => ({
            value: p,
            name: remoteText(String(p.name ?? p.id)),
          })),
        });
      }
    }
  }
  if (project) {
    // Prefer project-level orgId, fall back to top-level for backwards compat
    const orgId = project.orgId ?? repoLink.repoConfig.orgId;
    if (!orgId) {
      const projectInfo = [
        project.name ? `name: "${remoteText(project.name)}"` : '',
        project.directory
          ? `directory: "${remoteText(project.directory)}"`
          : '',
      ]
        .filter(Boolean)
        .join(', ');
      const details = projectInfo ? ` Project: { ${projectInfo} }.` : '';
      throw new Error(
        `Could not determine org ID from repo.json config at "${repoLink.repoConfigPath}".${details} Please re-link the repository.`
      );
    }
    return {
      repoRoot: repoLink.rootPath,
      orgId,
      projectId: project.id,
      projectName: project.name,
      projectRootDirectory: project.directory,
    };
  }
  return null;
}

/**
 * The linked project ID in `dir`, read synchronously for exit listeners, which
 * can't await. Matches what `getLinkFromDir()` accepts as a link.
 */
export function getLinkedProjectIdSync(dir: string): string | undefined {
  try {
    const link = JSON.parse(
      fs.readFileSync(join(dir, VERCEL_DIR_PROJECT), 'utf8')
    );
    return isValidProjectLink(link) ? link.projectId : undefined;
  } catch {
    return undefined;
  }
}

export async function getLinkFromDir<T = ProjectLink>(
  dir: string
): Promise<T | null> {
  try {
    const json = await readFile(join(dir, VERCEL_DIR_PROJECT), 'utf8');

    const link = decodeProjectLink(JSON.parse(json)) as T;

    if (!isValidProjectLink(link)) {
      const raw = link as Record<string, unknown> | null;
      const projectId = raw?.projectId;
      const orgId = raw?.orgId;
      const hasPlainLinkIds =
        typeof projectId === 'string' &&
        projectId.length > 0 &&
        typeof orgId === 'string' &&
        orgId.length > 0;
      if (!hasPlainLinkIds) {
        // `vercel pull` with a repo-level link writes settings-only `project.json`
        // (see writeProjectSettings). Treat as no per-directory link and fall
        // back to `.vercel/repo.json` resolution.
        return null;
      }
      throw new Error(
        `Project Settings are invalid. To link your project again, remove the ${dir} directory.`
      );
    }

    return link;
  } catch (err: unknown) {
    // link file does not exists, project is not linked
    if (
      isErrnoException(err) &&
      err.code &&
      ['ENOENT', 'ENOTDIR'].includes(err.code)
    ) {
      return null;
    }

    // link file can't be read
    if (isError(err) && err.name === 'SyntaxError') {
      throw new Error(
        `Project Settings could not be retrieved. To link your project again, remove the ${dir} directory.`
      );
    }

    throw err;
  }
}

/**
 * True when `cwd` is already linked locally: a `.vercel/project.json` in this
 * directory, or a repo.json project whose root directory contains `cwd`.
 * Invalid link files are treated as not linked.
 *
 * Unlike `getProjectLink`, this never prompts to disambiguate repo projects.
 *
 * It reads the filesystem only and starts no Git process. Startup calls it
 * for every command, before the command runs, in a directory that nobody has
 * checked. A program that starts there by its bare name can be a file that
 * the directory supplies.
 */
export async function hasLocalProjectLink(
  client: Client,
  cwd: string
): Promise<boolean> {
  try {
    if (await getLinkFromDir(getVercelDirectory(cwd))) {
      return true;
    }
  } catch {
    // Invalid or conflicting project.json — still check repo.json.
  }

  try {
    const repoLink = await getRepoLink(client, cwd, { git: false });
    if (!repoLink?.repoConfig) {
      return false;
    }
    const projects = findProjectsFromPath(
      repoLink.repoConfig.projects,
      relative(repoLink.rootPath, cwd)
    );
    return projects.length > 0;
  } catch {
    return false;
  }
}

async function hasProjectLink(
  client: Client,
  projectLink: ProjectLink,
  path: string
): Promise<boolean> {
  // "linked" via env vars?
  const VERCEL_ORG_ID = getPlatformEnv('ORG_ID');
  const VERCEL_PROJECT_ID = getPlatformEnv('PROJECT_ID');
  if (
    VERCEL_ORG_ID === projectLink.orgId &&
    VERCEL_PROJECT_ID === projectLink.projectId
  ) {
    return true;
  }

  // linked via `repo.json`?
  const repoLink = await getRepoLink(client, path);
  if (repoLink?.repoConfig) {
    const matchingProject = repoLink.repoConfig.projects.find(
      p => p.id === projectLink.projectId
    );
    if (matchingProject) {
      // Prefer project-level orgId, fall back to top-level for backwards compat
      const orgId = matchingProject.orgId ?? repoLink.repoConfig.orgId;
      if (!orgId) {
        throw new Error(
          `Invalid "repo.json": missing "orgId" for project "${matchingProject.id}" and no top-level "orgId" is defined.`
        );
      }
      if (orgId === projectLink.orgId) {
        return true;
      }
    }
  }

  // if the project is already linked, we skip linking
  const link = await getLinkFromDir(getVercelDirectory(path));
  if (
    link &&
    link.orgId === projectLink.orgId &&
    link.projectId === projectLink.projectId
  ) {
    return true;
  }

  return false;
}

export interface GetLinkedProjectOptions {
  /**
   * Resolves only from the explicit project name and the environment, never
   * from `.vercel` link files, and uses `cwd` without searching above it.
   */
  ignoreLocalLink?: boolean;
  /** Suppress human progress and diagnostics so the caller can format errors. */
  quiet?: boolean;
  /** Keeps the project lookup URL out of the `--debug` output. */
  redactUrl?: boolean;
  cwd?: string;
  projectName?: string;
  projectNameIsExplicit?: boolean;
  scopeIsExplicit?: boolean;
  /** Account to use when the caller already knows the named project's scope. */
  projectAccountId?: string;
  /**
   * Allows deploying with a project-scoped token, which can fetch the
   * linked project, but cannot fetch the owning user/team.
   */
  allowOwnerLookupFallback?: boolean;
  /**
   * Fetches the project without fetching its owner. Preserves existing account
   * scoping; callers must handle an empty org slug without inferring owner labels.
   */
  skipOwnerLookup?: boolean;
  /** Uses local link metadata without fetching the owner or project. */
  skipRemoteLookup?: boolean;
  /**
   * Uses local link metadata when an app token can't read the linked project,
   * such as one granted env var scopes without `read:project`.
   */
  allowProjectLookupFallback?: boolean;
  /**
   * With `allowProjectLookupFallback`, requires the project name in the local
   * link. Without it, a link with only IDs (such as `VERCEL_ORG_ID` and
   * `VERCEL_PROJECT_ID`) uses the project ID as the name, which only works
   * where the name is a label.
   */
  fallbackRequiresProjectName?: boolean;
  /**
   * Resolves the project directory from declarative config only, so a JS/TS
   * config in the checkout is never compiled during discovery.
   */
  allowConfigExecution?: boolean;
  /**
   * Reads only the link in `cwd` (or `options.cwd`) without walking up to a
   * parent project root or running service detection.
   */
  skipProjectRootResolution?: boolean;
}

export type ProjectLinkResultWithOrgId = ProjectLinkResult & {
  orgId?: string;
  projectRootDirectory?: string;
};

// Link files are local input, so only trust IDs that are safe in a URL path.
const SAFE_LINK_ID = /^[A-Za-z0-9_-]+$/;

function getLocalProjectLink(
  link: ProjectLink & { repoRoot?: string; projectRootDirectory?: string },
  { useIdAsName = false }: { useIdAsName?: boolean } = {}
): ProjectLinkResultWithOrgId | null {
  const projectName =
    link.projectName || (useIdAsName ? link.projectId : undefined);
  if (
    !projectName ||
    !SAFE_LINK_ID.test(link.projectId) ||
    !SAFE_LINK_ID.test(link.orgId)
  ) {
    return null;
  }
  const settings = (link as ProjectLink & { settings?: Partial<Project> })
    .settings;
  // Repository links use "." to mean the repository root. The Project API
  // represents that same setting as null, so never forward the local marker.
  const localRootDirectory =
    link.projectRootDirectory ?? settings?.rootDirectory ?? null;
  const rootDirectory = localRootDirectory === '.' ? null : localRootDirectory;
  const project: Project = {
    ...settings,
    id: link.projectId,
    accountId: link.orgId,
    name: projectName,
    createdAt: settings?.createdAt ?? 0,
    updatedAt: settings?.updatedAt ?? settings?.createdAt ?? 0,
    rootDirectory,
  };

  const localProjectLink: RemoteLookupSkippedProjectLinked = {
    status: 'linked',
    org: {
      type: link.orgId.startsWith('team_') ? 'team' : 'user',
      id: link.orgId,
      slug: '',
    },
    project,
    repoRoot: link.repoRoot,
    remoteLookupSkipped: true,
  };

  return {
    ...localProjectLink,
    projectRootDirectory: link.projectRootDirectory,
    orgId: link.orgId,
  };
}

function throwProjectLookupError(client: Client, err: unknown): never {
  if (isAPIError(err) && err.status === 403) {
    output.stopSpinner();

    if (err.missingToken || err.invalidToken) {
      throw new InvalidToken(client.authConfig.tokenSource);
    } else if (err.code === 'forbidden' || err.code === 'team_unauthorized') {
      throw new NowBuildError({
        message: `Could not retrieve Project Settings. To link your Project, remove the ${outputCode(
          VERCEL_DIR
        )} directory and deploy again.`,
        code: 'PROJECT_UNAUTHORIZED',
        link: 'https://vercel.link/cannot-load-project-settings',
      });
    }
  }

  // Not a special case 403, we should still throw it
  throw err;
}

export async function getLinkedProject(
  client: Client,
  options: GetLinkedProjectOptions = {}
): Promise<ProjectLinkResultWithOrgId> {
  const VERCEL_ORG_ID = getPlatformEnv('ORG_ID');
  const VERCEL_PROJECT_ID = getPlatformEnv('PROJECT_ID');
  const shouldUseEnv = Boolean(VERCEL_ORG_ID && VERCEL_PROJECT_ID);
  const projectName = options.projectName;
  const projectNameIsExplicit = options.projectNameIsExplicit === true;
  const explicitProjectName = projectNameIsExplicit ? projectName : undefined;
  const hasExplicitProject = Boolean(explicitProjectName);
  const shouldUseEnvContext = shouldUseEnv && !hasExplicitProject;

  // The other callers keep the call that they have, with three arguments.
  const lookUpProject = (nameOrId: string, accountId?: string) =>
    options.redactUrl
      ? getProjectByIdOrName(client, nameOrId, accountId, undefined, {
          redactUrl: true,
        })
      : getProjectByIdOrName(client, nameOrId, accountId);

  let path = options.cwd ?? client.cwd;
  const ignoreLocalLink = options.ignoreLocalLink === true;
  if (
    !ignoreLocalLink &&
    !options.skipProjectRootResolution &&
    !shouldUseEnvContext
  ) {
    path = await resolveProjectCwd(path, {
      allowConfigExecution: options.allowConfigExecution,
    });
  }

  if (
    !hasExplicitProject &&
    (VERCEL_ORG_ID || VERCEL_PROJECT_ID) &&
    !shouldUseEnv
  ) {
    if (!options.quiet) {
      output.error(
        `You specified ${
          VERCEL_ORG_ID ? '`VERCEL_ORG_ID`' : '`VERCEL_PROJECT_ID`'
        } but you forgot to specify ${
          VERCEL_ORG_ID ? '`VERCEL_PROJECT_ID`' : '`VERCEL_ORG_ID`'
        }. You need to specify both to deploy to a custom project.\n`
      );
    }
    return { status: 'error', exitCode: 1 };
  }

  let link: ProjectLink | null;
  let explicitlyResolvedProject: Project | null = null;
  let orgId: string | undefined;
  if (explicitProjectName) {
    const pinnedAccountId = options.projectAccountId;
    const hasExplicitScope = options.scopeIsExplicit === true;
    const matchingLocalLink =
      pinnedAccountId || hasExplicitScope || shouldUseEnv || ignoreLocalLink
        ? null
        : await getProjectLink(client, path, explicitProjectName, true);
    const fallbackOrgId = shouldUseEnv
      ? VERCEL_ORG_ID
      : (matchingLocalLink?.orgId ?? client.config.currentTeam);
    const lookupOrgId =
      pinnedAccountId ??
      (hasExplicitScope ? client.config.currentTeam : fallbackOrgId);
    orgId = lookupOrgId;
    let apiProject: Project | ProjectNotFound | null = null;
    let forbidden: unknown;
    try {
      apiProject = await lookUpProject(explicitProjectName, lookupOrgId);
    } catch (err: unknown) {
      if (!options.allowProjectLookupFallback || !isForbiddenLookup(err)) {
        throw err;
      }
      forbidden = err;
    }
    // The API answers 404 or 403 for a project the token can't read. A
    // project ID names the project as a local link does, so an app token
    // bound to the team may use it the same way.
    if (
      options.allowProjectLookupFallback &&
      explicitProjectName.startsWith('prj_') &&
      (forbidden || apiProject instanceof ProjectNotFound)
    ) {
      const appTeam = await getAppTokenTeam(client);
      const explicitLink =
        appTeam && (!lookupOrgId || lookupOrgId === appTeam.id)
          ? getLocalProjectLink(
              { projectId: explicitProjectName, orgId: appTeam.id },
              { useIdAsName: !options.fallbackRequiresProjectName }
            )
          : null;
      if (explicitLink) {
        return explicitLink;
      }
    }
    if (forbidden) {
      throw forbidden;
    }
    explicitlyResolvedProject =
      apiProject instanceof ProjectNotFound ? null : apiProject;
    if (explicitlyResolvedProject === null) {
      link = null;
    } else {
      const resolvedOrgId =
        explicitlyResolvedProject.accountId ??
        lookupOrgId ??
        matchingLocalLink?.orgId;
      let localLink =
        matchingLocalLink?.projectId === explicitlyResolvedProject.id
          ? matchingLocalLink
          : null;
      if (!localLink && !ignoreLocalLink) {
        try {
          localLink = await getProjectLink(
            client,
            path,
            explicitlyResolvedProject.id,
            true
          );
        } catch (err) {
          output.debug(
            `Ignoring local project metadata after explicit project resolution: ${err}`
          );
        }
      }
      link = resolvedOrgId
        ? {
            ...(localLink?.projectId === explicitlyResolvedProject.id &&
            localLink.orgId === resolvedOrgId
              ? localLink
              : {}),
            projectId: explicitlyResolvedProject.id,
            orgId: resolvedOrgId,
          }
        : null;
    }
  } else {
    link = shouldUseEnvContext
      ? { orgId: VERCEL_ORG_ID!, projectId: VERCEL_PROJECT_ID! }
      : ignoreLocalLink
        ? null
        : await getProjectLink(
            client,
            path,
            projectName,
            projectNameIsExplicit
          );
    if (link) {
      orgId = link.orgId;
    }
  }

  if (!link) {
    return { status: 'not_linked', org: null, project: null, orgId };
  }

  const localLink = getLocalProjectLink(link);
  if (options.skipRemoteLookup && localLink) {
    return localLink;
  }
  const fallbackLink = options.allowProjectLookupFallback
    ? getLocalProjectLink(link, {
        useIdAsName: !options.fallbackRequiresProjectName,
      })
    : null;

  if (!options.quiet) output.spinner('Retrieving project…', 1000);
  let org: Org | null = null;
  let project: Project | ProjectNotFound | null = null;
  let ownerLookupUnavailable = false;
  // A 403 reading the project, kept to rethrow unless the local link is used.
  let projectLookupForbidden: unknown;
  try {
    const [orgResult, projectResult] = await Promise.allSettled([
      options.skipOwnerLookup
        ? Promise.resolve<Org>({
            // Match the API client's scoping for legacy personal accounts.
            type: link.orgId.startsWith('team_') ? 'team' : 'user',
            id: link.orgId,
            // Owner metadata is unknown; display only the project name.
            slug: '',
          })
        : getOrgById(client, link.orgId),
      explicitlyResolvedProject
        ? Promise.resolve(explicitlyResolvedProject)
        : lookUpProject(link.projectId, link.orgId),
    ]);

    if (orgResult.status === 'fulfilled') {
      org = orgResult.value;
    } else if (
      isAPIError(orgResult.reason) &&
      (orgResult.reason.status === 404 ||
        orgResult.reason.code === 'not_found' ||
        orgResult.reason.code === 'mock_unimplemented')
    ) {
      org = null;
    } else if (
      options.allowOwnerLookupFallback &&
      isOwnerLookupUnavailableError(orgResult.reason)
    ) {
      ownerLookupUnavailable = true;
    } else {
      throw orgResult.reason;
    }

    if (projectResult.status === 'fulfilled') {
      project = projectResult.value;
    } else if (
      isAPIError(projectResult.reason) &&
      (projectResult.reason.status === 404 ||
        projectResult.reason.code === 'not_found' ||
        projectResult.reason.code === 'mock_unimplemented')
    ) {
      project = new ProjectNotFound(link.projectId);
    } else if (fallbackLink && isForbiddenLookup(projectResult.reason)) {
      projectLookupForbidden = projectResult.reason;
      project = new ProjectNotFound(link.projectId);
    } else {
      throw projectResult.reason;
    }
  } catch (err: unknown) {
    throwProjectLookupError(client, err);
  } finally {
    output.stopSpinner();
  }

  // The API answers 404 or 403 for a project the token can't read. Only an app
  // token bound to the linked team may then trust the local link.
  if (fallbackLink && project instanceof ProjectNotFound) {
    const appTeam = await getAppTokenTeam(client);
    if (appTeam?.id === link.orgId) {
      return fallbackLink;
    }
    if (projectLookupForbidden) {
      throwProjectLookupError(client, projectLookupForbidden);
    }
  }

  if (ownerLookupUnavailable) {
    if (project && !(project instanceof ProjectNotFound)) {
      const ownerId = project.accountId || link.orgId;
      const ownerLookupUnavailableLink: OwnerLookupUnavailableProjectLinked = {
        status: 'linked',
        org: {
          type: ownerId.startsWith('team_') ? 'team' : 'user',
          id: ownerId,
          slug: ownerId,
        },
        project,
        repoRoot: link.repoRoot,
        projectRootDirectory: link.projectRootDirectory,
        orgId: link.orgId,
        ownerLookupUnavailable: true,
        projectRead: true,
      };
      return ownerLookupUnavailableLink;
    }
  }

  if (!org || !project || project instanceof ProjectNotFound) {
    if (shouldUseEnvContext) {
      if (!options.quiet) {
        output.error(
          `Project not found (${JSON.stringify({
            VERCEL_PROJECT_ID,
            VERCEL_ORG_ID,
          })})\n`
        );
      }
      return { status: 'error', exitCode: 1, orgId };
    }

    if (!options.quiet) {
      output.print(
        prependEmoji(
          'Your Project was either deleted, transferred to a new Team, or you don’t have access to it anymore.\n',
          emoji('warning')
        )
      );
    }
    return {
      status: 'not_linked',
      org: null,
      project: null,
      orgId: link.orgId,
    };
  }

  const projectReadLink: ProjectReadProjectLinked = {
    status: 'linked',
    org,
    project,
    repoRoot: link.repoRoot,
    projectRead: true,
  };
  return {
    ...projectReadLink,
    projectRootDirectory: link.projectRootDirectory,
    orgId: link.orgId,
  };
}

const VERCEL_DIR_README_CONTENT = `> Why do I have a folder named ".vercel" in my project?
The ".vercel" folder is created when you link a directory to a Vercel project.

> What does the "project.json" file contain?
The "project.json" file contains:
- The ID of the Vercel project that you linked ("projectId")
- The ID of the user or team your Vercel project is owned by ("orgId")

> Should I commit the ".vercel" folder?
No, you should not share the ".vercel" folder with anyone.
Upon creation, it will be automatically added to your ".gitignore" file.
`;

export async function writeReadme(path: string, root: string = path) {
  await assertNotSymlinkedConfigPath(join(path, VERCEL_DIR));
  // Replaces the file. Does not write through a symbolic link below `root`.
  await writeFileNoFollow(
    join(path, VERCEL_DIR, VERCEL_DIR_README),
    VERCEL_DIR_README_CONTENT,
    root
  );
}

export async function linkFolderToProject(
  client: Client,
  path: string,
  projectLink: ProjectLink,
  projectName: string,
  orgSlug: string,
  successEmoji: EmojiLabel = 'link',
  autoConfirm: boolean = false,
  pullEnv: boolean = true,
  resultLabel: 'Linked' | 'Created' = 'Linked'
) {
  // if the project is already linked, we skip linking
  if (await hasProjectLink(client, projectLink, path)) {
    return;
  }

  const root = getWriteCheckRoot(client.cwd, path);
  try {
    await assertNotSymlinkedConfigPath(join(path, VERCEL_DIR));
    await inspectLinkFiles(path, [VERCEL_DIR_PROJECT, VERCEL_DIR_README], root);
    await ensureDir(join(path, VERCEL_DIR));
  } catch (err: unknown) {
    if (isErrnoException(err) && err.code === 'ENOTDIR') {
      // folder couldn't be created because
      // we're deploying a static file
      return;
    }
    throw err;
  }

  // Replaces the file. Does not write through a symbolic link below `root`.
  await writeFileNoFollow(
    join(path, VERCEL_DIR, VERCEL_DIR_PROJECT),
    JSON.stringify({
      ...projectLink,
      projectName,
    }),
    root
  );

  await writeReadme(path, root);

  // update .gitignore (silent — git status surfaces the change on demand)
  await addToGitIgnore(path);

  output.print('\n');
  printAlignedLabel(resultLabel, `${orgSlug}/${projectName}`, { gutter: '✓' });

  if (!pullEnv) {
    return;
  }

  // Skip env pull prompt in CI/non-TTY and in `--non-interactive` (agents, scripts).
  if (!client.stdin.isTTY || client.nonInteractive) {
    return;
  }

  output.print('\n');

  const pullEnvConfirmed =
    autoConfirm ||
    (await client.input.confirm(
      'Pull development environment variables into .env.local?',
      true
    ));

  if (pullEnvConfirmed) {
    const originalCwd = client.cwd;
    try {
      client.cwd = path;

      const args = autoConfirm ? ['--yes'] : [];
      const { default: pull } = await import('../../commands/env/pull');
      const exitCode = await pull(client, args, 'vercel-cli:link');

      if (exitCode !== 0) {
        output.error(
          'Failed to pull environment variables. You can run `vc env pull` manually.'
        );
      }
    } catch (error: unknown) {
      if (error instanceof EnvFileSymlinkError) {
        warnEnvFileSymlink(client, error);
      } else {
        output.error(
          'Failed to pull environment variables. You can run `vc env pull` manually.'
        );
      }
    } finally {
      client.cwd = originalCwd;
    }
  }
}
