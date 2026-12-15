import {
  runFlagsJsonMutation,
  isFlagsJsonOutput,
  writeFlagsJson,
} from '../../util/flags/output';
import chalk from 'chalk';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { getCommandName } from '../../util/pkg-name';
import { getFlag } from '../../util/flags/get-flags';
import { deleteFlag } from '../../util/flags/delete-flag';
import output from '../../output-manager';
import { FlagsRmTelemetryClient } from '../../util/telemetry/commands/flags/rm';
import { requireApproval } from '../../util/approval';
import { withWarnings } from '../../util/renamed-option';
import { removeSubcommand } from './command';
import { getLinkedFlagsProject, getProjectNameFromFlags } from './project';

export default async function rm(
  client: Client,
  argv: string[]
): Promise<number> {
  return runFlagsJsonMutation(client, () => runRm(client, argv));
}

async function runRm(client: Client, argv: string[]): Promise<number> {
  const telemetryClient = new FlagsRmTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(removeSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const { args, flags } = parsedArgs;
  telemetryClient.trackCliFlagJson(flags['--json']);
  const [flagArg] = args;
  const projectName = getProjectNameFromFlags(flags);

  if (!flagArg) {
    output.error('Please provide a flag slug or ID to delete');
    output.log(`Example: ${getCommandName('flags delete my-feature')}`);
    return 2;
  }

  telemetryClient.trackCliArgumentFlag(flagArg);
  telemetryClient.trackCliOptionProject(projectName);
  telemetryClient.trackCliOptionConfirmName(flags['--confirm-name']);
  telemetryClient.trackCliFlagYes(flags['--yes']);

  const link = await getLinkedFlagsProject(client, projectName);
  if (link.status === 'error') {
    return link.exitCode;
  } else if (link.status === 'not_linked') {
    output.error(
      `Your codebase isn't linked to a project on Vercel. Pass --project <name>, or run ${getCommandName('link')} to link it.`
    );
    return 1;
  }

  client.config.currentTeam =
    link.org.type === 'team' ? link.org.id : undefined;

  const { project, org } = link;

  try {
    // First, verify the flag exists
    output.spinner('Fetching flag...');
    const flag = await getFlag(client, project.id, flagArg);
    output.stopSpinner();

    // Flag must be archived before it can be deleted
    if (flag.state !== 'archived') {
      output.error(
        `Flag ${chalk.bold(flag.slug)} must be archived before it can be deleted. Run ${getCommandName(`flags archive ${flag.slug}`)} first.`
      );
      return 1;
    }

    // The flag can be given by ID, so the approval names the slug it
    // resolved to.
    const approval = await requireApproval(
      client,
      removeSubcommand.consequence,
      {
        kind: 'delete',
        noun: 'feature flag',
        target: flag.slug,
        identifier: 'slug',
        effects: [
          `Deletes feature flag ${flag.slug} from project ${org.slug}/${project.name}.`,
          'This cannot be undone.',
        ],
      },
      flags,
      {
        // What people and scripts got before without a terminal: exit 2, as
        // a plain error, or as `action_required` with `--json`. A "no" exits 0.
        legacy: {
          stopExitCode: 2,
          stopStatus: isFlagsJsonOutput(client) ? 'action_required' : false,
          declineExitCode: 0,
        },
      }
    );
    if (!approval.approved) {
      return approval.exitCode;
    }

    // Delete the flag
    output.spinner('Deleting flag...');
    await deleteFlag(client, project.id, flagArg);
    output.stopSpinner();

    if (
      writeFlagsJson(
        client,
        'flag',
        { id: flag.id, slug: flag.slug },
        'deleted',
        withWarnings({}, approval.warnings)
      )
    )
      return 0;
    output.success(`Feature flag ${chalk.bold(flag.slug)} has been deleted`);
  } catch (err) {
    output.stopSpinner();
    printError(err);
    return 1;
  }

  return 0;
}
