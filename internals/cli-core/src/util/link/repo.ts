import chalk from 'chalk';
import pluralize from 'pluralize';
import { homedir } from 'os';
import { basename, join } from 'path';
import { normalizePath, traverseUpDirectories } from '@vercel/build-utils';
import { lstat, readJSON } from 'fs-extra';
import toHumanPath from '../humanize-path';
import {
  assertNotSymlinkedConfigPath,
  inspectLinkFiles,
  VERCEL_DIR,
  VERCEL_DIR_README,
  VERCEL_DIR_REPO,
  writeReadme,
} from '../projects/link';
import { getWriteCheckRoot, writeFileNoFollow } from '../fs';
import { getRemoteUrls } from '../create-git-meta';
import link from '../output/link';
import type { EmojiLabel } from '../emoji';
import { addToGitIgnore } from './add-to-gitignore';
import type Client from '../client';
import type { Framework } from '@vercel/frameworks';
import type { Project } from '@vercel-internals/types';
import { getGitConfigPath, getGitRootDirectory } from '../git-helpers';
import output from '../../output-manager';
import { printAlignedLabel } from '../output/print-aligned-label';

const home = homedir();

export interface RepoProjectConfig {
  id: string;
  name: string;
  directory: string;
  orgId?: string;
}

export interface RepoProjectsConfig {
  /**
   * @deprecated Use `orgId` on each project entry instead.
   * Kept for backwards compatibility with older `repo.json` files.
   */
  orgId?: string;
  remoteName: string;
  projects: RepoProjectConfig[];
}

export interface RepoLink {
  rootPath: string;
  repoConfigPath: string;
  repoConfig?: RepoProjectsConfig;
}

export interface ResolvedGitRemote {
  rootPath: string;
  remoteName: string;
  repoUrl: string;
}

export interface EnsureRepoLinkOptions {
  yes: boolean;
  overwrite: boolean;
}

interface NewProject {
  newProject?: true;
  rootDirectory?: string;
  name: string;
  framework: Framework;
}

/**
 * Given a directory path `cwd`, finds the root of the Git repository
 * and returns the parsed `.vercel/repo.json` file if the repository
 * has already been linked.
 */
export async function getRepoLink(
  client: Client,
  cwd: string,
  { git = !client.filesystemOnlyRepoDiscovery }: { git?: boolean } = {}
): Promise<RepoLink | undefined> {
  // Determine where the root of the repo is. `git: false` starts no Git
  // process; see `findRepoRoot`.
  const rootPath = await findRepoRoot(cwd, { git });
  if (!rootPath) return undefined;

  // Read the `repo.json`, if this repo has already been linked
  const repoConfigPath = join(rootPath, VERCEL_DIR, VERCEL_DIR_REPO);
  const repoConfig: RepoProjectsConfig = await readJSON(repoConfigPath).catch(
    err => {
      if (err.code !== 'ENOENT') throw err;
    }
  );

  return { rootPath, repoConfig, repoConfigPath };
}

export async function resolveGitRemote(
  client: Client,
  rootPath: string,
  {
    yes,
    existingRemoteName,
  }: {
    yes: boolean;
    /** When set, skip remote selection and use this remote. */
    existingRemoteName?: string;
  }
): Promise<ResolvedGitRemote | undefined> {
  // Use getGitConfigPath to correctly resolve the config path for
  // regular repos, worktrees, and submodules. Falls back to the
  // traditional path if git commands fail.
  const gitConfigPath =
    getGitConfigPath({ cwd: rootPath }) ?? join(rootPath, '.git/config');
  const remoteUrls = await getRemoteUrls(gitConfigPath);
  if (!remoteUrls) {
    return undefined;
  }

  let remoteName: string;
  if (existingRemoteName) {
    // Re-use the remote from the existing repo.json
    remoteName = existingRemoteName;
    if (!remoteUrls[remoteName]) {
      throw new Error(
        `Git remote "${remoteName}" from repo.json no longer exists`
      );
    }
  } else {
    remoteName = await selectGitRemote(client, Object.keys(remoteUrls), yes);
  }

  return { rootPath, remoteName, repoUrl: remoteUrls[remoteName] };
}

/** Selects from a non-empty list of local Git remote names. */
export async function selectGitRemote(
  client: Client,
  names: string[],
  yes = false
): Promise<string> {
  const remoteNames = [...names].sort();
  const defaultRemote = remoteNames.includes('origin')
    ? 'origin'
    : remoteNames[0];
  if (remoteNames.length === 1 || yes) {
    return defaultRemote;
  }
  return client.input.select({
    message: 'Which Git remote should be used?',
    choices: remoteNames.map(name => ({ name, value: name })),
    default: defaultRemote,
  });
}

