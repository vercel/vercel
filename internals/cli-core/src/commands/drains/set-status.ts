import type Client from '../../util/client';
import output from '../../output-manager';
import { requireApproval } from '../../util/approval';
import { canPrompt } from '../../util/can-prompt';
import { type Drain, getDrain, updateDrain } from '../../util/drains/api';
import { getContextName } from '../../util/get-scope';
import { startJsonOutput } from '../../util/json-output';
import { remoteText } from '../../util/output/remote-text';
import {
  type DeprecatedOptionWarning,
  withWarnings,
} from '../../util/renamed-option';
import { pauseSubcommand, resumeSubcommand } from './command';
import { printReceipt } from './format';
import {
  handleApiError,
  inspectNext,
  parseSubcommand,
  printJson,
  printStdoutIdentifier,
  progress,
  readDrainId,
  redactDrain,
  reportsJsonErrors,
} from './shared';

export function pause(client: Client, argv: string[]): Promise<number> {
  return setStatus(client, argv, 'pause');
}

export function resume(client: Client, argv: string[]): Promise<number> {
  return setStatus(client, argv, 'resume');
}

async function setStatus(
  client: Client,
  argv: string[],
  verb: 'pause' | 'resume'
): Promise<number> {
  const command = verb === 'pause' ? pauseSubcommand : resumeSubcommand;
  const path = `drains ${verb}`;
  const parsed = parseSubcommand(client, argv, command.options, path);
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  const id = readDrainId(client, json, args, path, verb);
  if (typeof id === 'number') return id;

  progress(client, json, 'Fetching drain…');
  let current: Drain;
  try {
    current = await getDrain(client, id);
  } catch (err) {
    return handleApiError(client, json, err, {
      action: `${verb} drain ${id}`,
      drainId: id,
    });
  }
  output.stopSpinner();

  const paused = current.status === 'disabled';
  const unchanged = verb === 'pause' ? paused : current.status === 'enabled';
  if (unchanged) {
    if (json) {
      return printJson(client, {
        drain: redactDrain(current),
        outcome: 'unchanged',
      });
    }
    output.print(
      `  Drain ${remoteText(current.name)} is already ${verb === 'pause' ? 'paused' : 'running'}.\n`
    );
    printStdoutIdentifier(client, current.id);
    return 0;
  }

  let warnings: DeprecatedOptionWarning[] = [];
  if (verb === 'pause') {
    // Drains report a stopped run as one JSON line on stderr whenever they
    // report JSON errors, and `--json` never prompts. The approval does the
    // same in JSON mode, like `drains delete`.
    if (json) {
      startJsonOutput(client);
    } else if (reportsJsonErrors(client, json)) {
      client.jsonMode = { errorWritten: false };
    }
    const approval = await requireApproval(
      client,
      pauseSubcommand.consequence,
      {
        kind: 'change',
        action: 'pause sending data',
        noun: 'drain',
        identifier: 'ID',
        target: current.id,
        team: () => getContextName(client, { allowOwnerLookupFallback: true }),
        effects: [
          `Pauses drain ${remoteText(current.name)}.`,
          "Data generated while it's paused won't be sent and can't be recovered.",
        ],
      },
      flags,
      {
        // What people and scripts got before: `confirmation_required` with
        // exit 1 when they can't prompt, and exit 130 when they answer no.
        legacy: {
          stopExitCode: 1,
          stopStatus: 'action_required',
          declineExitCode: 130,
        },
        // People were asked only when the run could prompt by the drains
        // rule, which also rules out redirected stderr and CI.
        canPrompt: !json && canPrompt(client),
      }
    );
    if (!approval.approved) {
      return approval.exitCode;
    }
    warnings = approval.warnings;
  }

  progress(
    client,
    json,
    verb === 'pause' ? 'Pausing drain…' : 'Resuming drain…'
  );
  let drain;
  try {
    drain = await updateDrain(client, id, {
      status: verb === 'pause' ? 'disabled' : 'enabled',
    });
  } catch (err) {
    return handleApiError(client, json, err, {
      action: `${verb} drain ${id}`,
      drainId: id,
    });
  }
  output.stopSpinner();

  const outcome = verb === 'pause' ? 'paused' : 'resumed';
  if (json) {
    return printJson(
      client,
      withWarnings(
        {
          drain: redactDrain(drain),
          outcome,
          next: inspectNext(client, drain.id),
        },
        warnings
      )
    );
  }
  printReceipt(verb === 'pause' ? 'Paused' : 'Resumed', drain, {
    details: false,
  });
  printStdoutIdentifier(client, drain.id);
  return 0;
}
