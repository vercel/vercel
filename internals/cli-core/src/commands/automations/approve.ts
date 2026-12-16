import { randomUUID } from 'node:crypto';
import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { remoteText } from '../../util/output/remote-text';
import { effectsDigest, requireApproval } from '../../util/approval';
import { approveSubcommand, revokeSubcommand } from './command';
import {
  approveAutomationTemplate,
  handleAutomationsApiError,
  revokeAutomationTemplate,
} from './api';
import {
  formatPermissionsForReview,
  formatPermissionsLines,
  printAutomationReceipt,
} from './format';
import {
  fail,
  hasMissingPermissions,
  parseSubcommand,
  printJson,
  printStdoutIdentifier,
  progress,
  resolveAutomationsTeam,
  step,
} from './shared';
import { readAutomationArg, resolveAutomationOrFail } from './target';

export async function approveAutomationCommand(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(client, argv, approveSubcommand.options, [
    'approve',
  ]);
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  const target = readAutomationArg(client, json, args, 'approve');
  if (typeof target === 'number') return target;

  const team = await resolveAutomationsTeam(client, json, ['approve', target]);
  if (typeof team === 'number') return team;

  const existing = await resolveAutomationOrFail(
    client,
    team.teamId,
    json,
    target,
    `approve automation ${target}`
  );
  if (typeof existing === 'number') return existing;

  if (!existing.planTemplate.id || !existing.planTemplate.scriptDigest) {
    return fail(
      client,
      json,
      {
        reason: AGENT_REASON.API_ERROR,
        message: `Can't approve automation "${existing.name}". The API response is missing the permission template ID or script digest.`,
      },
      1
    );
  }

  const perms = formatPermissionsForReview(
    existing.planTemplate.requestedPermissions
  );
  if (!perms.complete) {
    return fail(
      client,
      json,
      {
        reason: AGENT_REASON.API_ERROR,
        message: `Can't approve automation "${existing.name}". Requested permissions could not be formatted for review.`,
      },
      1
    );
  }
  const permLines = perms.lines;

  const safeName = remoteText(existing.name);
  const safeId = remoteText(existing.id);
  const stepLines = existing.planTemplate.steps.map(
    s => `Step ${remoteText(s.id)}: ${remoteText(s.title)}`
  );
  const effects = [
    `Approves standing permissions for future runs of automation "${safeName}" (${safeId}).`,
    ...permLines.map(line => `Permission: ${line}`),
    ...stepLines,
    'Approving standing permissions never starts a run immediately.',
  ];

  const approval = await requireApproval(
    client,
    approveSubcommand.consequence,
    {
      kind: 'change',
      action: 'approve standing permissions',
      noun: 'automation',
      label: 'Automation',
      identifier: 'ID',
      target: existing.id,
      team: async () => remoteText(await team.getTeamName()),
      summary: `Approve standing permissions for automation ${safeId}.`,
      digest: effectsDigest({
        automationId: existing.id,
        planTemplateId: existing.planTemplate.id,
        scriptDigest: existing.planTemplate.scriptDigest,
        requestedPermissions: existing.planTemplate.requestedPermissions,
        steps: existing.planTemplate.steps,
      }),
      effects,
    },
    flags
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  const idempotencyKey = randomUUID();
  progress(client, json, `Approving permissions for ${safeName}…`);
  let response;
  try {
    response = await approveAutomationTemplate(
      client,
      team.teamId,
      existing.id,
      {
        planTemplateId: existing.planTemplate.id,
        scriptDigest: existing.planTemplate.scriptDigest,
      },
      idempotencyKey
    );
  } catch (err) {
    return handleAutomationsApiError(client, json, err, {
      action: `approve standing permissions for automation ${existing.name}`,
      isMutation: true,
      targetId: existing.id,
      resourceKind: 'automation',
      idempotencyKey,
      recoveryStep: step(
        client,
        ['inspect', existing.id],
        'Inspect the automation approval status'
      ),
    });
  }
  output.stopSpinner();

  const updated = response.automation;
  const isPartial =
    response.outcome === 'partial' ||
    (updated.planTemplate.approval === 'pending' &&
      hasMissingPermissions(updated.planTemplate.missingPermissions));
  const outcome =
    response.outcome ??
    (isPartial
      ? 'partial'
      : updated.planTemplate.approval === 'approved'
        ? 'approved'
        : 'unchanged');

  const nextSteps = [
    step(client, ['inspect', updated.id], 'Inspect the automation'),
  ];

  if (json) {
    return printJson(client, {
      automation: updated,
      teamId: team.teamId,
      outcome,
      ...(approval.warnings.length > 0 ? { warnings: approval.warnings } : {}),
      next: nextSteps,
    });
  }

  if (outcome === 'partial') {
    printAutomationReceipt(
      'Partial approval',
      updated.name,
      [['Automation ID', updated.id]],
      { gutter: undefined }
    );
    const missing = formatPermissionsLines(
      updated.planTemplate.missingPermissions
    );
    if (missing.length > 0) {
      output.print('\n  Remaining permissions needed from another teammate:\n');
      for (const line of missing) {
        output.print(`    ${line}\n`);
      }
    }
  } else if (outcome === 'unchanged') {
    output.print(
      `  Standing permissions for automation ${remoteText(updated.name)} (${remoteText(updated.id)}) are unchanged.\n`
    );
  } else {
    printAutomationReceipt('Approved', updated.name, [
      ['Automation ID', updated.id],
    ]);
  }
  printStdoutIdentifier(client, updated.id);
  return 0;
}

export async function revokeAutomationCommand(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(client, argv, revokeSubcommand.options, [
    'revoke',
  ]);
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  const target = readAutomationArg(client, json, args, 'revoke');
  if (typeof target === 'number') return target;

  const team = await resolveAutomationsTeam(client, json, ['revoke', target]);
  if (typeof team === 'number') return team;

  const existing = await resolveAutomationOrFail(
    client,
    team.teamId,
    json,
    target,
    `revoke permissions for automation ${target}`
  );
  if (typeof existing === 'number') return existing;

  const safeName = remoteText(existing.name);
  const safeId = remoteText(existing.id);

  const approval = await requireApproval(
    client,
    revokeSubcommand.consequence,
    {
      kind: 'revoke',
      noun: 'automation',
      label: 'Automation',
      identifier: 'ID',
      target: existing.id,
      team: async () => remoteText(await team.getTeamName()),
      summary: `Revoke standing permissions for automation ${safeId}.`,
      digest: effectsDigest({
        automationId: existing.id,
        planTemplateId: existing.planTemplate.id,
        approval: existing.planTemplate.approval,
      }),
      effects: [
        `Revokes standing permissions for automation "${safeName}" (${safeId}).`,
        'Future event, schedule, and manual triggers will fail until permissions are re-approved.',
        'In-flight runs will finish.',
      ],
    },
    flags
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  progress(client, json, `Revoking permissions for ${safeName}…`);
  let response;
  try {
    response = await revokeAutomationTemplate(
      client,
      team.teamId,
      existing.id,
      {
        ...(existing.planTemplate.id
          ? { planTemplateId: existing.planTemplate.id }
          : {}),
      }
    );
  } catch (err) {
    return handleAutomationsApiError(client, json, err, {
      action: `revoke standing permissions for automation ${existing.name}`,
      isMutation: true,
      targetId: existing.id,
      resourceKind: 'automation',
      recoveryStep: step(
        client,
        ['inspect', existing.id],
        'Inspect the automation approval status'
      ),
    });
  }
  output.stopSpinner();

  const updated = response.automation;
  const outcome = response.outcome ?? 'revoked';
  const nextSteps = [
    step(client, ['inspect', updated.id], 'Inspect the automation'),
  ];

  if (json) {
    return printJson(client, {
      automation: updated,
      teamId: team.teamId,
      outcome,
      ...(approval.warnings.length > 0 ? { warnings: approval.warnings } : {}),
      next: nextSteps,
    });
  }

  printAutomationReceipt('Revoked', updated.name, [
    ['Automation ID', updated.id],
  ]);
  printStdoutIdentifier(client, updated.id);
  return 0;
}