/**
 * Replaces `repo.json`. Does not write through a symbolic link below `root`.
 */
async function writeRepoConfig(
  repoConfigPath: string,
  repoConfig: RepoProjectsConfig,
  root: string
): Promise<void> {
  await writeFileNoFollow(
    repoConfigPath,
    `${JSON.stringify(repoConfig, null, 2)}\n`,
    root
  );
}

export async function fetchProjectsForRepoUrl(
  client: Client,
  repoUrl: string,
  orgId: string
): Promise<Project[]> {
  const query = new URLSearchParams({ repoUrl });
  const projectsIterator = client.fetchPaginated<{
    projects: Project[];
  }>(`/v9/projects?${query}`, { accountId: orgId });

  let projects: Project[] = [];
  for await (const chunk of projectsIterator) {
    projects = projects.concat(chunk.projects);
  }
  return projects;
}

export async function linkRepoProject(
  client: Client,
  cwd: string,
  {
    project,
    orgId,
    orgSlug,
    remoteName,
    successEmoji = 'link',
  }: {
    project: Project;
    orgId: string;
    orgSlug: string;
    remoteName: string;
    successEmoji?: EmojiLabel;
  }
): Promise<RepoLink> {
  const repoLink = await getRepoLink(client, cwd);
  if (!repoLink) {
    throw new Error('Could not determine Git repository root directory');
  }

  const directory = normalizePath(project.rootDirectory || '.');
  const projectConfig: RepoProjectConfig = {
    id: project.id,
    name: project.name,
    directory,
    orgId,
  };
  const existingProjects = repoLink.repoConfig?.projects ?? [];
  const filteredProjects = existingProjects.filter(
    p => p.id !== project.id && normalizePath(p.directory) !== directory
  );
  const repoConfig: RepoProjectsConfig = {
    remoteName,
    projects: [...filteredProjects, projectConfig],
  };

  const root = getWriteCheckRoot(client.cwd, repoLink.rootPath);
  await assertNotSymlinkedConfigPath(join(repoLink.rootPath, VERCEL_DIR));
  await inspectLinkFiles(
    repoLink.rootPath,
    [VERCEL_DIR_REPO, VERCEL_DIR_README],
    root
  );
  await writeRepoConfig(repoLink.repoConfigPath, repoConfig, root);
  await writeReadme(repoLink.rootPath, root);
  await addToGitIgnore(repoLink.rootPath);

  output.print('\n');
  printAlignedLabel('Linked', `${orgSlug}/${project.name}`, { gutter: '✓' });

  return {
    repoConfig,
    repoConfigPath: repoLink.repoConfigPath,
    rootPath: repoLink.rootPath,
  };
}

/**
 * Runs the project discovery flow: selects org, discovers/creates projects,
 * and returns the selected projects as `RepoProjectConfig[]`.
 *
 * This is the shared core used by both `ensureRepoLink` and `addRepoLink`.
 *
 * @param existingProjectIds - Set of project IDs already in repo.json,
 *   used to filter out already-linked projects from the API results.
 * @param existingDirectories - Set of directories already linked in repo.json,
 *   used to filter out locally-detected projects that are already covered.
 */
async function discoverRepoProjects(
  client: Client,
  rootPath: string,
  {
    yes,
    existingProjectIds,
    existingDirectories,
    existingRemoteName,
  }: {
    yes: boolean;
    existingProjectIds?: Set<string>;
    existingDirectories?: Set<string>;
    /** When set, skip the remote selection prompt and use this remote. */
    existingRemoteName?: string;
  }
): Promise<
  | { remoteName: string; projects: RepoProjectConfig[]; orgSlug: string }
  | undefined
