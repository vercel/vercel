import chalk from 'chalk';
import plural from 'pluralize';
import * as ERRORS from '../../util/errors-ts';
import getScope from '../../util/get-scope';
import moveOutDomain from '../../util/domains/move-out-domain';
import isRootDomain from '../../util/is-root-domain';
import param from '../../util/output/param';
import getDomainAliases from '../../util/alias/get-domain-aliases';
import getDomainByName from '../../util/domains/get-domain-by-name';
import getTeams from '../../util/teams/get-teams';
import { getCommandName } from '../../util/pkg-name';
import output from '../../output-manager';
import { DomainsMoveTelemetryClient } from '../../util/telemetry/commands/domains/move';
import { moveSubcommand } from './command';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { requireApproval, trackApprovalOutcome } from '../../util/approval';
import type Client from '../../util/client';
import type { User, Team } from '@vercel-internals/types';

export default async function move(client: Client, argv: string[]) {
  const telemetry = new DomainsMoveTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(moveSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }
  const { args, flags: opts } = parsedArgs;

  telemetry.trackCliOptionConfirmName(opts['--confirm-name']);
  telemetry.trackCliFlagYes(opts['--yes']);
  telemetry.trackCliArgumentDomain(args[0]);
  telemetry.trackCliArgumentDestination(args[1]);

  const { contextName, user } = await getScope(client);
  const { domainName, destination } = await getArgs(client, args);
  if (!isRootDomain(domainName)) {
    output.error(
      `Invalid domain name "${domainName}". Run ${getCommandName(
        `domains --help`
      )}`
    );
    return 1;
  }

  const domain = await getDomainByName(client, contextName, domainName);
  if (domain instanceof ERRORS.DomainNotFound) {
    output.error(`Domain not found under ${chalk.bold(contextName)}`);
    output.log(`Run ${getCommandName(`domains ls`)} to see your domains.`);
    return 1;
  }
  if (domain instanceof ERRORS.DomainPermissionDenied) {
    output.error(
      `You don't have permissions over domain ${chalk.underline(
        domain.meta.domain
      )} under ${chalk.bold(domain.meta.context)}.`
    );
    return 1;
  }

  const teams = await getTeams(client);
  const matchId = await findDestinationMatch(destination, user, teams);

  if (matchId && user && matchId === user.id && user.version === 'northstar') {
    output.error(`You may not move your domain to your user account.`);
    return 1;
  }

  // Agents, and anyone approving with an option, get one approval for the
  // whole move. People and scripts without one keep the questions they were
  // asked before, so their runs don't change.
  const confirmName = opts['--confirm-name'];
  if (client.isAgent || confirmName !== undefined || opts['--yes']) {
    // `--yes` didn't look the aliases up before, so for people it still
    // doesn't, and a token that can't read them still moves the domain.
    const aliases =
      client.isAgent || confirmName !== undefined
        ? await getDomainAliases(client, domainName)
        : undefined;
    const approval = await requireApproval(
      client,
      moveSubcommand.consequence,
      {
        kind: 'change',
        action: `move to ${destination}`,
        noun: 'domain',
        target: domainName,
        team: contextName,
        effects: [
          `Moves the domain ${domainName} from ${contextName} to ${destination}.`,
          ...(matchId
            ? []
            : [
                `You're not a member of ${destination}, so it has 24 hours to accept the move request before it expires.`,
              ]),
          ...(aliases && aliases.length > 0
            ? [`Removes its ${plural('alias', aliases.length, true)}.`]
            : []),
        ],
      },
      opts,
      {
        // What people got before: exit 0 when they answer no.
        legacy: { stopExitCode: 1, stopStatus: false, declineExitCode: 0 },
      }
    );
    if (!approval.approved) {
      return approval.exitCode;
    }
  } else {
    let asked = false;
    if (!matchId) {
      output.warn(
        `You're not a member of ${param(destination)}. ` +
          `${param(
            destination
          )} will have 24 hours to accept your move request before it expires.`
      );
      asked = true;
      if (
        !(await client.input.confirm(
          `Are you sure you want to move ${param(domainName)} to ${param(
            destination
          )}?`,
          false
        ))
      ) {
        trackApprovalOutcome(client, moveSubcommand.consequence, 'declined');
        output.log('Canceled');
        return 0;
      }
    }

    const aliases = await getDomainAliases(client, domainName);
    if (aliases.length > 0) {
      output.warn(
        `This domain's ${chalk.bold(
          plural('alias', aliases.length, true)
        )} will be removed. Run ${getCommandName(`alias ls`)} to list them.`
      );
      asked = true;
      if (
        !(await client.input.confirm(
          `Are you sure you want to move ${param(domainName)}?`,
          false
        ))
      ) {
        trackApprovalOutcome(client, moveSubcommand.consequence, 'declined');
        output.log('Canceled');
        return 0;
      }
    }
    if (asked) {
      trackApprovalOutcome(client, moveSubcommand.consequence, 'prompt');
    }
  }

  const context = contextName;
  output.spinner('Moving');
  const moveTokenResult = await moveOutDomain(
    client,
    context,
    domainName,
    matchId || destination
  );

  if (moveTokenResult instanceof ERRORS.DomainMoveConflict) {
    const { suffix, pendingAsyncPurchase } = moveTokenResult.meta;
    if (suffix) {
      output.error(
        `Please remove custom suffix for ${param(domainName)} before moving out`
      );
      return 1;
    }

    if (pendingAsyncPurchase) {
      output.error(
        `Cannot remove ${param(
          domain.name
        )} because it is still in the process of being purchased.`
      );
      return 1;
    }

    output.error(moveTokenResult.message);
    return 1;
  }
  if (moveTokenResult instanceof ERRORS.DomainNotFound) {
    output.error(`Domain not found under ${chalk.bold(contextName)}`);
    output.log(`Run ${getCommandName(`domains ls`)} to see your domains.`);
    return 1;
  }
  if (moveTokenResult instanceof ERRORS.DomainPermissionDenied) {
    output.error(
      `You don't have permissions over domain ${chalk.underline(
        moveTokenResult.meta.domain
      )} under ${chalk.bold(moveTokenResult.meta.context)}.`
    );
    return 1;
  }
  if (moveTokenResult instanceof ERRORS.InvalidMoveDestination) {
    output.error(
      `Destination ${chalk.bold(
        destination
      )} is invalid. Please supply a valid username, email, team slug, user id, or team id.`
    );
    return 1;
  }

  const { moved } = moveTokenResult;
  if (moved) {
    output.success(`${param(domainName)} was moved to ${param(destination)}.`);
  } else {
    output.success(
      `Sent ${param(destination)} an email to approve the ${param(
        domainName
      )} move request.`
    );
  }
  return 0;
}

async function getArgs(client: Client, args: string[]) {
  let [domainName, destination] = args;

  if (!domainName) {
    domainName = await client.input.text({
      message: `- Domain name: `,
      validate: isRootDomain,
    });
  }

  if (!destination) {
    destination = await client.input.text({
      message: `- Destination: `,
      validate: (v: string) => Boolean(v && v.length > 0),
    });
  }

  return { domainName, destination };
}

async function findDestinationMatch(
  destination: string,
  user: User | null,
  teams: Team[]
) {
  if (user && (user.id === destination || user.username === destination)) {
    return user.id;
  }

  for (const team of teams) {
    if (team.id === destination || team.slug === destination) {
      return team.id;
    }
  }

  return null;
}
