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
import { getCommandName, getCommandNamePlain } from '../../util/pkg-name';
import { getGlobalFlagsFromArgs } from '../../util/arg-common';
import { countFlagEvaluations } from '../../util/flags/flag-evaluations';
import { getFlag } from '../../util/flags/get-flags';
import { normalizeOptionalInput } from '../../util/flags/normalize-optional-input';
import { quoteArg } from '../../util/flags/quote-arg';
import { updateFlag } from '../../util/flags/update-flag';
import output from '../../output-manager';
import { FlagsArchiveTelemetryClient } from '../../util/telemetry/commands/flags/archive';
import { requireApproval } from '../../util/approval';
import { withWarnings } from '../../util/renamed-option';
import { archiveSubcommand } from './command';
import { getLinkedFlagsProject, getProjectNameFromFlags } from './project';

const EVALUATION_WINDOW_DAYS = 3;

export default async function archive(
  client: Client,
  argv: string[]
): Promise<number> {
  return runFlagsJsonMutation(client, () => runArchive(client, argv));
}

async function runArchive(client: Client, argv: string[]): Promise<number> {
  const telemetryClient = new FlagsArchiveTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(archiveSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const { args, flags } = parsedArgs;
  telemetryClient.trackCliFlagJson(flags['--json']);
  const [flagArg] = args;
  // An approval passed as an option skips the preview.
  const approvedByOption =
    Boolean(flags['--yes']) || flags['--confirm-name'] !== undefined;
  const message = normalizeOptionalInput(
    flags['--message'] as string | undefined
  );
  const projectName = getProjectNameFromFlags(flags);

  if (!flagArg) {
    output.error('Please provide a flag slug or ID to archive');
    output.log(`Example: ${getCommandName('flags archive my-feature')}`);
    return 2;
  }

  telemetryClient.trackCliArgumentFlag(flagArg);
  telemetryClient.trackCliOptionProject(projectName);
  telemetryClient.trackCliOptionConfirmName(flags['--confirm-name']);
  telemetryClient.trackCliFlagYes(flags['--yes']);
  telemetryClient.trackCliOptionMessage(message);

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

    if (flag.state === 'archived') {
      output.warn(`Flag ${chalk.bold(flag.slug)} is already archived`);
      writeFlagsJson(client, 'flag', flag, 'unchanged');
      return 0;
    }

    output.spinner('Checking recent evaluations...');
    const endTime = new Date();
    const startTime = new Date(
      endTime.getTime() - EVALUATION_WINDOW_DAYS * 24 * 60 * 60 * 1000
    );
    const evaluations = await countFlagEvaluations(client, {
      ownerId: org.id,
      projectId: project.id,
      flagSlug: flag.slug,
      startTime,
      endTime,
    });
    output.stopSpinner();

    const window = `the last ${EVALUATION_WINDOW_DAYS} days`;
    const stillEvaluated = evaluations !== null && evaluations > 0;
    const evaluationsCommand = [
      'flags',
      'evaluations',
      flag.slug,
      '--since',
      `${EVALUATION_WINDOW_DAYS}d`,
      ...getGlobalFlagsFromArgs(client.argv.slice(2), {
        preserveProject: true,
      }),
    ]
      .map(quoteArg)
      .join(' ');
    // What the recent evaluations say, styled for the terminal or plain for
    // the approval preview and its JSON.
    const describeEvaluations = (name: string, command: string) => {
      if (evaluations === null) {
        return `Could not check recent evaluations for ${name}. Run ${command} to verify the flag is no longer evaluated.`;
      }
      if (evaluations > 0) {
        return `${name} reported ${evaluations.toLocaleString()} ${evaluations === 1 ? 'evaluation' : 'evaluations'} in ${window}. Archived flags evaluate to the default value in code. Remove the flag from your code and deploy before archiving.`;
      }
      return `No evaluations reported for ${name} in ${window}.`;
    };

    // The approval preview lists the evaluations. Without a preview, print
    // them here.
    if (approvedByOption) {
      const line = describeEvaluations(
        chalk.bold(flag.slug),
        getCommandName(evaluationsCommand)
      );
      if (stillEvaluated) {
        output.warn(line);
      } else {
        output.log(line);
      }
    }

    const approval = await requireApproval(
      client,
      archiveSubcommand.consequence,
      {
        kind: 'archive',
        noun: 'feature flag',
        // The flag can be given by ID, so the approval names the slug it
        // resolved to.
        target: flag.slug,
        identifier: 'slug',
        effects: [
          `Archives feature flag ${flag.slug} in project ${org.slug}/${project.name}.`,
          describeEvaluations(
            flag.slug,
            `\`${getCommandNamePlain(evaluationsCommand)}\``
          ),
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

    // Archive the flag by setting state to 'archived'
    output.spinner('Archiving flag...');
    const updatedFlag = await updateFlag(
      client,
      project.id,
      flagArg,
      {
        state: 'archived',
        message: message ?? 'Archived via CLI',
      },
      { context: { flag, action: 'archive' } }
    );
    output.stopSpinner();

    if (
      writeFlagsJson(
        client,
        'flag',
        updatedFlag,
        'archived',
        withWarnings({}, approval.warnings)
      )
    )
      return 0;
    output.success(`Feature flag ${chalk.bold(flag.slug)} has been archived`);
    output.log(
      `\nTo unarchive this flag, run ${getCommandName(`flags unarchive ${flag.slug}`)}`
    );
  } catch (err) {
    output.stopSpinner();
    printError(err, client);
    return 1;
  }

  return 0;
}
