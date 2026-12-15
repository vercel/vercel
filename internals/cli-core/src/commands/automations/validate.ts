import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { remoteText } from '../../util/output/remote-text';
import { AutomationsTelemetryClient } from '../../util/telemetry/commands/automations';
import { validateSubcommand } from './command';
import { handleAutomationsApiError, validateScriptServer } from './api';
import { printAutomationReceipt } from './format';
import {
  fail,
  parseSubcommand,
  printJson,
  progress,
  readTextInput,
  resolveAutomationsTeam,
  step,
  usageError,
} from './shared';

export default async function validateCommand(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(client, argv, validateSubcommand.options, [
    'validate',
  ]);
  if (typeof parsed === 'number') return parsed;
  const { args, json } = parsed;

  if (args.length === 0) {
    return fail(
      client,
      json,
      {
        reason: AGENT_REASON.MISSING_ARGUMENTS,
        message: "Can't validate without a script file path or - for stdin.",
        next: [
          step(
            client,
            ['validate', '<FILE>'],
            'Provide a TypeScript automation script path or - for stdin'
          ),
        ],
      },
      2
    );
  }
  if (args.length > 1) {
    return usageError(
      client,
      json,
      `vercel automations validate takes one script path. Got ${args.length} arguments.`,
      ['validate']
    );
  }

  const fileSource = args[0];
  new AutomationsTelemetryClient({
    opts: { store: client.telemetryEventStore },
  }).trackCliArgumentFile(fileSource);
  let scriptContent: string;
  try {
    scriptContent = await readTextInput(client, fileSource);
  } catch (err) {
    return fail(
      client,
      json,
      {
        reason: AGENT_REASON.FILE_NOT_FOUND,
        message: `Couldn't read script from "${fileSource}": ${err instanceof Error ? err.message : String(err)}`,
      },
      2
    );
  }

  const team = await resolveAutomationsTeam(client, json, [
    'validate',
    fileSource,
  ]);
  if (typeof team === 'number') return team;

  progress(client, json, `Validating ${remoteText(fileSource)}…`);
  let result;
  try {
    result = await validateScriptServer(client, team.teamId, scriptContent);
  } catch (err) {
    return handleAutomationsApiError(client, json, err, {
      action: `validate script ${fileSource}`,
    });
  }
  output.stopSpinner();

  if (!result.valid) {
    const count = result.issues.length;
    const summaryLines = result.issues
      .slice(0, 5)
      .map(issue => {
        const loc = issue.line ? ` (line ${issue.line})` : '';
        return `${remoteText(issue.field)}${loc}: ${remoteText(issue.message)}`;
      })
      .join('\n  ');
    const extra =
      count > 5
        ? `\n  and ${count - 5} more issue${count - 5 === 1 ? '' : 's'}`
        : '';

    return fail(
      client,
      json,
      {
        reason: AGENT_REASON.INVALID_SCRIPT,
        message:
          count > 0
            ? `Script validation failed with ${count} issue${count === 1 ? '' : 's'}.`
            : 'Script validation failed.',
        ...(count > 0 ? { detail: `${summaryLines}${extra}` } : {}),
        data: {
          validation: result,
          issues: result.issues,
          teamId: team.teamId,
        },
      },
      1
    );
  }

  if (json) {
    return printJson(client, {
      validation: result,
      teamId: team.teamId,
    });
  }

  printAutomationReceipt('Valid', result.meta?.name || fileSource, [
    ...(result.meta && result.meta.steps.length > 0
      ? [
          [
            'Steps',
            result.meta.steps.map(s => remoteText(s.id)).join(', '),
          ] as [string, string],
        ]
      : []),
  ]);
  return 0;
}
