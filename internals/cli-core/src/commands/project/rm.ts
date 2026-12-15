import chalk from 'chalk';
import type Client from '../../util/client';
import { isAPIError } from '../../util/errors-ts';
import { getCommandName } from '../../util/pkg-name';
import { ProjectRmTelemetryClient } from '../../util/telemetry/commands/project/rm';
import output from '../../output-manager';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { requireApproval } from '../../util/approval';
import { getContextName } from '../../util/get-scope';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { removeSubcommand } from './command';

const e = encodeURIComponent;

export default async function rm(client: Client, argv: string[]) {
  const telemetryClient = new ProjectRmTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(removeSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }
  const { args, flags } = parsedArgs;

  if (args.length !== 1) {
    output.error(
      `Invalid number of arguments. Usage: ${chalk.cyan(
        `${getCommandName('project delete <name>')}`
      )}`
    );
    return 2;
  }

  const name = args[0];
  telemetryClient.trackCliArgumentName(name);
  telemetryClient.trackCliOptionConfirmName(flags['--confirm-name']);
  telemetryClient.trackCliFlagYes(flags['--yes']);

  // Deleting a project also deletes its deployments. A link or a saved team
  // could point the delete at a same-named project in another team, so
  // approving without a terminal also needs the team.
  const approval = await requireApproval(
    client,
    removeSubcommand.consequence,
    {
      kind: 'delete',
      noun: 'project',
      target: name,
      team: () => getContextName(client),
      effects: ['Deletes the project and all of its deployments.'],
    },
    flags,
    {
      legacy: {
        stopExitCode: 2,
        stopStatus: 'action_required',
        declineExitCode: 130,
        yesNeedsTeam: true,
        pipedAnswer: true,
      },
    }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  try {
    await client.fetch(`/v2/projects/${e(name)}`, {
      method: 'DELETE',
    });
  } catch (err: unknown) {
    if (isAPIError(err) && err.status === 404) {
      output.error('No such project exists');
      return 1;
    }
    if (isAPIError(err) && err.status === 403) {
      output.error(err.message);
      return 1;
    }
    printError(err);
    return 1;
  }
  output.print('\n');
  printAlignedLabel('Deleted', name, { gutter: '✓' });
  return 0;
}
