import chalk from 'chalk';
import type Client from '../../util/client';
import { requireProjectContext } from '../../util/projects/require-project-context';
import output from '../../output-manager';
import { deleteSubcommand } from './command';
import {
  parseSubcommandArgs,
  resolveRoutes,
  offerAutoPromote,
  stagedEffects,
  STAGING_LEGACY,
  validateRouteIdsForApproval,
  withGlobalFlags,
} from './shared';
import { outputAgentError } from '../../util/agent-output';
import { AGENT_STATUS, AGENT_REASON } from '../../util/agent-output-constants';
import getRoutes from '../../util/routes/get-routes';
import getRouteVersions from '../../util/routes/get-route-versions';
import deleteRoutes from '../../util/routes/delete-routes';
import stamp from '../../util/output/stamp';
import { requireApproval } from '../../util/approval';
import { getRouteTypeLabel } from '../../util/routes/types';

export default async function deleteRoute(client: Client, argv: string[]) {
  const parsed = await parseSubcommandArgs(argv, deleteSubcommand, client);
  if (typeof parsed === 'number') return parsed;

  const link = await requireProjectContext(
    client,
    'routes',
    parsed.flags['--project']
  );
  if (typeof link === 'number') return link;

  const { project, org } = link;
  const teamId = org.type === 'team' ? org.id : undefined;
  const { args, flags } = parsed;

  if (args.length === 0) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.MISSING_ARGUMENTS,
          message: 'At least one route name or ID is required.',
          next: [
            {
              command: withGlobalFlags(client, 'routes remove <name-or-id>'),
              when: 'pass one or more ids/names',
            },
          ],
        },
        2
      );
    }
    output.error(
      `At least one route name or ID is required. Usage: ${withGlobalFlags(client, 'routes remove <name-or-id> [...]')}`
    );
    return 2;
  }

  // Fetch all routes to resolve identifiers
  output.spinner('Fetching routes');
  const { routes } = await getRoutes(client, project.id, { teamId });
  output.stopSpinner();

  if (routes.length === 0) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.NOT_FOUND,
          message: 'No routes found in this project.',
        },
        1
      );
    }
    output.error('No routes found in this project.');
    return 1;
  }

  // Resolve each identifier to a route
  const resolved = await resolveRoutes(client, routes, args);
  if (!resolved) return 1;

  // Show what will be removed
  output.print('\n');
  output.log(
    `The following ${resolved.length === 1 ? 'route' : `${resolved.length} routes`} will be removed:`
  );
  for (const route of resolved) {
    const typeLabels = getRouteTypeLabel(route);
    output.print(
      `  ${chalk.red('×')} ${route.name} ${chalk.gray(`(${route.route.src})`)} ${chalk.gray(`[${typeLabels}]`)}\n`
    );
  }
  output.print('\n');

  if (
    !validateRouteIdsForApproval(
      client,
      resolved.map(route => route.id),
      'removed'
    )
  ) {
    return 1;
  }

  // The approval names each route by its ID. A route's name is free text
  // that anyone who can edit the project's routes sets, and the approval
  // ends up in a command for the operator to run, so the name is only ever
  // shown.
  const approval = await requireApproval(
    client,
    deleteSubcommand.consequence,
    {
      kind: 'remove',
      noun: resolved.length === 1 ? '1 route' : `${resolved.length} routes`,
      target: [...new Set(resolved.map(route => route.id))],
      effects: stagedEffects(
        project.name,
        resolved.map(
          route =>
            `the removal of route "${route.name}" (${route.id}, ${route.route.src})`
        )
      ),
    },
    flags,
    { legacy: STAGING_LEGACY }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  // Whether this will be the only staged change, for the offer to promote.
  // Read after the approval: a person may take time to answer, and someone
  // else's change staged meanwhile must not be promoted along with this one.
  const { versions } = await getRouteVersions(client, project.id, { teamId });
  const existingStagingVersion = versions.find(v => v.isStaging);

  // Remove
  const deleteStamp = stamp();
  output.spinner(
    `Removing ${resolved.length === 1 ? 'route' : `${resolved.length} routes`}`
  );

  try {
    const { deletedCount, version } = await deleteRoutes(
      client,
      project.id,
      resolved.map(r => r.id),
      { teamId }
    );

    output.log(
      `${chalk.cyan('Removed')} ${deletedCount} ${deletedCount === 1 ? 'route' : 'routes'} ${chalk.gray(deleteStamp())}`
    );

    // Auto-promote offer
    await offerAutoPromote(
      client,
      project.id,
      version,
      !!existingStagingVersion,
      // Offered only to a person who answered the prompt above.
      { teamId, skipPrompts: !approval.prompted }
    );

    return 0;
  } catch (e: unknown) {
    const error = e as { message?: string };
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.API_ERROR,
          message:
            'Failed to remove routes for this project. See hint for error details.',
          hint:
            error.message ||
            'Retry with the same command once transient issues are resolved.',
        },
        1
      );
    }
    output.error(error.message || 'Failed to remove routes');
    return 1;
  }
}
