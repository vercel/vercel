import chalk from 'chalk';
import type Client from '../../util/client';
import { requireProjectContext } from '../../util/projects/require-project-context';
import output from '../../output-manager';
import { reorderSubcommand } from './command';
import {
  parseSubcommandArgs,
  resolveRoute,
  parsePosition,
  offerAutoPromote,
  shellQuoteRouteIdentifierForSuggestion,
  stagedEffects,
  STAGING_LEGACY,
  validateRouteIdsForApproval,
  withGlobalFlags,
} from './shared';
import { outputAgentError } from '../../util/agent-output';
import getRoutes from '../../util/routes/get-routes';
import getRouteVersions from '../../util/routes/get-route-versions';
import stageRoutes from '../../util/routes/stage-routes';
import stamp from '../../util/output/stamp';
import { requireApproval } from '../../util/approval';

export default async function reorder(client: Client, argv: string[]) {
  const parsed = await parseSubcommandArgs(argv, reorderSubcommand, client);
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
  const identifier = args[0];

  if (!identifier) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: 'error',
          reason: 'missing_arguments',
          message: 'Route name or ID and position are required.',
          next: [
            {
              command: withGlobalFlags(
                client,
                'routes move <name-or-id> --position <pos>'
              ),
              when: 'replace placeholders; --first/--last or numeric position',
            },
          ],
        },
        2
      );
    }
    output.error(
      `Route name or ID is required. Usage: ${withGlobalFlags(client, 'routes move <name-or-id> --position <pos>')}`
    );
    return 2;
  }

  // Fetch all routes
  output.spinner('Fetching routes');
  const { routes } = await getRoutes(client, project.id, { teamId });
  output.stopSpinner();

  if (routes.length === 0) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: 'error',
          reason: 'not_found',
          message: 'No routes found in this project.',
        },
        1
      );
    }
    output.error('No routes found in this project.');
    return 1;
  }

  if (routes.length === 1) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: 'error',
          reason: 'invalid_arguments',
          message: 'Cannot move a route when there is only one route.',
        },
        2
      );
    }
    output.error('Cannot move a route when there is only one route.');
    return 2;
  }

  // Resolve the route
  const route = await resolveRoute(client, routes, identifier);
  if (!route) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: 'error',
          reason: 'not_found',
          message: `No route found matching "${identifier}".`,
          next: [
            {
              command: withGlobalFlags(client, 'routes list'),
              when: 'list routes',
            },
          ],
        },
        1
      );
    }
    output.error(
      `No route found matching "${identifier}". Run ${chalk.cyan(
        withGlobalFlags(client, 'routes list')
      )} to see all routes.`
    );
    return 1;
  }

  const currentIndex = routes.findIndex(r => r.id === route.id);
  const currentPosition = currentIndex + 1; // 1-based

  // Determine target position
  let targetIndex: number;

  const positionFlag = flags['--position'] as string | undefined;
  const firstFlag = flags['--first'] as boolean | undefined;
  const lastFlag = flags['--last'] as boolean | undefined;

  if (firstFlag) {
    targetIndex = 0;
  } else if (lastFlag) {
    targetIndex = routes.length;
  } else if (positionFlag) {
    // Handle 'first'/'last' aliases
    if (positionFlag === 'first') {
      targetIndex = 0;
    } else if (positionFlag === 'last') {
      targetIndex = routes.length;
    } else {
      // Try numeric position (1-based)
      const num = parseInt(positionFlag, 10);
      if (!isNaN(num) && String(num) === positionFlag) {
        if (num < 1) {
          const msg =
            'Position must be 1 or greater. Positions are 1-based (e.g. --position 1 for first). Use --first or --last instead of 0.';
          if (client.nonInteractive) {
            outputAgentError(
              client,
              {
                status: 'error',
                reason: 'invalid_arguments',
                message: msg,
                next: [
                  {
                    command: withGlobalFlags(
                      client,
                      `routes move ${shellQuoteRouteIdentifierForSuggestion(identifier)} --first`
                    ),
                    when: 'move to first position',
                  },
                  {
                    command: withGlobalFlags(
                      client,
                      `routes move ${shellQuoteRouteIdentifierForSuggestion(identifier)} --position 1`
                    ),
                    when: 'same as first (1-based index)',
                  },
                  {
                    command: withGlobalFlags(
                      client,
                      `routes move ${shellQuoteRouteIdentifierForSuggestion(identifier)} --last`
                    ),
                    when: 'move to last position',
                  },
                ],
                hint: 'Numeric --position uses 1-based indices; there is no position 0.',
              },
              2
            );
            return 2;
          }
          output.error(msg);
          return 2;
        }
        // 1-based to 0-based; num > routes.length means "last"
        targetIndex = Math.min(num - 1, routes.length);
      } else {
        // Delegate to shared parsePosition for start/end/before/after
        try {
          const pos = parsePosition(positionFlag);

          if (pos.placement === 'start') {
            targetIndex = 0;
          } else if (pos.placement === 'end') {
            targetIndex = routes.length;
          } else if (pos.placement === 'after' && pos.referenceId) {
            const refIndex = routes.findIndex(r => r.id === pos.referenceId);
            if (refIndex === -1) {
              output.error(
                `Reference route "${pos.referenceId}" not found. Run ${chalk.cyan(
                  withGlobalFlags(client, 'routes list')
                )} to see route IDs.`
              );
              return 1;
            }
            targetIndex = refIndex + 1;
          } else if (pos.placement === 'before' && pos.referenceId) {
            const refIndex = routes.findIndex(r => r.id === pos.referenceId);
            if (refIndex === -1) {
              output.error(
                `Reference route "${pos.referenceId}" not found. Run ${chalk.cyan(
                  withGlobalFlags(client, 'routes list')
                )} to see route IDs.`
              );
              return 1;
            }
            targetIndex = refIndex;
          } else {
            output.error('Invalid position specification.');
            return 1;
          }
        } catch (e) {
          output.error(
            `${e instanceof Error ? e.message : 'Invalid position'}. Usage: ${withGlobalFlags(client, 'routes move <name-or-id> --position <pos>')}`
          );
          return 2;
        }
      }
    }
  } else {
    // Interactive mode: show current routes and ask for position
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: 'error',
          reason: 'missing_arguments',
          message:
            'Target position is required. Use --position <n|first|last|after:id|before:id> or --first / --last.',
          next: [
            {
              command: withGlobalFlags(
                client,
                `routes move ${shellQuoteRouteIdentifierForSuggestion(identifier)} --position <pos>`
              ),
              when: 'replace <pos> with numeric position or first/last',
            },
          ],
        },
        2
      );
    }
    output.print('\n');
    output.log('Current route order:');
    for (let i = 0; i < routes.length; i++) {
      const r = routes[i];
      const isCurrent = r.id === route.id;
      const prefix = isCurrent ? chalk.cyan('→') : ' ';
      const num = chalk.gray(`${i + 1}.`);
      const name = isCurrent ? chalk.bold(r.name) : r.name;
      const src = chalk.gray(`(${r.route.src})`);
      const marker = isCurrent ? chalk.cyan('  ← current') : '';
      output.print(`  ${prefix} ${num} ${name} ${src}${marker}\n`);
    }
    output.print('\n');

    const input = await client.input.text({
      message: `Move "${route.name}" to position (1-${routes.length}, "first", or "last"):`,
      validate: val => {
        if (!val) return 'Position is required';
        if (val === 'first' || val === 'last') return true;
        const num = parseInt(val, 10);
        if (isNaN(num) || num < 1 || num > routes.length) {
          return `Enter a number between 1 and ${routes.length}, "first", or "last"`;
        }
        return true;
      },
    });

    if (input === 'first') {
      targetIndex = 0;
    } else if (input === 'last') {
      targetIndex = routes.length;
    } else {
      targetIndex = parseInt(input, 10) - 1;
    }
  }

  // Compute the actual final position after splice adjustment.
  // When we remove the route from currentIndex, all indices after it shift down by 1.
  // So if the target is after the current position, we subtract 1 to compensate.
  const adjustedTarget =
    currentIndex < targetIndex ? targetIndex - 1 : targetIndex;

  // Clamp to valid array bounds (0 to routes.length - 1)
  const clampedTarget = Math.max(
    0,
    Math.min(adjustedTarget, routes.length - 1)
  );

  if (currentIndex === clampedTarget) {
    output.log(
      `Route "${route.name}" is already at position ${currentPosition}.`
    );
    return 0;
  }

  const finalPosition = clampedTarget + 1; // 1-based

  if (!validateRouteIdsForApproval(client, [route.id], 'moved')) {
    return 1;
  }

  // The approval names the route by its ID. A route's name is free text that
  // anyone who can edit the project's routes sets, and the approval ends up
  // in a command for the operator to run, so the name is only ever shown.
  const approval = await requireApproval(
    client,
    reorderSubcommand.consequence,
    {
      kind: 'change',
      action: 'stage a move',
      noun: 'route',
      identifier: 'ID',
      target: route.id,
      effects: stagedEffects(project.name, [
        `a move of route "${route.name}" (${route.id}) from position ${currentPosition} to position ${finalPosition}`,
      ]),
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

  // Perform the reorder: remove from current position, insert at target
  const reordered = [...routes];
  reordered.splice(currentIndex, 1);
  reordered.splice(clampedTarget, 0, route);

  const reorderStamp = stamp();
  output.spinner(`Moving route "${route.name}"`);

  try {
    const { version } = await stageRoutes(
      client,
      project.id,
      reordered,
      true, // overwrite
      { teamId }
    );

    output.log(
      `${chalk.cyan('Moved')} "${route.name}" from position ${currentPosition} to ${finalPosition} ${chalk.gray(reorderStamp())}`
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
    output.error(error.message || 'Failed to move route');
    return 1;
  }
}
