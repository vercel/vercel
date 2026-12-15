import type Client from '../../util/client';
import output from '../../output-manager';
import { remoteText } from '../../util/output/remote-text';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { effectsDigest, requireApproval } from '../../util/approval';
import { deleteSubcommand } from './command';
import { deleteAutomation, handleAutomationsApiError } from './api';
import { printAutomationReceipt } from './format';
import {
  fail,
  parseSubcommand,
  printJson,
  printStdoutIdentifier,
  progress,
  resolveAutomationsTeam,
  step,
} from './shared';
import { readAutomationArg, resolveAutomationOrFail } from './target';

export default async function deleteCommand(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(client, argv, deleteSubcommand.options, [
    'delete',
  ]);
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  const target = readAutomationArg(client, json, args, 'delete');
  if (typeof target === 'number') return target;

  const team = await resolveAutomationsTeam(client, json, ['delete', target]);
  if (typeof team === 'number') return team;

  const existing = await resolveAutomationOrFail(
    client,
    team.teamId,
    json,
    target,
    `delete automation ${target}`
  );
  if (typeof existing === 'number') return existing;

  if (!existing.capabilities.delete.allowed) {
    const cap = existing.capabilities.delete;
    return fail(
      client,
      json,
      {
        reason: AGENT_REASON.OPERATION_NOT_ALLOWED,
        message: `Can't delete automation "${existing.name}".`,
        detail: cap.reason,
        data: {
          ...(cap.reason ? { reason: cap.reason } : {}),
          ...(cap.link ? { link: cap.link } : {}),
        },
      },
      1
    );
  }

  const safeName = remoteText(existing.name);
  const safeId = remoteText(existing.id);

  const approval = await requireApproval(
    client,
    deleteSubcommand.consequence,
    {
      kind: 'delete',
      noun: 'automation',
      label: 'Automation',
      identifier: 'ID',
      target: existing.id,
      team: async () => remoteText(await team.getTeamName()),
      summary: `Delete automation ${safeId} and revoke its standing permissions.`,
      digest: effectsDigest({
        id: existing.id,
        name: existing.name,
        source: existing.source,
        triggers: existing.triggers,
      }),
      effects: [
        `Deletes automation "${safeName}" (${safeId}) and revokes its standing permissions.`,
        'Past run records remain available in history.',
        'This cannot be undone.',
      ],
    },
    flags
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  progress(client, json, `Deleting automation ${safeName}…`);
  try {
    await deleteAutomation(client, team.teamId, existing.id);
  } catch (err) {
    return handleAutomationsApiError(client, json, err, {
      action: `delete automation ${existing.name}`,
      isMutation: true,
      targetId: existing.id,
      resourceKind: 'automation',
      recoveryStep: step(
        client,
        ['list'],
        'List team automations to verify whether it was deleted'
      ),
    });
  }
  output.stopSpinner();

  const nextSteps = [step(client, ['list'], 'List remaining automations')];

  if (json) {
    return printJson(client, {
      automation: { id: existing.id, name: existing.name },
      teamId: team.teamId,
      outcome: 'deleted',
      ...(approval.warnings.length > 0 ? { warnings: approval.warnings } : {}),
      next: nextSteps,
    });
  }

  printAutomationReceipt('Deleted', existing.name, [
    ['Automation ID', existing.id],
  ]);
  printStdoutIdentifier(client, existing.id);
  return 0;
}
