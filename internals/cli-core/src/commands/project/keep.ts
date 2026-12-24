import chalk from 'chalk';
import type Client from '../../util/client';
import type { Project } from '@vercel-internals/types';
import output from '../../output-manager';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { getCommandName } from '../../util/pkg-name';
import { isAPIError } from '../../util/errors-ts';
import { validateJsonOutput } from '../../util/output-format';
import getProjectByCwdOrLink from '../../util/projects/get-project-by-cwd-or-link';
import { ProjectKeepTelemetryClient } from '../../util/telemetry/commands/project/keep';
import { keepSubcommand } from './command';

export default async function keep(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetry = new ProjectKeepTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(keepSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }
  const { args, flags } = parsedArgs;

  if (args.length > 1) {
    output.error(
      `Invalid number of arguments. Usage: ${chalk.cyan(
        getCommandName('project keep [project]')
      )}`
    );
    return 2;
  }

  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  telemetry.trackCliArgumentProject(args[0]);
  telemetry.trackCliOptionFormat(flags['--format']);
  telemetry.trackCliFlagJson(flags['--json']);

  let project: Project;
  try {
    project = await getProjectByCwdOrLink({
      client,
      commandName: 'project keep',
      projectNameOrId: args[0],
      forReadOnlyCommand: true,
    });
  } catch (error) {
    printError(error);
    return 1;
  }

  let wasScheduled = true;
  try {
    await client.fetch(
      `/v1/projects/${encodeURIComponent(project.id)}/expiration`,
      { method: 'DELETE', accountId: project.accountId }
    );
  } catch (err: unknown) {
    if (isAPIError(err) && err.code === 'project_expiration_not_found') {
      wasScheduled = false;
    } else if (isAPIError(err) && err.status === 403) {
      output.error(
        err.serverMessage || 'You do not have permission to keep this project.'
      );
      return 1;
    } else {
      printError(err);
      return 1;
    }
  }

  if (asJson) {
    client.stdout.write(
      `${JSON.stringify(
        { id: project.id, name: project.name, kept: wasScheduled },
        null,
        2
      )}\n`
    );
    return 0;
  }

  if (wasScheduled) {
    output.success(
      `${chalk.bold(project.name)} will no longer be deleted automatically`
    );
  } else {
    output.log(`${chalk.bold(project.name)} is not scheduled for deletion`);
  }
  return 0;
}
