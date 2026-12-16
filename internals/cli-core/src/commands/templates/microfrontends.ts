import { parse, type ParseError } from 'jsonc-parser';
import { z } from 'zod';
import type Client from '../../util/client';
import {
  fetchMicrofrontendsGroups,
  validateRoutingPath,
} from '../microfrontends/utils';
import type { TemplateManifest } from './catalog-schema';
import type { DeploymentConfig } from './config';
import { readSourceFile } from './platform';
import { TemplateError } from './errors';

const configSchema = z.object({
  applications: z.record(
    z.string(),
    z.object({
      routing: z
        .array(z.object({ paths: z.array(z.string()).min(1) }))
        .optional(),
    })
  ),
});

export async function preflightMicrofrontends(
  client: Client,
  teamId: string,
  manifest: TemplateManifest,
  source: { repo: string; sha: string; directory: string },
  config: DeploymentConfig,
  groupName?: string
) {
  if (!manifest.microfrontends) return null;
  const reads = manifest.projects.flatMap(project =>
    ['microfrontends.json', 'microfrontends.jsonc'].map(filename => ({
      project,
      path: [source.directory, project.rootDirectory, filename]
        .filter(Boolean)
        .join('/'),
    }))
  );
  // Fetch every file at once, then handle results in project and filename
  // order so errors and precedence match a sequential read.
  const settled = await Promise.allSettled(
    reads.map(read => readSourceFile(source.repo, source.sha, read.path))
  );
  const candidates = [];
  for (const [index, { project }] of reads.entries()) {
    const outcome = settled[index];
    if (outcome.status === 'rejected') throw outcome.reason;
    const text = outcome.value;
    if (text === null) continue;
    const errors: ParseError[] = [];
    const parsed = configSchema.safeParse(parse(text, errors));
    if (errors.length || !parsed.success)
      throw new TemplateError(
        'invalid_microfrontends',
        'The source microfrontends configuration is invalid.'
      );
    candidates.push({ project, applications: parsed.data.applications });
  }
  if (candidates.length !== 1)
    throw new TemplateError(
      'invalid_microfrontends',
      'Expected exactly one microfrontends configuration in the template project roots.'
    );
  const { project: defaultProject, applications } = candidates[0];
  const defaults = Object.entries(applications).filter(
    ([, app]) => app.routing === undefined
  );
  if (
    defaults.length !== 1 ||
    defaults[0][0] !== defaultProject.name ||
    Object.keys(applications).length !== manifest.projects.length
  )
    throw new TemplateError(
      'invalid_microfrontends',
      'The template project layout does not match its microfrontends configuration.'
    );
  const routes: Record<string, string> = {};
  for (const project of manifest.projects) {
    const application = applications[project.name];
    if (
      !application ||
      (config.projects[project.name]?.name &&
        config.projects[project.name].name !== project.name)
    )
      throw new TemplateError(
        'invalid_microfrontends',
        'Microfrontend project names must match the application keys in the source microfrontends.json or microfrontends.jsonc file. Update the source configuration before deploying with different names.'
      );
    const paths = application.routing?.flatMap(group => group.paths) ?? ['/'];
    if (paths.some(path => validateRoutingPath(path) !== true))
      throw new TemplateError(
        'invalid_microfrontends',
        'The source contains invalid microfrontend routes.'
      );
    routes[project.name] = paths[0].replace(/\/[:*].*$/, '') || '/';
  }
  const groups = await fetchMicrofrontendsGroups(client, teamId);
  if (
    groupName &&
    (groupName.length > 48 ||
      groups.groups.some(item => item.group.name === groupName))
  )
    throw new TemplateError(
      'invalid_group_name',
      'Choose a repository name of at most 48 characters that does not match an existing microfrontends group.',
      true
    );
  if (
    groups.groups.length >= groups.maxMicrofrontendsGroupsPerTeam ||
    manifest.projects.length > groups.maxMicrofrontendsPerGroup
  )
    throw new TemplateError(
      'plan_limit',
      'The team cannot create this microfrontends group.',
      true
    );
  return {
    defaultProject: defaultProject.name,
    routes,
    existingProjectCount: groups.groups.reduce(
      (sum, group) => sum + group.projects.length,
      0
    ),
  };
}
