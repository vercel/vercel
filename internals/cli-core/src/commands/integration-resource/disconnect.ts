import chalk from 'chalk';
import output from '../../output-manager';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import getScope from '../../util/get-scope';
import { printError } from '../../util/error';
import { validateJsonOutput } from '../../util/output-format';
import {
  disconnectResourceFromAllProjects,
  disconnectResourceFromProject,
} from '../../util/integration-resource/disconnect-resource-from-project';
import {
  type DisconnectAction,
  type DisconnectEffects,
  getDisconnectEffects,
  printDisconnectPreview,
  printDisconnectReceipt,
} from '../../util/integration-resource/disconnect-effects';
import {
  findResource,
  getResources,
} from '../../util/integration-resource/get-resources';
import { getLinkedProject } from '../../util/projects/link';
import { IntegrationResourceDisconnectTelemetryClient } from '../../util/telemetry/commands/integration-resource/disconnect';
import {
  CancelledError,
  FailedError,
  type Resource,
} from '../../util/integration-resource/types';
import { buildCommandWithYes, outputAgentError } from '../../util/agent-output';
import {
  canPromptForApproval,
  effectsDigest,
  requireApproval,
} from '../../util/approval';
import { withWarnings } from '../../util/renamed-option';
import { remoteText } from '../../util/output/remote-text';
import {
  argvNamingProject,
  argvSelectingResourceId,
  resourceApprovalTarget,
} from '../../util/integration-resource/approval';
import { isLiteralSelector } from '../../util/integration/format-help-selector';
import { disconnectSubcommand } from './command';

type DisconnectFlags = {
  '--yes'?: boolean;
  '--confirm-name'?: string;
  '--effects-digest'?: string;
};

