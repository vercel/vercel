import { join } from 'path';
import { readFile } from 'fs-extra';
import type { VercelConfig } from '@vercel/client';
import { VERCEL_DIR, VERCEL_DIR_PROJECT } from './link';
import { writeFileNoFollow } from '../fs';
import type { PartialProjectSettings } from '../input/edit-project-settings';
import type { Org, Project, ProjectLink } from '@vercel-internals/types';
import { isErrnoException, isError } from '@vercel/error-utils';

export type ProjectLinkAndSettings = Partial<ProjectLink> & {
  settings: {
    createdAt: Project['createdAt'];
    installCommand: Project['installCommand'];
    buildCommand: Project['buildCommand'];
    devCommand: Project['devCommand'];
    outputDirectory: Project['outputDirectory'];
    directoryListing: Project['directoryListing'];
    rootDirectory: Project['rootDirectory'];
    framework: Project['framework'];
    nodeVersion: Project['nodeVersion'];
    vercelFlags?: Project['vercelFlags'];
    analyticsId?: string;
  };
};

// writeProjectSettings writes the project configuration to `vercel/project.json`
// Write the project configuration to `.vercel/project.json`
// that is needed for `vercel build` and `vercel dev` commands.
// `root` is where the symbolic link check starts: the repository root for a
// repository link, otherwise `cwd`.
export async function writeProjectSettings(
  cwd: string,
  project: Project,
  org: Org,
  isRepoLinked: boolean,
  root: string = cwd
) {
  let analyticsId: string | undefined;
  if (
    project.analytics?.id &&
    (!project.analytics.disabledAt ||
      (project.analytics.enabledAt &&
        project.analytics.enabledAt > project.analytics.disabledAt))
  ) {
    analyticsId = project.analytics.id;
  }

  const projectLinkAndSettings: ProjectLinkAndSettings = {
    projectId: isRepoLinked ? undefined : project.id,
    orgId: isRepoLinked ? undefined : org.id,
    projectName: isRepoLinked ? undefined : project.name,
    settings: {
      createdAt: project.createdAt,
      framework: project.framework,
      devCommand: project.devCommand,
      installCommand: project.installCommand,
      buildCommand: project.buildCommand,
      outputDirectory: project.outputDirectory,
      rootDirectory: project.rootDirectory,
      directoryListing: project.directoryListing,
      nodeVersion: project.nodeVersion,
      vercelFlags: project.vercelFlags,
      analyticsId,
    },
  };
  const path = join(cwd, VERCEL_DIR, VERCEL_DIR_PROJECT);
  return await writeFileNoFollow(
    path,
    `${JSON.stringify(projectLinkAndSettings, null, 2)}\n`,
    root
  );
}

export async function readProjectSettings(vercelDir: string) {
  try {
    return JSON.parse(
      await readFile(join(vercelDir, VERCEL_DIR_PROJECT), 'utf8')
    );
  } catch (err: unknown) {
    // `project.json` file does not exists, so project settings have not been pulled
    if (
      isErrnoException(err) &&
      err.code &&
      ['ENOENT', 'ENOTDIR'].includes(err.code)
    ) {
      return null;
    }

    // failed to parse JSON, treat the same as if project settings have not been pulled
    if (isError(err) && err.name === 'SyntaxError') {
      return null;
    }

    throw err;
  }
}

export function pickOverrides(
  vercelConfig: VercelConfig
): PartialProjectSettings {
  const overrides: PartialProjectSettings = {};
  for (const prop of [
    'buildCommand',
    'devCommand',
    'framework',
    'ignoreCommand',
    'installCommand',
    'outputDirectory',
  ] as const) {
    if (typeof vercelConfig[prop] !== 'undefined') {
      if (prop === 'ignoreCommand') {
        overrides.commandForIgnoringBuildStep = vercelConfig[prop];
      } else {
        overrides[prop] = vercelConfig[prop];
      }
    }
  }
  return overrides;
}
