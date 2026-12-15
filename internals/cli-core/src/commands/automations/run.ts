import { randomUUID } from 'node:crypto';
import type Client from '../../util/client';
import output from '../../output-manager';
import { remoteText } from '../../util/output/remote-text';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { runSubcommand } from './command';
import { handleAutomationsApiError, triggerManualRun } from './api';
import { followRun } from './follow';
import { printAutomationReceipt } from './format';
import {
  fail,
  parseDurationMs,
  parseSubcommand,
  printHumanNextSteps,
  printJson,
  printStdoutIdentifier,
  progress,
  readJsonObjectInput,
  resolveAutomationsTeam,
  step,
  usageError,
} from './shared';
import { readAutomationArg, resolveAutomationOrFail } from './target';

export default async function runCommand(
  client: Client,
  argv: string[],
  opts: { pollIntervalMs?: number } = {}
): Promise<number> {
  const parsed = parseSubcommand(client, argv, runSubcommand.options, ['run']);
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  const target = readAutomationArg(client, json, args, 'run');
  if (typeof target === 'number') return target;

  const follow = Boolean(flags['--follow']);
  const rawTimeout = flags['--timeout'];
  if (rawTimeout !== undefined && !follow) {
    return usageError(
      client,
      json,
      '--timeout can only be used with --follow.',
      ['run']
    );
  }
  const duration = parseDurationMs(rawTimeout);
  if (!duration.valid) {
    return usageError(client, json, duration.error, ['run']);
  }

  let inputPayload: Record<string, unknown> | undefined;
  const inputSource = flags['--input'];
  if (inputSource !== undefined) {
    const readResult = await readJsonObjectInput(client, inputSource, 'Input');
    if (!readResult.ok) {
      return fail(
        client,
        json,
        {
          reason: AGENT_REASON.INVALID_INPUT,
          message: readResult.message,
        },
        2
      );
    }
    inputPayload = readResult.value;
  }

  const team = await resolveAutomationsTeam(client, json, ['run', target]);
  if (typeof team === 'number') return team;

  const automation = await resolveAutomationOrFail(
    client,
    team.teamId,
    json,
    target,
    `run automation ${target}`
  );
  if (typeof automation === 'number') return automation;

  if (!automation.capabilities.runManually.allowed) {
    const cap = automation.capabilities.runManually;
    return fail(
      client,
      json,
      {
        reason: AGENT_REASON.OPERATION_NOT_ALLOWED,
        message: `Can't run automation "${automation.name}" manually.`,
        detail: cap.reason,
        data: {
          ...(cap.reason ? { reason: cap.reason } : {}),
          ...(cap.link ? { link: cap.link } : {}),
        },
      },
      1
    );
  }

  const idempotencyKey = randomUUID();
  progress(
    client,
    json,
    `Starting manual run for ${remoteText(automation.name)}…`
  );
  let run;
  try {
    run = await triggerManualRun(
      client,
      team.teamId,
      automation.id,
      { ...(inputPayload !== undefined ? { input: inputPayload } : {}) },
      idempotencyKey
    );
  } catch (err) {
    return handleAutomationsApiError(client, json, err, {
      action: `start manual run for automation ${automation.name}`,
      isMutation: true,
      targetId: automation.id,
      resourceKind: 'automation',
      idempotencyKey,
      recoveryStep: step(
        client,
        ['runs', 'list', '--automation', automation.id],
        'List recent runs for this automation'
      ),
    });
  }
  output.stopSpinner();

  if (follow) {
    return followRun(client, team.teamId, run, json, {
      timeoutMs: duration.ms,
      pollIntervalMs: opts.pollIntervalMs,
      emitInitialStart: true,
      startedByMutation: true,
    });
  }

  const inspectStep = step(
    client,
    ['runs', 'inspect', run.id],
    'Inspect run progress and steps'
  );

  if (json) {
    return printJson(client, {
      run,
      teamId: team.teamId,
      outcome: 'started',
      next: [inspectStep],
    });
  }

  printAutomationReceipt('Started', run.id, [
    ['Automation', `${remoteText(automation.name)} (${automation.id})`],
  ]);
  printHumanNextSteps([inspectStep]);
  printStdoutIdentifier(client, run.id);
  return 0;
}