export async function disconnect(client: Client, argv: string[]) {
  const telemetry = new IntegrationResourceDisconnectTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArguments = null;
  const flagsSpecification = getFlagsSpecification(
    disconnectSubcommand.options
  );

  try {
    parsedArguments = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }

  const formatResult = validateJsonOutput(parsedArguments.flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  const flags: DisconnectFlags = parsedArguments.flags;

  telemetry.trackCliOptionFormat(parsedArguments.flags['--format']);

  // A `--json` run never prompts. Agents get `confirmation_required` below.
  if (
    asJson &&
    !flags['--yes'] &&
    !flags['--confirm-name'] &&
    !client.isAgent
  ) {
    output.error('--json requires --confirm-name to skip confirmation prompts');
    return 2;
  }

  // A run that stops for approval reaches the lookups below too, so finding a
  // repository link in an untrusted checkout must not start a `git` process
  // from it (on Windows, a checkout's git.exe).
  client.filesystemOnlyRepoDiscovery = true;
  const { team } = await getScope(client, { allowOwnerLookupFallback: true });
  if (!team) {
    output.error('Team not found.');
    return 1;
  }
  client.config.currentTeam = team.id;

  const isMissingResource = parsedArguments.args.length < 1;
  if (isMissingResource) {
    output.error('You must specify a resource. See `--help` for details.');
    return 2;
  }

  const hasTooManyArguments = parsedArguments.args.length > 2;
  if (hasTooManyArguments) {
    output.error(
      'Cannot specify more than one project at a time. Use `--all` to disconnect the specified resource from all projects.'
    );
    return 1;
  }

  const shouldDisconnectAll = parsedArguments.flags['--all'];
  const isProjectSpecified = parsedArguments.args.length === 2;

  if (isProjectSpecified && shouldDisconnectAll) {
    output.error('Cannot specify a project while using the `--all` option.');
    return 2;
  }

  const resourceReference = parsedArguments.args[0];
  let specifiedProject: string | undefined;

  if (isProjectSpecified) {
    specifiedProject = parsedArguments.args[1];
  }

  telemetry.trackCliArgumentResource(resourceReference);
  telemetry.trackCliArgumentProject(specifiedProject);
  telemetry.trackCliOptionConfirmName(flags['--confirm-name']);
  telemetry.trackCliOptionEffectsDigest(flags['--effects-digest']);
  telemetry.trackCliFlagYes(flags['--yes']);
  telemetry.trackCliFlagAll(shouldDisconnectAll);

  output.spinner('Retrieving resource…', 500);
  const resources = await getResources(client);
  const targetedResource = findResource(resources, resourceReference);
  output.stopSpinner();

  if (!targetedResource) {
    output.error(`No resource ${chalk.bold(resourceReference)} found.`);
    return 1;
  }

  // A name anyone could have set isn't repeated in the next step's command.
  const argvForApproval = isLiteralSelector(resourceReference)
    ? undefined
    : argvSelectingResourceId(
        client.argv,
        disconnectSubcommand,
        resourceReference,
        targetedResource
      );

  if (parsedArguments.flags['--all']) {
    let effects: DisconnectEffects | undefined;
    let warnings: Parameters<typeof withWarnings>[1] = [];
    if (hasProjectsToDisconnect(targetedResource)) {
      const unlisted = refuseUnlistedProjects(client, targetedResource, flags);
      if (unlisted !== undefined) {
        return unlisted;
      }
      effects = mayProceed(client, flags, targetedResource)
        ? await previewDisconnectAllProjects(
            client,
            targetedResource,
            asJson,
            'disconnect'
          )
        : undefined;
      const approval = await requireApproval(
        client,
        disconnectSubcommand.consequence,
        {
          kind: 'change',
          action: 'disconnect all projects',
          preposition: 'from',
          noun: 'resource',
          ...resourceApprovalTarget(targetedResource),
          team: team.slug,
          digest: disconnectAllDigest(targetedResource),
          effects: disconnectAllEffects(targetedResource, effects),
        },
        flags,
        { legacy: disconnectLegacy, argv: argvForApproval }
      );
      if (!approval.approved) {
        return approval.exitCode;
      }
      // An agent's run is checked again after its prompt. People keep
      // today's behavior: their answer goes ahead.
      if (
        client.isAgent &&
        approval.prompted &&
        (await connectionsChanged(client, targetedResource))
      ) {
        return 1;
      }
      warnings = approval.warnings;
      try {
        await disconnectAllProjects(client, targetedResource, asJson);
      } catch (error) {
        if (error instanceof FailedError) {
          output.error(error.message);
          return 1;
        }
        throw error;
      }
    }

    if (asJson) {
      const projects =
        targetedResource.projectsMetadata?.map(project => project.name) ?? [];
      client.stdout.write(
        `${JSON.stringify(withWarnings({ resource: targetedResource.name, disconnected: true, projects, ...disconnectEffectsJson(effects) }, warnings), null, 2)}\n`
      );
    } else if (effects) {
      printDisconnectReceipt(effects, { projectsLabel: 'Projects' });
    }
    return 0;
  }

  let argvWithProject = argvForApproval;
  if (!specifiedProject) {
    specifiedProject = await getLinkedProject(client, {
      allowOwnerLookupFallback: true,
    }).then(result => {
      if (result.status === 'linked') {
        return result.project.name;
      }
      return;
    });
    if (!specifiedProject) {
      output.error(
        'No project linked. Either use `vc link` to link a project, or specify the project name.'
      );
      return 1;
    }
    // The project came from the link, so the next step names it: a rerun
    // from another folder still disconnects the project that was approved.
    argvWithProject = argvNamingProject(
      argvForApproval ?? client.argv,
      disconnectSubcommand,
      argvForApproval ? targetedResource.id : resourceReference,
      specifiedProject
    );
  }

  return await handleDisconnectProject(client, targetedResource, {
    projectName: specifiedProject,
    team: team.slug,
    flags,
    asJson,
    argv: argvWithProject,
  });
}

/**
 * What people and scripts got before: exit 1 without a confirmation, with an
 * `error` document in non-interactive mode, and exit 0 when they answer no.
 */
const disconnectLegacy = {
  stopExitCode: 1,
  stopStatus: 'error',
  declineExitCode: 0,
} as const;

async function handleDisconnectProject(
  client: Client,
  resource: Resource,
  {
    projectName,
    team,
    flags,
    asJson,
    argv,
  }: {
    projectName: string;
    team: string;
    flags: DisconnectFlags;
    asJson: boolean;
    argv: string[] | undefined;
  }
): Promise<number> {
  const project = resource.projectsMetadata?.find(
    project => projectName === project.name
  );
  if (!project) {
    output.error(
      `Project ${chalk.bold(projectName)} is not connected to resource ${chalk.bold(resource.name)}.`
    );
    output.log(
      `Run \`vercel integration list\` to see which projects are connected to each resource.`
    );
    return 1;
  }
  const projectConnections = resource.projectsMetadata!.filter(
    connection => connection.projectId === project.projectId
  );

  const connectionCount = projectConnections.length;
  const removesVariables = projectConnections.some(
    connection => connection.environmentVariables?.length !== 0
  );
  const approval = await requireApproval(
    client,
    disconnectSubcommand.consequence,
    {
      kind: 'change',
      action: `disconnect project ${remoteText(project.name)}`,
      preposition: 'from',
      noun: 'resource',
      ...resourceApprovalTarget(resource),
      team,
      effects: [
        `${
          connectionCount === 1
            ? 'Disconnects'
            : `Disconnects all ${connectionCount} connections of`
        } project ${remoteText(project.name)} from resource ${remoteText(resource.name)}${
          removesVariables
            ? ` and removes the environment variables ${connectionCount === 1 ? 'it' : 'they'} added`
            : ''
        }.`,
        'The resource and its data stay.',
      ],
    },
    flags,
    { legacy: disconnectLegacy, argv }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  try {
    output.spinner('Disconnecting resource…', 500);
    for (const connection of projectConnections) {
      await disconnectResourceFromProject(client, resource, connection);
    }
  } catch (error) {
    output.error(
      `A problem occurred while disconnecting: ${(error as Error).message}`
    );
    return 1;
  }

  if (asJson) {
    output.stopSpinner();
    client.stdout.write(
      `${JSON.stringify(withWarnings({ resource: resource.name, disconnected: true, projects: [projectName] }, approval.warnings), null, 2)}\n`
    );
    return 0;
  }

  output.success(
    connectionCount === 1
      ? `Disconnected ${chalk.bold(project.name)} from ${chalk.bold(resource.name)}`
      : `Disconnected all ${connectionCount} connections for ${chalk.bold(project.name)} from ${chalk.bold(resource.name)}`
  );
  return 0;
}

/**
 * The fields that a `--json` result adds when the command disconnected
 * projects. A result has none of them when no project was connected.
 */
export function disconnectEffectsJson(
  effects: DisconnectEffects | undefined
): Record<string, unknown> {
  if (!effects) {
    return {};
  }
  return {
    disconnectedProjects: effects.projects,
    ...(effects.warnings.length > 0 ? { warnings: effects.warnings } : {}),
    ...(effects.next.length > 0 ? { next: effects.next } : {}),
  };
}

/**
 * Whether the resource has projects to disconnect. When it has none, says so,
 * and there is nothing to approve.
 */
export function hasProjectsToDisconnect(resource: Resource): boolean {
  if (resource.projectsMetadata?.length === 0) {
    output.log(`${chalk.bold(resource.name)} has no projects to disconnect.`);
    return false;
  }
  return true;
}

/**
 * Whether the run can go ahead: a person can answer, or it carries an
 * approval that matches: `--confirm-name` naming the resource, and for an
 * agent the digest too. Only then does the preview look up production
 * deployments; a run that stops for approval looks up nothing.
 */
export function mayProceed(
  client: Client,
  flags: {
    '--yes'?: boolean;
    '--confirm-name'?: string | string[];
    '--effects-digest'?: string;
  },
  resource: Resource
): boolean {
  if (canPromptForApproval(client)) {
    return true;
  }
  if (flags['--yes'] && !client.isAgent) {
    return true;
  }
  const { target } = resourceApprovalTarget(resource);
  const names = [flags['--confirm-name'] ?? []].flat();
  if (names.length !== 1 || names[0] !== target) {
    return false;
  }
  return (
    !client.isAgent ||
    flags['--effects-digest'] === disconnectAllDigest(resource)
  );
}

/**
 * When the response doesn't list the resource's projects, nobody can see
 * which ones get disconnected, so only the old `--yes` goes ahead. A person is
 * told and nothing changes (exit 0, as before); an approval by name stops.
 * Returns the exit code, or `undefined` when the run goes on.
 */
export function refuseUnlistedProjects(
  client: Client,
  resource: Resource,
  flags: { '--yes'?: boolean; '--confirm-name'?: string | string[] }
): number | undefined {
  if (resource.projectsMetadata) {
    return undefined;
  }
  if (!client.isAgent && !flags['--confirm-name']) {
    // People keep today's behavior: `--yes` goes ahead, a terminal shows the
    // old heading and cancels, and without one the approval below stops.
    if (!flags['--yes'] && canPromptForApproval(client)) {
      output.log('The following projects will be disconnected:');
      output.log('Canceled');
      return 0;
    }
    return undefined;
  }
  output.error(
    `The projects connected to resource ${chalk.bold(remoteText(resource.name))} aren't listed, so they can't be shown for approval. Nothing was changed.`
  );
  return canPromptForApproval(client) ? 0 : 1;
}

/**
 * Reads the resource again after a person answered the prompt, which may
 * have stayed open for a while. Disconnecting every project removes whatever
 * is connected at that moment, so when the connections no longer match the
 * preview it says so and changes nothing.
 */
export async function connectionsChanged(
  client: Client,
  resource: Resource
): Promise<boolean> {
  const current = (await getResources(client)).find(r => r.id === resource.id);
  if (
    current &&
    disconnectAllDigest(current) === disconnectAllDigest(resource)
  ) {
    return false;
  }
  output.error(
    'The connected projects changed since the preview. Nothing was changed.'
  );
  return true;
}

/**
 * What disconnecting every project takes away from them, shown to a person
 * before the approval. `undefined` when the response lists no projects. Pass
 * the action `delete` when the caller deletes the resource next, so that the
 * production deployment warning says what a delete does.
 */
export async function previewDisconnectAllProjects(
  client: Client,
  resource: Resource,
  asJson: boolean,
  action: DisconnectAction
): Promise<DisconnectEffects | undefined> {
  const effects = await getDisconnectEffects(client, resource, {
    progress: !asJson,
    action,
  });
  if (effects && !asJson) {
    printDisconnectPreview(effects);
  }
  return effects;
}

/**
 * Each project the resource is connected to, once, with the environment
 * variables of all its connections: `null` when any of them doesn't say.
 */
function connectedProjects(resource: Resource): Array<{
  id: string;
  name: string | undefined;
  environmentVariables: string[] | null;
}> {
  const projects = new Map<
    string,
    {
      id: string;
      name: string | undefined;
      environmentVariables: string[] | null;
    }
  >();
  for (const connection of resource.projectsMetadata ?? []) {
    const project = projects.get(connection.projectId);
    const variables = connection.environmentVariables;
    if (!project) {
      projects.set(connection.projectId, {
        id: connection.projectId,
        name: connection.name,
        environmentVariables: variables ? [...variables] : null,
      });
    } else if (project.environmentVariables) {
      project.environmentVariables = variables
        ? [...project.environmentVariables, ...variables]
        : null;
    }
  }
  return [...projects.values()];
}

/**
 * Binds an approval of disconnecting every project to the connections it was
 * shown. An agent's rerun carries it, so a project connected since the preview
 * fails with `effects_changed` instead of being disconnected unseen.
 */
export function disconnectAllDigest(resource: Resource): string {
  return effectsDigest({
    resourceId: resource.id,
    connectionIds: (resource.projectsMetadata ?? [])
      .map(connection => connection.id)
      .sort(),
  });
}

/** The approval's effects for disconnecting every project. */
export function disconnectAllEffects(
  resource: Resource,
  effects: DisconnectEffects | undefined
): string[] {
  // Without a preview, the connections name the projects. A project can have
  // several connections, and disconnecting all of them removes every one's
  // environment variables, so a project's variables are all its connections'.
  const projects = effects?.projects ?? connectedProjects(resource);
  const name = remoteText(resource.name);
  if (projects.length === 0) {
    return [`Disconnects all projects from resource ${name}.`];
  }
  const removesVariables = projects.some(
    project => project.environmentVariables?.length !== 0
  );
  const count =
    projects.length === 1 ? '1 project' : `${projects.length} projects`;
  const variables = removesVariables
    ? ` and removes ${projects.length === 1 ? 'its' : 'their'} environment variables`
    : '';
  // A person's preview already lists each project once.
  if (effects) {
    return [`Disconnects ${count} from resource ${name}${variables}.`];
  }
  const names = projects
    .map(project => remoteText(project.name ?? project.id ?? 'unknown'))
    .join(', ');
  return [`Disconnects ${count} from resource ${name}${variables}: ${names}.`];
}

/**
 * Disconnects all projects from the resource, asking a person first, as
 * before. People still get this question and then the delete's; agents and
 * `--confirm-name` approve both at once. Returns what the disconnect took away
 * from the projects, or `undefined` when no project was connected.
 */
export async function handleDisconnectAllProjects(
  client: Client,
  resource: Resource,
  skipConfirmation: boolean,
  asJson = false,
  action: DisconnectAction = 'disconnect'
): Promise<DisconnectEffects | undefined> {
  if (resource.projectsMetadata?.length === 0) {
    output.log(`${chalk.bold(resource.name)} has no projects to disconnect.`);
    return undefined;
  }

  if (!skipConfirmation && client.nonInteractive) {
    outputAgentError(
      client,
      {
        status: 'error',
        reason: 'confirmation_required',
        message:
          'Disconnecting all projects requires confirmation. Re-run with --yes.',
        next: [{ command: buildCommandWithYes(client.argv) }],
      },
      1
    );
    throw new FailedError(
      'Confirmation required. Use `--yes` to skip the confirmation prompt.'
    );
  }

  if (!skipConfirmation && !client.stdin.isTTY) {
    throw new FailedError(
      'Confirmation required. Use `--yes` to skip the confirmation prompt.'
    );
  }

  const effects = await getDisconnectEffects(client, resource, {
    progress: !asJson,
    action,
  });
  if (effects && !asJson) {
    printDisconnectPreview(effects);
  }

  if (
    !skipConfirmation &&
    !(await confirmDisconnectAllProjects(client, resource))
  ) {
    throw new CancelledError('Canceled');
  }

  await disconnectAllProjects(client, resource, asJson);
  return effects;
}

async function confirmDisconnectAllProjects(
  client: Client,
  resource: Resource
): Promise<boolean> {
  // The preview lists the projects. A response with no project list has no
  // preview, so the old heading and the cancel stay for it.
  if (!resource.projectsMetadata) {
    output.log('The following projects will be disconnected:');
    return false;
  }
  return client.input.confirm(chalk.red('Are you sure?'), false);
}

/** Disconnects all projects from the resource, once that's approved. */
export async function disconnectAllProjects(
  client: Client,
  resource: Resource,
  asJson: boolean
): Promise<void> {
  try {
    output.spinner('Disconnecting projects from resource…', 500);
    await disconnectResourceFromAllProjects(client, resource);
    if (asJson) {
      output.stopSpinner();
    } else {
      output.success(
        `Disconnected all projects from ${chalk.bold(resource.name)}`
      );
    }
  } catch (error) {
    throw new FailedError(
      `A problem occurred while disconnecting all projects: ${(error as Error).message}`
    );
  }
}
