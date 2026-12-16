import chalk from 'chalk';
import type { Project } from '@vercel-internals/types';
import type Client from '../../util/client';
import getProjectByCwdOrLink from '../../util/projects/get-project-by-cwd-or-link';
import { getContextName } from '../../util/get-scope';
import stamp from '../../util/output/stamp';
import param from '../../util/output/param';
import { getGlobalFlagsFromArgs } from '../../util/arg-common';
import { getCommandName, getCommandNamePlain } from '../../util/pkg-name';
import { outputAgentError } from '../../util/agent-output';
import { requireApproval } from '../../util/approval';
import { remoteText } from '../../util/output/remote-text';
import output from '../../output-manager';
import { DeployHooksRmTelemetryClient } from '../../util/telemetry/commands/deploy-hooks/rm';
import { removeSubcommand } from './command';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { isAPIError } from '../../util/errors-ts';

function deployHooksCommandWithGlobalFlags(
  baseSubcommand: string,
  argv: string[]
): string {
  const globalFlags = getGlobalFlagsFromArgs(argv.slice(2));
  const full = globalFlags.length
    ? `${baseSubcommand} ${globalFlags.join(' ')}`
    : baseSubcommand;
  return getCommandNamePlain(full);
}

export default async function rm(client: Client, argv: string[]) {
  const telemetry = new DeployHooksRmTelemetryClient({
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
  const { args, flags: opts } = parsedArgs;
  const [hookId] = args;

  telemetry.trackCliArgumentId(hookId);
  telemetry.trackCliOptionProject(opts['--project'] as string | undefined);
  telemetry.trackCliOptionConfirmName(opts['--confirm-name']);
  telemetry.trackCliFlagYes(opts['--yes']);

  if (!hookId) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: 'error',
          reason: 'missing_id',
          message: 'Deploy hook id is required. Pass it as the first argument.',
          next: [
            {
              command: deployHooksCommandWithGlobalFlags(
                'deploy-hooks ls',
                client.argv
              ),
            },
            {
              command: deployHooksCommandWithGlobalFlags(
                'deploy-hooks delete <id>',
                client.argv
              ),
            },
          ],
        },
        2
      );
    }
    output.error(
      `${getCommandName('deploy-hooks delete <id>')} expects one argument`
    );
    return 2;
  }

  if (args.length !== 1) {
    output.error(
      `Invalid number of arguments. Usage: ${chalk.cyan(
        getCommandName('deploy-hooks delete <id>')
      )}`
    );
    return 2;
  }

  const contextName = await getContextName(client);

  let project: Project;
  try {
    project = await getProjectByCwdOrLink({
      client,
      commandName: 'deploy-hooks delete',
      projectNameOrId: opts['--project'] as string | undefined,
      forReadOnlyCommand: true,
    });
  } catch (err: unknown) {
    printError(err);
    return 1;
  }

  const existing = project.link?.deployHooks?.find(h => h.id === hookId);
  if (!existing) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: 'error',
          reason: 'not_found',
          message: `No deploy hook ${param(hookId)} on project ${project.name}.`,
          next: [
            {
              command: deployHooksCommandWithGlobalFlags(
                'deploy-hooks ls',
                client.argv
              ),
            },
          ],
        },
        1
      );
    }
    output.error(
      `No deploy hook ${param(hookId)} on project ${param(project.name)}`
    );
    return 1;
  }

  // A hook ID says nothing about what triggers it, so the preview names the
  // hook and its branch. Never its URL: anyone with the URL can deploy.
  const approval = await requireApproval(
    client,
    removeSubcommand.consequence,
    {
      kind: 'delete',
      noun: 'deploy hook',
      identifier: 'ID',
      target: existing.id,
      team: contextName,
      effects: [
        `Deletes deploy hook ${remoteText(existing.name)} for branch ${remoteText(existing.ref)} from project ${project.name}.`,
        'Anything that calls its URL can no longer trigger a deployment.',
        'This cannot be undone.',
      ],
    },
    opts,
    {
      // What people and scripts got before: an `error` with exit 1 in
      // non-interactive mode, exit 0 when they answer no, and a piped answer.
      legacy: {
        stopExitCode: 1,
        stopStatus: 'error',
        declineExitCode: 0,
        pipedAnswer: true,
      },
    }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  const rmStamp = stamp();

  if (!client.nonInteractive) {
    output.spinner(
      `Deleting deploy hook under ${chalk.bold(contextName)} ${chalk.gray(rmStamp)}`
    );
  }

  try {
    await client.fetch(
      `/v2/projects/${encodeURIComponent(project.id)}/deploy-hooks/${encodeURIComponent(hookId)}`,
      { method: 'DELETE' }
    );
    output.stopSpinner();
    output.success(
      `Deleted deploy hook ${chalk.bold(hookId)} from ${chalk.bold(project.name)} ${rmStamp()}`
    );
    return 0;
  } catch (err: unknown) {
    output.stopSpinner();
    if (isAPIError(err) && err.status === 404) {
      output.error(
        `No deploy hook ${param(hookId)} on project ${param(project.name)}`
      );
      return 1;
    }
    if (isAPIError(err)) {
      output.error(err.message);
      return 1;
    }
    printError(err);
    return 1;
  }
}
