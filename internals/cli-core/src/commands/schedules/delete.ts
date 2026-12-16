import type Client from '../../util/client';
import { AGENT_STATUS } from '../../util/agent-output-constants';
import { requireApproval } from '../../util/approval';
import { parseArguments } from '../../util/get-args';
import { withWarnings } from '../../util/renamed-option';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { SchedulesDeleteTelemetryClient } from '../../util/telemetry/commands/schedules/delete';
import output from '../../output-manager';
import { deleteSubcommand } from './command';
import { handleSchedulesApiError } from './errors';
import {
  invalidScheduleArguments,
  parseScheduleOutput,
  resolveSchedulesClient,
  scheduleTrackArgs,
  validateLocalScheduleFlags,
  validateScheduleNameAndNamespace,
} from './shared';

const USAGE = 'schedules delete <name>';

export default async function deleteSchedule(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetry = new SchedulesDeleteTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      argv,
      getFlagsSpecification(deleteSubcommand.options)
    );
  } catch (error) {
    return invalidScheduleArguments(
      client,
      USAGE,
      error instanceof Error ? error.message : String(error)
    );
  }

  const { args, flags } = parsedArgs;
  telemetry.trackCliFlagLocal(flags['--local']);
  const conflict = validateLocalScheduleFlags(client, flags, USAGE);
  if (conflict !== undefined) return conflict;
  telemetry.trackCliArgumentName(args[0]);
  telemetry.trackCliOptionNamespace(flags['--namespace']);
  telemetry.trackCliOptionEnvironment(flags['--environment']);
  telemetry.trackCliOptionGitBranch(flags['--git-branch']);
  telemetry.trackCliOptionUser(flags['--user']);
  telemetry.trackCliOptionConfirmName(flags['--confirm-name']);
  telemetry.trackCliFlagYes(flags['--yes']);
  telemetry.trackCliOptionFormat(flags['--format']);
  telemetry.trackCliFlagJson(flags['--json']);

  const identifier = validateScheduleNameAndNamespace(
    client,
    args,
    flags['--namespace'],
    USAGE
  );
  if (!identifier.valid) return identifier.exitCode;
  const outputMode = parseScheduleOutput(client, USAGE, flags);
  if (!outputMode.valid) return outputMode.exitCode;

  const schedules = await resolveSchedulesClient(client, flags);
  if (typeof schedules === 'number') return schedules;
  const target = flags['--local'] ? 'local schedule' : 'schedule';

  // `--confirm-name` takes the name as it's typed. The preview adds the
  // namespace, so the approval can't be mistaken for one in another namespace.
  const approval = await requireApproval(
    client,
    deleteSubcommand.consequence,
    {
      kind: 'delete',
      noun: target,
      target: identifier.name,
      effects: [
        `Deletes ${target} ${identifier.namespace}/${identifier.name}. It stops running.`,
        'This cannot be undone.',
      ],
    },
    flags,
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

  if (!outputMode.json) output.spinner('Deleting schedule…');
  let deletedScheduleId: string;
  try {
    const deleted = await schedules.delete(identifier);
    deletedScheduleId = deleted.scheduleId;
  } catch (error) {
    output.stopSpinner();
    return handleSchedulesApiError(client, error, {
      action: 'delete',
      local: flags['--local'],
      name: identifier.name,
      namespace: identifier.namespace,
      trackArgs: scheduleTrackArgs(flags),
    });
  }
  output.stopSpinner();

  const message = `Deleted ${target} ${identifier.namespace}/${identifier.name}.`;
  if (outputMode.json) {
    const deleted = {
      name: identifier.name,
      namespace: identifier.namespace,
      scheduleId: deletedScheduleId,
    };
    const result = client.nonInteractive
      ? { status: AGENT_STATUS.OK, deleted, message }
      : { deleted: true, ...deleted };
    client.stdout.write(
      `${JSON.stringify(withWarnings(result, approval.warnings), null, 2)}\n`
    );
  } else {
    output.success(message);
  }
  return 0;
}
