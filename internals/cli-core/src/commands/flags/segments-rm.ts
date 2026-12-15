import {
  runFlagsJsonMutation,
  isFlagsJsonOutput,
  writeFlagsJson,
} from '../../util/flags/output';
import chalk from 'chalk';
import type Client from '../../util/client';
import { isAPIError } from '../../util/errors-ts';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { getCommandName } from '../../util/pkg-name';
import {
  buildCommandWithGlobalFlags,
  outputAgentError,
} from '../../util/agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import {
  deleteSegment,
  getSegment,
  getSegments,
} from '../../util/flags/segments';
import { quoteArg } from '../../util/flags/quote-arg';
import output from '../../output-manager';
import { FlagsSegmentsRmTelemetryClient } from '../../util/telemetry/commands/flags/segments';
import { type LegacyBehavior, requireApproval } from '../../util/approval';
import { withWarnings } from '../../util/renamed-option';
import { segmentsRemoveSubcommand } from './command';
import { getLinkedFlagsProject, getProjectNameFromFlags } from './project';

export default async function segmentsRm(
  client: Client,
  argv: string[]
): Promise<number> {
  return runFlagsJsonMutation(client, () => runSegmentsRm(client, argv));
}

async function runSegmentsRm(client: Client, argv: string[]): Promise<number> {
  const telemetryClient = new FlagsSegmentsRmTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(
    segmentsRemoveSubcommand.options
  );
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const { args, flags } = parsedArgs;
  telemetryClient.trackCliFlagJson(flags['--json']);
  let segmentArg: string | undefined = args[0];
  const projectName = getProjectNameFromFlags(flags);

  telemetryClient.trackCliArgumentSegment(segmentArg);
  telemetryClient.trackCliOptionProject(projectName);
  telemetryClient.trackCliOptionConfirmName(flags['--confirm-name']);
  telemetryClient.trackCliFlagYes(flags['--yes']);

  const link = await getLinkedFlagsProject(client, projectName);
  if (link.status === 'error') {
    return link.exitCode;
  } else if (link.status === 'not_linked') {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.NOT_LINKED,
          message: 'Your codebase is not linked to a project. Run link first.',
          next: [
            {
              command: buildCommandWithGlobalFlags(client.argv, 'link'),
              when: 'link the project',
            },
          ],
        },
        1
      );
      return 1;
    }
    output.error(
      `Your codebase isn't linked to a project on Vercel. Pass --project <name>, or run ${getCommandName('link')} to link it.`
    );
    return 1;
  }

  client.config.currentTeam =
    link.org.type === 'team' ? link.org.id : undefined;

  const { project, org } = link;

  try {
    if (!segmentArg) {
      segmentArg = await resolveSegmentArg(client, project.id);
      if (!segmentArg) {
        return 1;
      }
    }

    output.spinner('Fetching segment...');
    const segment = await getSegment(client, project.id, segmentArg, false);
    output.stopSpinner();

    // The segment can be given by ID, so the approval names the slug it
    // resolved to.
    const approval = await requireApproval(
      client,
      segmentsRemoveSubcommand.consequence,
      {
        kind: 'delete',
        noun: 'segment',
        target: segment.slug,
        identifier: 'slug',
        effects: [
          `Deletes segment ${segment.slug} from project ${org.slug}/${project.name}.`,
          'This cannot be undone.',
        ],
      },
      flags,
      { legacy: legacyStop(client) }
    );
    if (!approval.approved) {
      return approval.exitCode;
    }

    output.spinner('Deleting segment...');
    await deleteSegment(client, project.id, segmentArg);
    output.stopSpinner();

    if (
      writeFlagsJson(
        client,
        'segment',
        { id: segment.id, slug: segment.slug },
        'deleted',
        withWarnings({}, approval.warnings)
      )
    )
      return 0;
    output.success(`Feature flag segment ${chalk.bold(segment.slug)} deleted`);
  } catch (err) {
    output.stopSpinner();
    if (handleSegmentInUseError(client, err, segmentArg)) {
      return 1;
    }
    printError(err);
    return 1;
  }

  return 0;
}

/**
 * What people and scripts got before when it stopped without a confirmation:
 * `action_required` with exit 2 under `--json`, a plain error with exit 2
 * without a terminal, and an `error` document with exit 1 for
 * `--non-interactive` on a terminal. A "no" exits 0.
 */
