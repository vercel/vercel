import type Client from '../../util/client';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { AutomationsTelemetryClient } from '../../util/telemetry/commands/automations';
import { handleAutomationsApiError, resolveAutomationTarget } from './api';
import { fail, progress, step, usageError } from './shared';
import type { Automation } from './types';
import output from '../../output-manager';

/**
 * Reads the required `<automation>` positional argument (ID or exact name).
 */
export function readAutomationArg(
  client: Client,
  json: boolean,
  args: string[],
  subcommand: string
): string | number {
  if (args.length === 0) {
    return fail(
      client,
      json,
      {
        reason: AGENT_REASON.MISSING_ARGUMENTS,
        message: `Can't ${subcommand} an automation without its ID or name.`,
        next: [
          step(client, ['list'], 'List automations to find an ID or name'),
          step(
            client,
            [subcommand, '<AUTOMATION>'],
            'Run again with the automation ID or name'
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
      `vercel automations ${subcommand} takes one automation ID or name. Got ${args.length} arguments.`,
      [subcommand]
    );
  }
  new AutomationsTelemetryClient({
    opts: { store: client.telemetryEventStore },
  }).trackCliArgumentAutomation(args[0]);
  return args[0];
}

/**
 * Resolves `<automation>` (ID via direct `GET /v1/automations/{id}`, or exact
 * name match) and emits `automation_not_found` or `ambiguous_automation` with
 * `data.matches` on failure.
 */
export async function resolveAutomationOrFail(
  client: Client,
  teamId: string,
  json: boolean,
  target: string,
  action: string,
  opts: { includeScript?: boolean } = {}
): Promise<Automation | number> {
  progress(client, json, `Fetching automation ${target}…`);
  let resolved;
  try {
    resolved = await resolveAutomationTarget(client, teamId, target, opts);
  } catch (err) {
    return handleAutomationsApiError(client, json, err, {
      action,
      targetId: target,
      resourceKind: 'automation',
    });
  }
  output.stopSpinner();

  if (resolved.status === 'not_found') {
    return fail(
      client,
      json,
      {
        reason: AGENT_REASON.AUTOMATION_NOT_FOUND,
        message: `Couldn't find automation "${target}".`,
        next: [step(client, ['list'], 'List team automations')],
      },
      1
    );
  }

  if (resolved.status === 'ambiguous') {
    const matches = resolved.matches.map(m => ({
      id: m.id,
      name: m.name,
      source: m.source,
      status: m.status,
    }));
    const idList = matches.map(m => m.id).join(', ');
    return fail(
      client,
      json,
      {
        reason: AGENT_REASON.AMBIGUOUS_AUTOMATION,
        message: `Multiple automations are named "${target}" (${idList}). Specify an automation ID.`,
        data: { matches },
        next: [step(client, ['list'], 'List automations with their IDs')],
      },
      1
    );
  }

  return resolved.automation;
}
