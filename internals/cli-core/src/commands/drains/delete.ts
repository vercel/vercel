import type Client from '../../util/client';
import output from '../../output-manager';
import { requireApproval } from '../../util/approval';
import { type Drain, deleteDrain, getDrain } from '../../util/drains/api';
import { getContextName } from '../../util/get-scope';
import { startJsonOutput } from '../../util/json-output';
import { remoteText } from '../../util/output/remote-text';
import { withWarnings } from '../../util/renamed-option';
import { deleteSubcommand } from './command';
import { describeDelivery } from './delivery';
import { printReceipt } from './format';
import {
  drainsCommand,
  handleApiError,
  parseSubcommand,
  printJson,
  printStdoutIdentifier,
  progress,
  readDrainId,
  reportsJsonErrors,
} from './shared';

const PATH = 'drains delete';

export default async function deleteCommand(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(client, argv, deleteSubcommand.options, PATH);
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  const id = readDrainId(client, json, args, PATH, 'delete');
  if (typeof id === 'number') return id;

  progress(client, json, 'Fetching drain…');
  let drain: Drain;
  try {
    drain = await getDrain(client, id);
  } catch (err) {
    return handleApiError(client, json, err, {
      action: `delete drain ${id}`,
      drainId: id,
    });
  }
  output.stopSpinner();

  // Drains report a stopped run as one JSON line on stderr whenever they
  // report JSON errors, and `--json` never prompts. The approval does the
  // same in JSON mode.
  if (json) {
    startJsonOutput(client);
  } else if (reportsJsonErrors(client, json)) {
    client.jsonMode = { errorWritten: false };
  }

  // A drain ID says nothing about where its data goes, so the preview names
  // the drain and its endpoint.
  const approval = await requireApproval(
    client,
    deleteSubcommand.consequence,
    {
      kind: 'delete',
      noun: 'drain',
      identifier: 'ID',
      target: drain.id,
      team: () => getContextName(client, { allowOwnerLookupFallback: true }),
      effects: [
        `Deletes drain ${remoteText(drain.name)}.`,
        `Stops sending data to ${remoteText(describeDelivery(drain).endpoint ?? 'its endpoint')}.`,
        'This cannot be undone.',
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
    }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  progress(client, json, 'Deleting drain…');
  try {
    await deleteDrain(client, id);
  } catch (err) {
    return handleApiError(client, json, err, {
      action: `delete drain ${id}`,
      drainId: id,
    });
  }
  output.stopSpinner();

  if (json) {
    return printJson(
      client,
      withWarnings(
        {
          drain: { id: drain.id, name: drain.name },
          outcome: 'deleted',
          next: [
            {
              command: drainsCommand(client, 'list'),
              when: 'List the remaining drains',
            },
          ],
        },
        approval.warnings
      )
    );
  }
  printReceipt('Deleted', drain, { details: false });
  printStdoutIdentifier(client, drain.id);
  return 0;
}