function legacyStop(client: Client): LegacyBehavior {
  if (isFlagsJsonOutput(client)) {
    return {
      stopExitCode: 2,
      stopStatus: 'action_required',
      declineExitCode: 0,
    };
  }
  if (!client.stdin.isTTY) {
    return { stopExitCode: 2, stopStatus: false, declineExitCode: 0 };
  }
  return { stopExitCode: 1, stopStatus: 'error', declineExitCode: 0 };
}

type SegmentUsageReference = {
  id?: string;
  slug?: string;
  name?: string;
  label?: string;
};

function handleSegmentInUseError(
  client: Client,
  error: unknown,
  segmentArg: string | undefined
): boolean {
  if (!isAPIError(error) || error.code !== 'SEGMENT_IN_USE') {
    return false;
  }

  const usedBy = error.usedBy as
    | {
        flags?: SegmentUsageReference[];
        segments?: SegmentUsageReference[];
      }
    | undefined;
  const flags = usedBy?.flags ?? [];
  const segments = usedBy?.segments ?? [];
  const segment = segmentArg ?? '<segment>';
  const formatReferences = (references: SegmentUsageReference[]) =>
    references
      .map(reference => {
        const primary =
          reference.name ?? reference.label ?? reference.slug ?? reference.id;
        if (primary && reference.slug && reference.slug !== primary) {
          return `${primary} (${reference.slug})`;
        }
        return primary ?? 'Unknown reference';
      })
      .join(', ');
  const firstFlag = flags.find(reference => reference.slug || reference.id);
  const firstSegment = segments.find(
    reference => reference.slug || reference.id
  );
  const firstFlagRef = firstFlag?.slug ?? firstFlag?.id;
  const firstSegmentRef = firstSegment?.slug ?? firstSegment?.id;
  const inspectSubcommand =
    firstFlagRef !== undefined
      ? `flags inspect ${quoteArg(firstFlagRef)}`
      : firstSegmentRef !== undefined
        ? `flags segments inspect ${quoteArg(firstSegmentRef)}`
        : undefined;
  const lines = [`Segment ${segment} is still in use and can't be deleted.`];

  if (flags.length > 0) {
    lines.push(`Used by feature flags: ${formatReferences(flags)}`);
  }
  if (segments.length > 0) {
    lines.push(`Used by segments: ${formatReferences(segments)}`);
  }

  const message = lines.join('\n');

  outputAgentError(
    client,
    {
      status: AGENT_STATUS.ERROR,
      reason: AGENT_REASON.SEGMENT_IN_USE,
      message,
      next: [
        ...(inspectSubcommand
          ? [
              {
                command: buildCommandWithGlobalFlags(
                  client.argv,
                  inspectSubcommand
                ),
                when: 'inspect one reference that still uses the segment',
              },
            ]
          : []),
        {
          command: buildCommandWithGlobalFlags(
            client.argv,
            segmentArg
              ? `flags segments delete ${quoteArg(segmentArg)}`
              : 'flags segments delete <segment>'
          ),
          when: 'retry after removing all references',
        },
      ],
    },
    1
  );

  if (inspectSubcommand) {
    lines.push(
      '',
      `Run ${getCommandName(inspectSubcommand)} to inspect one reference, remove the segment from each rule, then try deleting the segment again.`
    );
  } else {
    lines.push(
      '',
      'Remove every flag or segment rule that references it, then try deleting the segment again.'
    );
  }

  output.error(lines.join('\n'));
  return true;
}

async function resolveSegmentArg(
  client: Client,
  projectId: string
): Promise<string | undefined> {
  if (client.nonInteractive) {
    outputAgentError(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.MISSING_ARGUMENTS,
        message:
          'Please provide a segment slug or ID. Run `vercel flags segments ls` to list segments.',
        next: [
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              'flags segments delete <segment>'
            ),
            when: 'delete a segment by slug or ID',
          },
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              'flags segments ls'
            ),
            when: 'list segments to find the slug or ID',
          },
        ],
      },
      2
    );
    return undefined;
  }

  if (!client.stdin.isTTY || isFlagsJsonOutput(client)) {
    output.error('Please provide a segment slug or ID to delete');
    output.log(
      `Example: ${getCommandName('flags segments delete beta-users')}`
    );
    return undefined;
  }

  output.spinner('Fetching segments...');
  const segments = await getSegments(client, projectId);
  output.stopSpinner();

  if (segments.length === 0) {
    output.log('No feature flag segments found');
    return undefined;
  }

  return client.input.select({
    message: 'Select a segment to delete:',
    choices: segments.map(segment => ({
      name: `${segment.label} (${segment.slug})`,
      value: segment.slug,
    })),
  });
}
