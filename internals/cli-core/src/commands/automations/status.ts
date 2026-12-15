import type Client from '../../util/client';
import output from '../../output-manager';
import { remoteText } from '../../util/output/remote-text';
import { AGENT_REASON } from '../../util/agent-output-constants';
import type { JsonWarning } from '../../util/json-output';
import { disableSubcommand, enableSubcommand } from './command';
import { handleAutomationsApiError, updateAutomation } from './api';
import { printAutomationReceipt } from './format';
import {
  emitWarnings,
  fail,
  parseSubcommand,
  printHumanNextSteps,
  printJson,
  printStdoutIdentifier,
  progress,
  resolveAutomationsTeam,
  step,
} from './shared';
import { readAutomationArg, resolveAutomationOrFail } from './target';
import type { AutomationStatus } from './types';

export default async function setStatusCommand(
  client: Client,
  argv: string[],
  targetStatus: AutomationStatus
): Promise<number> {
  const verb = targetStatus === 'enabled' ? 'enable' : 'disable';
  const spec =
    targetStatus === 'enabled' ? enableSubcommand : disableSubcommand;

  const parsed = parseSubcommand(client, argv, spec.options, [verb]);
  if (typeof parsed === 'number') return parsed;
  const { args, json } = parsed;

  const target = readAutomationArg(client, json, args, verb);
  if (typeof target === 'number') return target;

  const team = await resolveAutomationsTeam(client, json, [verb, target]);
  if (typeof team === 'number') return team;

  const existing = await resolveAutomationOrFail(
    client,
    team.teamId,
    json,
    target,
    `${verb} automation ${target}`
  );
  if (typeof existing === 'number') return existing;

  if (!existing.capabilities.setStatus.allowed) {
    const cap = existing.capabilities.setStatus;
    return fail(
      client,
      json,
      {
        reason: AGENT_REASON.OPERATION_NOT_ALLOWED,
        message: `Can't ${verb} automation "${existing.name}".`,
        detail: cap.reason,
        data: {
          ...(cap.reason ? { reason: cap.reason } : {}),
          ...(cap.link ? { link: cap.link } : {}),
        },
      },
      1
    );
  }

  const warnings: JsonWarning[] = [];
  let resultAutomation = existing;
  let outcome: 'enabled' | 'disabled' | 'unchanged';

  if (existing.status === targetStatus) {
    outcome = 'unchanged';
  } else {
    progress(
      client,
      json,
      `${targetStatus === 'enabled' ? 'Enabling' : 'Disabling'} automation ${remoteText(existing.name)}…`
    );
    try {
      resultAutomation = await updateAutomation(
        client,
        team.teamId,
        existing.id,
        { status: targetStatus }
      );
    } catch (err) {
      return handleAutomationsApiError(client, json, err, {
        action: `${verb} automation ${existing.name}`,
        isMutation: true,
        targetId: existing.id,
        resourceKind: 'automation',
        recoveryStep: step(
          client,
          ['inspect', existing.id],
          'Inspect the automation to check its current status'
        ),
      });
    }
    output.stopSpinner();
    outcome = targetStatus;
  }

  if (
    targetStatus === 'enabled' &&
    resultAutomation.planTemplate.approval !== 'approved'
  ) {
    warnings.push({
      reason: AGENT_REASON.PLAN_APPROVAL_PENDING,
      message: `Automation "${remoteText(resultAutomation.name)}" has ${resultAutomation.planTemplate.approval} permissions. Enabling never approves permissions; triggers will fail until approved.`,
    });
  }

  emitWarnings(json, warnings);

  const nextSteps = [
    ...(targetStatus === 'enabled' &&
    resultAutomation.planTemplate.approval !== 'approved'
      ? [
          step(
            client,
            ['approve', resultAutomation.id],
            'Approve standing permissions for future runs'
          ),
        ]
      : []),
    step(client, ['inspect', resultAutomation.id], 'Inspect the automation'),
  ];

  if (json) {
    return printJson(client, {
      automation: resultAutomation,
      teamId: team.teamId,
      outcome,
      ...(warnings.length > 0 ? { warnings } : {}),
      next: nextSteps,
    });
  }

  if (outcome === 'unchanged') {
    output.print(
      `  Automation ${remoteText(resultAutomation.name)} is already ${targetStatus}.\n`
    );
  } else if (targetStatus === 'enabled') {
    printAutomationReceipt('Enabled', resultAutomation.name, [
      ['Automation ID', resultAutomation.id],
    ]);
    if (resultAutomation.planTemplate.approval !== 'approved') {
      printHumanNextSteps([nextSteps[0]]);
    }
  } else {
    printAutomationReceipt('Disabled', resultAutomation.name, [
      ['Automation ID', resultAutomation.id],
    ]);
    output.print('  In-flight runs will finish.\n');
  }

  printStdoutIdentifier(client, resultAutomation.id);
  return 0;
}