> {
  const { Separator } = await import('@inquirer/checkbox');
  const { default: slugify } = await import('@sindresorhus/slugify');
  const { default: selectOrg } = await import('../input/select-org');
  const { default: createProject } = await import('../projects/create-project');
  const { repoInfoToUrl } = await import('../git/repo-info-to-url');
  const { connectGitProvider, parseRepoUrl } = await import(
    '../git/connect-git-provider'
  );
  // Detect the projects on the filesystem out of band, so that
  // they will be ready by the time the projects are listed
  const detectedProjectsPromise = import('../projects/detect-projects')
    .then(({ detectProjects }) => detectProjects(rootPath))
    .catch(err => {
      output.debug(`Failed to detect local projects: ${err}`);
      return new Map<string, Framework[]>();
    });

  const promptAction = existingRemoteName ? 'add' : 'link';
  const confirmMessage =
    promptAction === 'add'
      ? `Add Project(s) for Git repository at ${chalk.dim(
          `"${toHumanPath(rootPath)}"`
        )}?`
      : `Link Git repository at ${chalk.dim(
          `"${toHumanPath(rootPath)}"`
        )} to your Project(s)?`;

  const shouldLink = yes || (await client.input.confirm(confirmMessage, true));

  if (!shouldLink) {
    output.print(`  Canceled. Repository not linked.\n`);
    return;
  }

  const org = await selectOrg(client, 'Which team?', yes);
  client.config.currentTeam = org.type === 'team' ? org.id : undefined;

  const remote = await resolveGitRemote(client, rootPath, {
    yes,
    existingRemoteName,
  });
  if (!remote) {
    throw new Error('Could not determine Git remote URLs');
  }
  const { remoteName, repoUrl } = remote;
  const parsedRepoUrl = parseRepoUrl(repoUrl);
  if (!parsedRepoUrl) {
    throw new Error(`Failed to parse Git URL: ${repoUrl}`);
  }
  const repoUrlLink = output.link(repoUrl, repoInfoToUrl(parsedRepoUrl), {
    fallback: () => link(repoUrl),
  });
  output.spinner(
    `Fetching Projects for ${repoUrlLink} under ${chalk.bold(org.slug)}…`
  );
  const detectedProjects = await detectedProjectsPromise;
  let projects = await fetchProjectsForRepoUrl(client, repoUrl, org.id);

  // Filter out projects that are already linked in repo.json (by ID or directory)
  if (existingProjectIds || existingDirectories) {
    projects = projects.filter(p => {
      if (existingProjectIds?.has(p.id)) return false;
      if (existingDirectories?.has(normalizePath(p.rootDirectory || '.')))
        return false;
      return true;
    });
  }

  if (projects.length === 0) {
    output.print(
      `  No Projects are linked to ${repoUrlLink} under ${chalk.bold(org.slug)}.\n`
    );
  } else {
    output.print(
      `  Found ${pluralize(
        'Project',
        projects.length,
        true
      )} linked to ${repoUrlLink} under ${chalk.bold(org.slug)}\n`
    );
  }

  // For any projects that already exists on Vercel, remove them from the
  // locally detected directories. Any remaining ones will be prompted to
  // create new Projects for.
  for (const project of projects) {
    detectedProjects.delete(project.rootDirectory ?? '');
  }
  // Also remove detected projects whose directories are already linked
  // in the existing repo.json (e.g. linked to a different org).
  // detectProjects() uses '' for root, while repo.json uses '.', so normalize.
  if (existingDirectories) {
    for (const dir of existingDirectories) {
      detectedProjects.delete(dir === '.' ? '' : dir);
    }
  }

  const detectedProjectsCount = Array.from(detectedProjects.values()).reduce(
    (o, f) => o + f.length,
    0
  );
  if (detectedProjectsCount > 0) {
    output.print(
      `  Detected ${pluralize(
        'new Project',
        detectedProjectsCount,
        true
      )} that may be created.\n`
    );
  }

  let selected: (Project | NewProject)[];
  if (yes) {
    selected = projects;
  } else {
    const addSeparators = projects.length > 0 && detectedProjectsCount > 0;
    selected = await client.input.checkbox<Project | NewProject>({
      message: `Which Projects should be ${
        projects.length ? 'linked to' : 'created'
      }?`,
      choices: [
        ...(addSeparators
          ? [new Separator('----- Existing Projects -----')]
          : []),
        ...projects.map(project => {
          const dir = project.rootDirectory || '.';
          return {
            name: `${org.slug}/${project.name} ${chalk.gray(`(${dir})`)}`,
            value: project,
            checked: true,
          };
        }),
        ...(addSeparators
          ? [new Separator('----- New Projects to be created -----')]
          : []),
        ...Array.from(detectedProjects.entries()).flatMap(
          ([rootDirectory, frameworks]) =>
            frameworks.map((framework, i) => {
              const name = slugify(
                [
                  basename(rootDirectory) || basename(rootPath),
                  i > 0 ? framework.slug : '',
                ]
                  .filter(Boolean)
                  .join('-')
              );
              return {
                name: `${org.slug}/${name} ${chalk.gray(`(${rootDirectory || '.'} · ${framework.name})`)}`,
                value: {
                  newProject: true,
                  rootDirectory,
                  name,
                  framework,
                },
                // Checked by default when there are no other existing Projects
                checked: projects.length === 0,
              } as const;
            })
        ),
      ],
    });
  }

  if (selected.length === 0) {
    output.print(`  No Projects were selected. Repository not linked.\n`);
    return;
  }

  for (let i = 0; i < selected.length; i++) {
    const selection = selected[i];
    if (!('newProject' in selection && selection.newProject)) continue;
    const orgAndName = `${org.slug}/${selection.name}`;
    output.spinner(`Creating new Project: ${orgAndName}`);
    delete selection.newProject;
    if (!selection.rootDirectory) delete selection.rootDirectory;
    const project = (selected[i] = await createProject(client, {
      ...selection,
      framework: selection.framework.slug,
    }));
    await connectGitProvider(
      client,
      project.id,
      parsedRepoUrl.provider,
      `${parsedRepoUrl.org}/${parsedRepoUrl.repo}`
    );
    output.print(
      `  Created new Project: ${output.link(
        orgAndName,
        `https://vercel.com/${orgAndName}`,
        { fallback: false }
      )}\n`
    );
  }

  const repoProjects = selected.map(project => {
    if (!('id' in project)) {
      // Shouldn't happen at this point, but just to make TS happy
      throw new TypeError(`Not a Project: ${JSON.stringify(project)}`);
    }
    return {
      id: project.id,
      name: project.name,
      directory: normalizePath(project.rootDirectory || '.'),
      orgId: org.id,
    };
  });

  return { remoteName, projects: repoProjects, orgSlug: org.slug };
}

export async function ensureRepoLink(
  client: Client,
  cwd: string,
  { yes, overwrite }: EnsureRepoLinkOptions
): Promise<RepoLink | undefined> {
  const repoLink = await getRepoLink(client, cwd);
  if (repoLink) {
    output.debug(`Found Git repository root directory: ${repoLink.rootPath}`);
  } else {
    throw new Error('Could not determine Git repository root directory');
  }
  let { rootPath, repoConfig, repoConfigPath } = repoLink;

  if (overwrite || !repoConfig) {
    const root = getWriteCheckRoot(client.cwd, rootPath);
    // Check the link files before the questions and the first write.
    await inspectLinkFiles(
      rootPath,
      [VERCEL_DIR_REPO, VERCEL_DIR_README],
      root
    );
    const result = await discoverRepoProjects(client, rootPath, { yes });
    if (!result) {
      return;
    }

    repoConfig = {
      remoteName: result.remoteName,
      projects: result.projects,
    };
    await writeRepoConfig(repoConfigPath, repoConfig, root);

    await writeReadme(rootPath, root);

    await addToGitIgnore(rootPath);

    printAlignedLabel(
      'Linked',
      `${pluralize('Project', result.projects.length, true)} under ${result.orgSlug}`,
      { gutter: '✓' }
    );
  }

  return {
    repoConfig,
    repoConfigPath,
    rootPath,
  };
}

/**
 * Adds additional projects to an existing `repo.json` file.
 * Requires that `repo.json` already exists (i.e., the repo has been linked
 * with `vc link --repo`). Runs the same project discovery flow and merges
 * the resulting projects into the existing config, deduplicating by project ID.
 */
export async function addRepoLink(
  client: Client,
  cwd: string,
  { yes }: { yes: boolean }
): Promise<RepoLink | undefined> {
  const repoLink = await getRepoLink(client, cwd);
  if (!repoLink) {
    throw new Error('Could not determine Git repository root directory');
  }

  const { rootPath, repoConfig, repoConfigPath } = repoLink;

  if (!repoConfig) {
    throw new Error(
      `No existing repository link found. Run \`vc link --repo\` first to link the repository.`
    );
  }

  output.debug(`Found Git repository root directory: ${rootPath}`);

  // Check `repo.json` before the questions and the write.
  const root = getWriteCheckRoot(client.cwd, rootPath);
  await inspectLinkFiles(rootPath, [VERCEL_DIR_REPO], root);

  // Collect existing project IDs and directories so we can filter them
  const existingProjectIds = new Set(repoConfig.projects.map(p => p.id));
  const existingDirectories = new Set(
    repoConfig.projects.map(p => p.directory)
  );

  const result = await discoverRepoProjects(client, rootPath, {
    yes,
    existingProjectIds,
    existingDirectories,
    existingRemoteName: repoConfig.remoteName,
  });
  if (!result) {
    return;
  }

  if (result.projects.length === 0) {
    output.print(`  No new Projects were added.\n`);
    return { repoConfig, repoConfigPath, rootPath };
  }

  // Merge new projects into existing config, deduplicating by project ID
  const mergedProjects = [...repoConfig.projects];
  for (const project of result.projects) {
    if (!existingProjectIds.has(project.id)) {
      mergedProjects.push(project);
    }
  }

  const updatedConfig: RepoProjectsConfig = {
    ...repoConfig,
    projects: mergedProjects,
  };

  await writeRepoConfig(repoConfigPath, updatedConfig, root);

  printAlignedLabel(
    'Added',
    `${pluralize('Project', result.projects.length, true)} under ${result.orgSlug}`,
    { gutter: '✓' }
  );

  return {
    repoConfig: updatedConfig,
    repoConfigPath,
    rootPath,
  };
}

