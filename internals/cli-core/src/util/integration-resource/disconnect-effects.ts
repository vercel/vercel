import output from '../../output-manager';
import { AGENT_REASON } from '../agent-output-constants';
import type Client from '../client';
import { ProjectNotFound } from '../errors-ts';
import { quoteArg } from '../flags/quote-arg';
import {
  jsonNextStep,
  type JsonNextStep,
  type JsonWarning,
} from '../json-output';
import { printAlignedLabel } from '../output/print-aligned-label';
import { remoteText } from '../output/remote-text';
import getProjectByNameOrId from '../projects/get-project-by-id-or-name';
import { planDisconnectEnvVars } from '../storage/env-vars';
import type { Resource, ResourceConnection } from './types';

const MAX_NAMES_IN_WARNING = 5;
const MAX_PROJECT_LOOKUPS = 20;
const PROJECT_LOOKUP_CONCURRENCY = 5;
const PROJECT_LOOKUPS_TIMEOUT_MS = 10_000;

// Remote names go into prose and suggested commands only in these forms.
const PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const PROJECT_ID = /^prj_[A-Za-z0-9_-]+$/;
const RESOURCE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const PLACEHOLDER = /^<[A-Z_]+>$/;

export interface DisconnectedProject {
  /** `null` when the API sent no project ID. */
  id: string | null;
  /** `null` when the API sent no name. */
  name: string | null;
  environments: string[];
  /** `null` when the API did not report the names. */
  environmentVariables: string[] | null;
  /** `null` unless `productionDeploymentCheck` is `checked`. */
  hasProductionDeployment: boolean | null;
  /**
   * - `checked`: the project lookup gave an answer.
   * - `not_needed`: no connection includes the production environment and
   *   owns variables, so no production deployment can have them.
   * - `not_checked`: the lookup failed, timed out, or was over the limit.
   */
  productionDeploymentCheck: 'checked' | 'not_needed' | 'not_checked';
}

/** What a disconnect of all projects takes away from the connected projects. */
export interface DisconnectEffects {
  projects: DisconnectedProject[];
  warnings: JsonWarning[];
  next: JsonNextStep[];
  /**
   * The sentences of the warning about the production deployments that
   * still have the removed variables. Empty when there is none.
   */
  staleWarning: string[];
  /** Projects that can be stale, but the lookup gave no answer. */
  unchecked: DisconnectedProject[];
  /** The command that lists the production deployments of one project. */
  listCommand: string;
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

/**
 * Groups the connections by project ID. A connection with no project ID is
 * its own group with the ID `null`, because its project is not known.
 */
function groupByProject(
  connections: ResourceConnection[]
): Array<{ id: string | null; connections: ResourceConnection[] }> {
  const groups: Array<{
    id: string | null;
    connections: ResourceConnection[];
  }> = [];
  const byId = new Map<string, ResourceConnection[]>();
  for (const connection of connections) {
    const id =
      typeof connection.projectId === 'string' && connection.projectId
        ? connection.projectId
        : null;
    const group = id === null ? undefined : byId.get(id);
    if (group) {
      group.push(connection);
      continue;
    }
    const created = [connection];
    if (id !== null) {
      byId.set(id, created);
    }
    groups.push({ id, connections: created });
  }
  return groups;
}

/**
 * A production deployment has the variables of a connection only when that
 * connection includes the production environment and owns variables. A
 * connection with no reported environments can include production, and one
 * with no reported names can own variables.
 */
function canMakeProductionStale(connection: ResourceConnection): boolean {
  return (
    (!Array.isArray(connection.environments) ||
      connection.environments.includes('production')) &&
    (!Array.isArray(connection.environmentVariables) ||
      connection.environmentVariables.length > 0)
  );
}

/**
 * Reads whether each project has a production deployment. The result has no
 * entry for a project when the lookup failed or did not run. The lookups
 * only add information, so they share one deadline and do not retry.
 */
async function findProductionDeployments(
  client: Client,
  projectIds: string[]
): Promise<Map<string, boolean>> {
  const found = new Map<string, boolean>();
  const queue = projectIds.slice(0, MAX_PROJECT_LOOKUPS);
  if (queue.length === 0) {
    return found;
  }
  const signal = AbortSignal.timeout(PROJECT_LOOKUPS_TIMEOUT_MS);

  const worker = async () => {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      try {
        const project = await getProjectByNameOrId(
          client,
          id,
          undefined,
          false,
          { signal, retry: { retries: 0 }, bailOn429: true }
        );
        if (!(project instanceof ProjectNotFound)) {
          found.set(id, Boolean(project.targets?.production));
        }
      } catch (err) {
        output.debug(
          `Could not read the production deployment of project ${id}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  };

  await Promise.all(
    Array.from(
      { length: Math.min(PROJECT_LOOKUP_CONCURRENCY, queue.length) },
      worker
    )
  );
  return found;
}

function proseName(project: DisconnectedProject): string | undefined {
  if (project.name !== null && PROJECT_NAME.test(project.name)) {
    return project.name;
  }
  return project.id !== null && PROJECT_ID.test(project.id)
    ? project.id
    : undefined;
}

/**
 * `: a, b, and 2 more`. The list has the names that are safe for prose, up
 * to `limit`, and counts the other projects. It is empty when no name is
 * safe.
 */
function proseNames(projects: DisconnectedProject[], limit?: number): string {
  const names = projects
    .map(proseName)
    .filter((name): name is string => name !== undefined)
    .slice(0, limit);
  if (names.length === 0) {
    return '';
  }
  const more = projects.length - names.length;
  return `: ${names.join(', ')}${more > 0 ? `, and ${more} more` : ''}`;
}

function rowName(project: DisconnectedProject): string {
  return remoteText(project.name || project.id || 'unknown project');
}

function countProjects(count: number): string {
  return `${count} ${count === 1 ? 'project' : 'projects'}`;
}

/** A `next` entry whose command shows a placeholder without quotes. */
function nextStep(client: Client, args: string[], when: string): JsonNextStep {
  const step = jsonNextStep(client, args, when);
  return {
    ...step,
    command: step.argv
      .map(arg => (PLACEHOLDER.test(arg) ? arg : quoteArg(arg)))
      .join(' '),
  };
}

/**
 * The two commands leave a production deployment in different states. After
 * a disconnect the resource stays, so the deployment keeps working. After a
 * delete its values point at a resource that is gone. Neither warning tells
 * the reader to deploy again. A new deployment does not have the variables,
 * so it can break an app that works, and it does not repair a delete.
 */
function staleWarningSentences(
  stale: DisconnectedProject[],
  action: DisconnectAction,
  resource: Resource
): string[] {
  const one = stale.length === 1;
  const have = `${countProjects(stale.length)} ${one ? 'has' : 'have'} a production deployment`;
  // The preview lists each project, so this list can stop early.
  const names = proseNames(stale, MAX_NAMES_IN_WARNING);
  if (action === 'delete') {
    const resourceName =
      typeof resource.name === 'string' && RESOURCE_NAME.test(resource.name)
        ? resource.name
        : 'this resource';
    return [
      `${have} that uses ${resourceName}${names}.`,
      `After the delete, ${one ? 'that deployment still has' : 'those deployments still have'} the old environment variable values.`,
      'They point at a resource that no longer exists.',
    ];
  }
  return [
    `${have}${names}.`,
    one
      ? 'That deployment keeps the old environment variable values and keeps working.'
      : 'Those deployments keep the old environment variable values and keep working.',
    `The next deployment of ${one ? 'the' : 'each'} project will not have these variables.`,
  ];
}

function uncheckedWarningSentences(unchecked: DisconnectedProject[]): string[] {
  const one = unchecked.length === 1;
  return [
    `${countProjects(unchecked.length)} ${one ? 'was' : 'were'} not checked for a production deployment${proseNames(unchecked)}.`,
    `If ${one ? 'it' : 'one'} has a production deployment, that deployment still has the old environment variable values.`,
  ];
}

/** `delete` when the command also deletes the resource after the disconnect. */
export type DisconnectAction = 'disconnect' | 'delete';

/**
 * Collects what `disconnect --all` and `delete --disconnect-all` take away
 * from the connected projects. Returns `undefined` when no project is
 * connected. It looks up only the projects whose production deployment can
 * have the variables, up to a limit. With `progress`, it shows that the
 * lookups run.
 */
export async function getDisconnectEffects(
  client: Client,
  resource: Resource,
  { progress, action }: { progress: boolean; action: DisconnectAction }
): Promise<DisconnectEffects | undefined> {
  const groups = groupByProject(resource.projectsMetadata ?? []).map(group => ({
    ...group,
    canBeStale: group.connections.some(canMakeProductionStale),
  }));
  if (groups.length === 0) {
    return undefined;
  }

  const lookupIds = groups.flatMap(group =>
    group.canBeStale && group.id !== null ? [group.id] : []
  );
  const showProgress = progress && lookupIds.length > 0;
  if (showProgress) {
    output.spinner('Checking production deployments…', 500);
  }
  const productionDeployments = await findProductionDeployments(
    client,
    lookupIds
  );
  if (showProgress) {
    output.stopSpinner();
  }

  const projects: DisconnectedProject[] = [];
  const stale: DisconnectedProject[] = [];
  const unchecked: DisconnectedProject[] = [];

  for (const { id, connections, canBeStale } of groups) {
    const envVars = planDisconnectEnvVars(
      connections.map(connection => ({
        ...connection,
        environments: strings(connection.environments),
        environmentVariables: Array.isArray(connection.environmentVariables)
          ? strings(connection.environmentVariables)
          : undefined,
      }))
    );
    const hasProductionDeployment =
      id === null ? undefined : productionDeployments.get(id);
    const project: DisconnectedProject = {
      id,
      name:
        connections
          .map(connection => connection.name)
          .find(name => typeof name === 'string') ?? null,
      environments: [
        ...new Set(
          connections.flatMap(connection => strings(connection.environments))
        ),
      ],
      environmentVariables:
        envVars.source === 'provider' ? null : envVars.remove,
      hasProductionDeployment: hasProductionDeployment ?? null,
      productionDeploymentCheck: !canBeStale
        ? 'not_needed'
        : hasProductionDeployment === undefined
          ? 'not_checked'
          : 'checked',
    };
    projects.push(project);

    if (!canBeStale) {
      continue;
    }
    if (hasProductionDeployment === undefined) {
      unchecked.push(project);
    } else if (hasProductionDeployment) {
      stale.push(project);
    }
  }

  // `vercel list` reads an argument with a dot as a deployment URL, and a
  // project name can have a dot. A project ID cannot.
  const listStep = nextStep(
    client,
    ['list', '<PROJECT_ID>', '--environment', 'production'],
    'Replace <PROJECT_ID> with the `id` of a project that has `productionDeploymentCheck: "not_checked"`, to list its production deployments'
  );
  const staleWarning =
    stale.length > 0 ? staleWarningSentences(stale, action, resource) : [];
  const warnings: JsonWarning[] = [];
  const next: JsonNextStep[] = [];
  if (staleWarning.length > 0) {
    warnings.push({
      reason: AGENT_REASON.PRODUCTION_DEPLOYMENT_AFFECTED,
      message: staleWarning.join(' '),
    });
  }
  if (unchecked.length > 0) {
    warnings.push({
      reason: AGENT_REASON.INCOMPLETE_RESULTS,
      message: uncheckedWarningSentences(unchecked).join(' '),
    });
    next.push(listStep);
  }

  return {
    projects,
    warnings,
    next,
    staleWarning,
    unchecked,
    listCommand: listStep.command,
  };
}

/**
 * Prints each connected project with the environment variables that the
 * disconnect removes, then the production deployment warning. Nothing can
 * list these after the change, so no list stops early.
 */
export function printDisconnectPreview(effects: DisconnectEffects): void {
  const { projects, staleWarning, unchecked } = effects;
  const removesVariables = projects.some(
    project => project.environmentVariables?.length !== 0
  );
  output.print(
    `  Disconnects ${countProjects(projects.length)}${removesVariables ? ` and removes ${projects.length === 1 ? 'its' : 'their'} environment variables` : ''}:\n`
  );
  for (const project of projects) {
    const environments = project.environments.length
      ? ` (${project.environments.map(remoteText).join(', ')})`
      : '';
    output.print(`    ${rowName(project)}${environments}\n`);
    output.print(`      ${describeEnvironmentVariables(project)}\n`);
  }
  if (staleWarning.length > 0) {
    output.warning(staleWarning.join('\n'));
  }
  if (unchecked.length > 0) {
    output.print(
      `  Couldn't check ${countProjects(unchecked.length)} for a production deployment${proseNames(unchecked)}.\n`
    );
  }
}

function describeEnvironmentVariables(project: DisconnectedProject): string {
  if (project.environmentVariables === null) {
    return 'Environment variable names are not available.';
  }
  if (project.environmentVariables.length === 0) {
    return 'No environment variables';
  }
  return project.environmentVariables.map(remoteText).join(', ');
}

/**
 * Prints what the disconnect did: each project, each environment variable it
 * removed, and the projects that were not checked.
 */
export function printDisconnectReceipt(
  effects: DisconnectEffects,
  options: { projectsLabel: string }
): void {
  // The change is done when the receipt prints. A fault here must not
  // replace the result or the error that the command already has.
  try {
    writeDisconnectReceipt(effects, options);
  } catch (err) {
    output.debug(
      `Could not print the disconnect receipt: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

function writeDisconnectReceipt(
  effects: DisconnectEffects,
  { projectsLabel }: { projectsLabel: string }
): void {
  const { projects, unchecked } = effects;
  printAlignedLabel(projectsLabel, projects.map(rowName).join(', '));

  const removed = [
    ...new Set(projects.flatMap(project => project.environmentVariables ?? [])),
  ].sort();
  const noNames = projects.filter(
    project => project.environmentVariables === null
  );
  if (removed.length > 0) {
    printAlignedLabel('Removed', removed.map(remoteText).join(', '));
    if (noNames.length > 0) {
      printAlignedLabel(
        '',
        `Environment variable names are not available for ${noNames.map(rowName).join(', ')}.`
      );
    }
  } else if (noNames.length > 0) {
    printAlignedLabel(
      'Removed',
      'Environment variable names are not available.'
    );
  }

  if (unchecked.length > 0) {
    output.print('\n');
    output.warning(uncheckedWarningSentences(unchecked).join('\n'));
    for (const project of unchecked) {
      const id = project.id === null ? 'not available' : remoteText(project.id);
      const name = project.name ? ` (${remoteText(project.name)})` : '';
      printAlignedLabel('Project ID', `${id}${name}`);
    }
    output.print(
      `\n  List the production deployments of a project by its ID:\n    ${effects.listCommand}\n`
    );
  }
}