/**
 * Given a `start` directory, finds the root of the Git repository.
 *
 * First traverses up the directory hierarchy looking for `.vercel/repo.json`
 * (indicating an already-linked repository). If not found, uses
 * `git rev-parse --show-toplevel` to find the Git root, which correctly
 * handles regular repositories, worktrees, and submodules. Falls back to
 * filesystem traversal looking for `.git` as a last resort.
 *
 * Returns `undefined` when no Git repo was found or if the home directory
 * is reached (to avoid matching dotfile repos).
 *
 * With `git: false`, no Git process starts and the filesystem traversal
 * finds the root. A `.git` directory marks a repository. A `.git` file is the
 * pointer that a worktree or a submodule has, and it marks the root of that
 * worktree or submodule, as `git rev-parse --show-toplevel` reports it.
 */
export async function findRepoRoot(
  start: string,
  { git = true }: { git?: boolean } = {}
): Promise<string | undefined> {
  const { debug } = output;
  const REPO_JSON_PATH = join(VERCEL_DIR, VERCEL_DIR_REPO);

  for (const current of traverseUpDirectories({ start })) {
    if (current === home) {
      // Sometimes the $HOME directory is set up as a Git repo
      // (for dotfiles, etc.). In this case it's safe to say that
      // this isn't the repo we're looking for. Bail.
      debug('Arrived at home directory');
      break;
    }

    // if `.vercel/repo.json` exists (already linked),
    // then consider this the repo root
    const repoConfigPath = join(current, REPO_JSON_PATH);
    const stat = await lstat(repoConfigPath).catch(err => {
      if (err.code !== 'ENOENT') throw err;
    });
    if (stat) {
      debug(`Found "${REPO_JSON_PATH}" - detected "${current}" as repo root`);
      return current;
    }
  }

  // Use `git rev-parse --show-toplevel` to find the git root.
  // This correctly handles regular repos, worktrees, and submodules.
  const gitRoot = git ? getGitRootDirectory({ cwd: start }) : null;
  if (gitRoot) {
    debug(
      `Found git root via "git rev-parse --show-toplevel" - detected "${gitRoot}" as repo root`
    );
    return gitRoot;
  }

  // Fallback: traverse up looking for `.git` directory or file.
  // This handles cases where git commands fail (e.g., in test environments
  // or when git is not installed), and callers that must not start Git.
  for (const current of traverseUpDirectories({ start })) {
    if (current === home) {
      debug('Arrived at home directory');
      break;
    }

    const gitPath = join(current, '.git');
    const stat = await lstat(gitPath).catch(err => {
      if (err.code !== 'ENOENT') throw err;
    });
    if (stat) {
      debug(`Found ".git" - detected "${current}" as repo root`);
      return current;
    }
  }

  debug('Aborting search for repo root');
}

function sortByDirectory(a: RepoProjectConfig, b: RepoProjectConfig): number {
  const aParts = a.directory.split('/');
  const bParts = b.directory.split('/');
  return bParts.length - aParts.length;
}

/**
 * Finds the matching Projects from an array of Project links
 * where the provided relative path is within the Project's
 * root directory.
 */
export function findProjectsFromPath(
  projects: RepoProjectConfig[],
  path: string
): RepoProjectConfig[] {
  const normalizedPath = normalizePath(path);
  const matches = projects
    .slice()
    .sort(sortByDirectory)
    .filter(project => {
      if (project.directory === '.') {
        // Project has no "Root Directory" setting, so any path is valid
        return true;
      }
      return (
        normalizedPath === project.directory ||
        normalizedPath.startsWith(`${project.directory}/`)
      );
    });
  // If there are multiple matches, we only want the most relevant
  // selections (with the deepest directory depth), so pick the first
  // one and filter on those matches.
  const firstMatch = matches[0];
  if (!firstMatch) {
    return [];
  }
  return matches.filter(match => match.directory === firstMatch.directory);
}
