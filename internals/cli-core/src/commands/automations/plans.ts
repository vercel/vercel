import { randomUUID } from 'node:crypto';
import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { effectsDigest, requireApproval } from '../../util/approval';
import { remoteText } from '../../util/output/remote-text';
import { AutomationsTelemetryClient } from '../../util/telemetry/commands/automations';
import {
  plansApproveSubcommand,
  plansInspectSubcommand,
  plansListSubcommand,
  plansRejectSubcommand,
  plansRevokeSubcommand,
  plansRunSubcommand,
} from './command';
import {
  approvePlan,
  getPlanById,
  handleAutomationsApiError,
  listPlansFiltered,
  rejectPlan,
  revokePlan,
  runPlan,
} from './api';
import { followPlan } from './follow';
import {
  formatPermissionsForReview,
  formatPermissionsLines,
  printAutomationReceipt,
  printPlanDetails,
  printPlansTable,
} from './format';
import {
  emitWarnings,
  fail,
  hasMissingPermissions,
  parseDurationMs,
  parseLimit,
  parseSubcommand,
  printHumanNextSteps,
  printJson,
  printStdoutIdentifier,
  progress,
  resolveAutomationsTeam,
  step,
  usageError,
} from './shared';
import { resolveAutomationOrFail } from './target';
import type { ApprovalStatus } from './types';

const VALID_PLAN_STATUSES = new Set<ApprovalStatus>([
  'pending',
  'approved',
  'rejected',
  'revoked',
]);

function readPlanArg(
  client: Client,
  json: boolean,
  args: string[],
  subcommand: 'inspect' | 'approve' | 'reject' | 'revoke' | 'run'
): string | number {
  if (args.length === 0) {
    return fail(
      client,
      json,
      {
        reason: AGENT_REASON.MISSING_ARGUMENTS,
        message: `Can't ${subcommand} a Plan without its ID.`,
        next: [
          step(client, ['plans', 'list'], 'List proposed Plans'),
          step(
            client,
            ['plans', subcommand, '<PLAN>'],
            'Run again with the Plan ID'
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
      `vercel automations plans ${subcommand} takes one Plan ID. Got ${args.length} arguments.`,
      ['plans', subcommand]
    );
  }
  new AutomationsTelemetryClient({
    opts: { store: client.telemetryEventStore },
  }).trackCliArgumentPlan(args[0]);
  return args[0];
}

export async function plansListCommand(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(client, argv, plansListSubcommand.options, [
    'plans',
    'list',
  ]);
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  if (args.length > 0) {
    return usageError(
      client,
      json,
      'vercel automations plans list takes no positional arguments.',
      ['plans', 'list']
    );
  }

  const rawStatus = flags['--status'];
  if (
    rawStatus !== undefined &&
    !VALID_PLAN_STATUSES.has(rawStatus as ApprovalStatus)
  ) {
    return usageError(
      client,
      json,
      `Invalid --status "${rawStatus}". Use pending, approved, rejected, or revoked.`,
      ['plans', 'list']
    );
  }

  const parsedLimit = parseLimit(client, json, flags['--limit'], [
    'plans',
    'list',
  ]);
  if (typeof parsedLimit === 'number') return parsedLimit;
  const { limit, warnings } = parsedLimit;

  const team = await resolveAutomationsTeam(client, json, ['plans', 'list']);
  if (typeof team === 'number') return team;

  let automationId: string | undefined;
  if (flags['--automation']) {
    const resolved = await resolveAutomationOrFail(
      client,
      team.teamId,
      json,
      flags['--automation'],
      `list Plans for automation ${flags['--automation']}`
    );
    if (typeof resolved === 'number') return resolved;
    automationId = resolved.id;
  }

  progress(client, json, 'Fetching Plans…');
  let page;
  try {
    page = await listPlansFiltered(client, team.teamId, {
      status: rawStatus as ApprovalStatus | undefined,
      automationId,
      runId: flags['--run'],
      limit,
      cursor: flags['--next'],
    });
  } catch (err) {
    return handleAutomationsApiError(client, json, err, {
      action: 'list Plans',
    });
  }
  output.stopSpinner();
  emitWarnings(json, warnings);

  const nextArgs = ['plans', 'list'];
  if (rawStatus) nextArgs.push('--status', rawStatus);
  if (automationId) nextArgs.push('--automation', automationId);
  if (flags['--run']) nextArgs.push('--run', flags['--run']);
  if (flags['--limit'] !== undefined) nextArgs.push('--limit', String(limit));
  if (page.pagination.next) nextArgs.push(`--next=${page.pagination.next}`);

  const nextSteps = page.pagination.next
    ? [step(client, nextArgs, 'Show the next page of Plans')]
    : undefined;

  if (json) {
    return printJson(client, {
      plans: page.items,
      teamId: team.teamId,
      pagination: { next: page.pagination.next },
      ...(warnings.length > 0 ? { warnings } : {}),
      ...(nextSteps ? { next: nextSteps } : {}),
    });
  }

  if (page.items.length === 0) {
    if (!client.stdout.isTTY) {
      printPlansTable(client, []);
    }
    const filtered = Boolean(rawStatus || automationId || flags['--run']);
    const teamName = await team.getTeamName();
    output.print(
      filtered
        ? `  No Plans match these filters in ${remoteText(teamName)}.\n`
        : `  No proposed Plans in ${remoteText(teamName)}.\n`
    );
    return 0;
  }

  printPlansTable(client, page.items);
  if (nextSteps && nextSteps.length > 0) {
    printHumanNextSteps(nextSteps);
  }
  return 0;
}

export async function plansInspectCommand(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(client, argv, plansInspectSubcommand.options, [
    'plans',
    'inspect',
  ]);
  if (typeof parsed === 'number') return parsed;
  const { args, json } = parsed;

  const planId = readPlanArg(client, json, args, 'inspect');
  if (typeof planId === 'number') return planId;

  const team = await resolveAutomationsTeam(client, json, [
    'plans',
    'inspect',
    planId,
  ]);
  if (typeof team === 'number') return team;

  progress(client, json, `Fetching Plan ${planId}…`);
  let plan;
  try {
    plan = await getPlanById(client, team.teamId, planId);
  } catch (err) {
    return handleAutomationsApiError(client, json, err, {
      action: `inspect Plan ${planId}`,
      targetId: planId,
      resourceKind: 'plan',
    });
  }
  output.stopSpinner();

  if (json) {
    return printJson(client, {
      plan,
      teamId: team.teamId,
    });
  }

  printPlanDetails(client, plan);
  return 0;
}

export async function plansApproveCommand(
  client: Client,
  argv: string[],
  opts: { pollIntervalMs?: number } = {}
): Promise<number> {
  const parsed = parseSubcommand(client, argv, plansApproveSubcommand.options, [
    'plans',
    'approve',
  ]);
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  const planId = readPlanArg(client, json, args, 'approve');
  if (typeof planId === 'number') return planId;

  const noRun = Boolean(flags['--no-run']);
  const follow = Boolean(flags['--follow']);
  const rawTimeout = flags['--timeout'];

  if (noRun && (follow || rawTimeout !== undefined)) {
    return usageError(
      client,
      json,
      "Can't use --follow or --timeout with --no-run.",
      ['plans', 'approve']
    );
  }
  if (rawTimeout !== undefined && !follow) {
    return usageError(
      client,
      json,
      '--timeout can only be used with --follow.',
      ['plans', 'approve']
    );
  }
  const duration = parseDurationMs(rawTimeout);
  if (!duration.valid) {
    return usageError(client, json, duration.error, ['plans', 'approve']);
  }

  const team = await resolveAutomationsTeam(client, json, [
    'plans',
    'approve',
    planId,
  ]);
  if (typeof team === 'number') return team;

  progress(client, json, `Fetching Plan ${planId}…`);
  let existing;
  try {
    existing = await getPlanById(client, team.teamId, planId);
  } catch (err) {
    return handleAutomationsApiError(client, json, err, {
      action: `approve Plan ${planId}`,
      targetId: planId,
      resourceKind: 'plan',
    });
  }
  output.stopSpinner();

  const perms = formatPermissionsForReview(existing.requestedPermissions);
  if (!perms.complete) {
    return fail(
      client,
      json,
      {
        reason: AGENT_REASON.API_ERROR,
        message: `Can't approve Plan ${existing.id}. Requested permissions could not be formatted for review.`,
      },
      1
    );
  }
  const permLines = perms.lines;

  const safeId = remoteText(existing.id);
  const safeTitle = remoteText(existing.title);
  const stepLines = existing.steps.map(
    s => `Step ${remoteText(s.id)}: ${remoteText(s.title)}`
  );
  const effects = [
    noRun
      ? `Approves single-use Plan ${safeId} ("${safeTitle}") without starting it.`
      : `Approves single-use Plan ${safeId} ("${safeTitle}") and starts it once fully approved.`,
    ...permLines.map(line => `Permission: ${line}`),
    ...stepLines,
  ];
  const computePlanDigest = (plan: typeof existing) =>
    effectsDigest({
      planId: plan.id,
      title: plan.title,
      requestedPermissions: plan.requestedPermissions,
      steps: plan.steps.map(s => ({ id: s.id, title: s.title })),
      run: !noRun,
    });
  const previewDigest = computePlanDigest(existing);

  const approval = await requireApproval(
    client,
    plansApproveSubcommand.consequence,
    {
      kind: 'change',
      action: noRun ? 'approve' : 'approve and run',
      noun: 'Plan',
      label: 'Plan',
      identifier: 'ID',
      target: safeId,
      team: async () => remoteText(await team.getTeamName()),
      summary: noRun
        ? `Approve single-use Plan ${safeId} without starting it.`
        : `Approve single-use Plan ${safeId} and start it once fully approved.`,
      digest: previewDigest,
      effects,
    },
    flags
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  if (approval.prompted) {
    let refreshed;
    try {
      refreshed = await getPlanById(client, team.teamId, existing.id);
    } catch (err) {
      return handleAutomationsApiError(client, json, err, {
        action: `refresh Plan ${existing.id}`,
        targetId: existing.id,
        resourceKind: 'plan',
      });
    }
    if (computePlanDigest(refreshed) !== previewDigest) {
      return fail(
        client,
        json,
        {
          reason: AGENT_REASON.EFFECTS_CHANGED,
          message: `Plan ${existing.id} changed while waiting for approval. Review it again before approving.`,
          next: [
            step(
              client,
              ['plans', 'inspect', existing.id],
              'Inspect the updated Plan'
            ),
          ],
        },
        1
      );
    }
  }

  const idempotencyKey = randomUUID();
  progress(client, json, `Approving Plan ${safeId}…`);
  let response;
  try {
    response = await approvePlan(
      client,
      team.teamId,
      existing.id,
      { run: !noRun },
      idempotencyKey
    );
  } catch (err) {
    return handleAutomationsApiError(client, json, err, {
      action: `approve Plan ${existing.id}`,
      isMutation: true,
      targetId: existing.id,
      resourceKind: 'plan',
      idempotencyKey,
      recoveryStep: step(
        client,
        ['plans', 'inspect', existing.id],
        'Inspect the Plan status'
      ),
    });
  }
  output.stopSpinner();

  const updated = response.plan;
  const isPartial =
    response.outcome === 'partial' ||
    (updated.approval === 'pending' &&
      hasMissingPermissions(updated.missingPermissions));
  const started =
    !noRun &&
    !isPartial &&
    (response.outcome === 'started' || updated.execution !== 'not_started');

  if (started && follow) {
    return followPlan(client, team.teamId, updated, json, {
      timeoutMs: duration.ms,
      pollIntervalMs: opts.pollIntervalMs,
      emitInitialStart: true,
      startedByMutation: true,
    });
  }

  const outcome =
    response.outcome ??
    (isPartial ? 'partial' : started ? 'started' : 'approved');

  const nextSteps =
    outcome === 'approved'
      ? [
          step(client, ['plans', 'run', updated.id], 'Run the approved Plan'),
          step(client, ['plans', 'inspect', updated.id], 'Inspect the Plan'),
        ]
      : [step(client, ['plans', 'inspect', updated.id], 'Inspect the Plan')];

  if (json) {
    return printJson(client, {
      plan: updated,
      teamId: team.teamId,
      outcome,
      ...(approval.warnings.length > 0 ? { warnings: approval.warnings } : {}),
      next: nextSteps,
    });
  }

  if (outcome === 'partial') {
    printAutomationReceipt(
      'Partial approval',
      updated.id,
      [['Title', updated.title]],
      { gutter: undefined }
    );
    const missing = formatPermissionsLines(updated.missingPermissions);
    if (missing.length > 0) {
      output.print('\n  Remaining permissions needed from another teammate:\n');
      for (const line of missing) {
        output.print(`    ${line}\n`);
      }
    }
  } else if (outcome === 'started') {
    printAutomationReceipt('Started', updated.id, [['Title', updated.title]]);
    printHumanNextSteps([nextSteps[0]]);
  } else {
    printAutomationReceipt('Approved', updated.id, [['Title', updated.title]]);
    printHumanNextSteps([nextSteps[0]]);
  }

  printStdoutIdentifier(client, updated.id);
  return 0;
}

export async function plansRejectCommand(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(client, argv, plansRejectSubcommand.options, [
    'plans',
    'reject',
  ]);
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  const planId = readPlanArg(client, json, args, 'reject');
  if (typeof planId === 'number') return planId;

  const team = await resolveAutomationsTeam(client, json, [
    'plans',
    'reject',
    planId,
  ]);
  if (typeof team === 'number') return team;

  progress(client, json, `Rejecting Plan ${planId}…`);
  let response;
  try {
    response = await rejectPlan(client, team.teamId, planId, {
      ...(flags['--message'] !== undefined
        ? { message: flags['--message'] }
        : {}),
    });
  } catch (err) {
    return handleAutomationsApiError(client, json, err, {
      action: `reject Plan ${planId}`,
      isMutation: true,
      targetId: planId,
      resourceKind: 'plan',
      recoveryStep: step(
        client,
        ['plans', 'inspect', planId],
        'Inspect the Plan status'
      ),
    });
  }
  output.stopSpinner();

  const outcome = response.outcome ?? 'rejected';
  const nextSteps = [
    step(client, ['plans', 'inspect', response.plan.id], 'Inspect the Plan'),
  ];

  if (json) {
    return printJson(client, {
      plan: response.plan,
      teamId: team.teamId,
      outcome,
      next: nextSteps,
    });
  }

  printAutomationReceipt('Rejected', response.plan.id, [
    ['Title', response.plan.title],
  ]);
  printStdoutIdentifier(client, response.plan.id);
  return 0;
}

export async function plansRevokeCommand(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(client, argv, plansRevokeSubcommand.options, [
    'plans',
    'revoke',
  ]);
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  const planId = readPlanArg(client, json, args, 'revoke');
  if (typeof planId === 'number') return planId;

  const team = await resolveAutomationsTeam(client, json, [
    'plans',
    'revoke',
    planId,
  ]);
  if (typeof team === 'number') return team;

  progress(client, json, `Fetching Plan ${planId}…`);
  let existing;
  try {
    existing = await getPlanById(client, team.teamId, planId);
  } catch (err) {
    return handleAutomationsApiError(client, json, err, {
      action: `revoke Plan ${planId}`,
      targetId: planId,
      resourceKind: 'plan',
    });
  }
  output.stopSpinner();

  const safeId = remoteText(existing.id);
  const safeTitle = remoteText(existing.title);

  const approval = await requireApproval(
    client,
    plansRevokeSubcommand.consequence,
    {
      kind: 'revoke',
      noun: 'Plan',
      label: 'Plan',
      identifier: 'ID',
      target: safeId,
      team: async () => remoteText(await team.getTeamName()),
      summary: `Revoke approval for Plan ${safeId}.`,
      digest: effectsDigest({
        planId: existing.id,
        approval: existing.approval,
        execution: existing.execution,
      }),
      effects: [
        `Revokes approval for Plan ${safeId} ("${safeTitle}").`,
        'It will not be able to run.',
      ],
    },
    flags
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  progress(client, json, `Revoking Plan ${safeId}…`);
  let response;
  try {
    response = await revokePlan(client, team.teamId, existing.id);
  } catch (err) {
    return handleAutomationsApiError(client, json, err, {
      action: `revoke Plan ${existing.id}`,
      isMutation: true,
      targetId: existing.id,
      resourceKind: 'plan',
      recoveryStep: step(
        client,
        ['plans', 'inspect', existing.id],
        'Inspect the Plan status'
      ),
    });
  }
  output.stopSpinner();

  const outcome = response.outcome ?? 'revoked';
  const nextSteps = [
    step(client, ['plans', 'inspect', response.plan.id], 'Inspect the Plan'),
  ];

  if (json) {
    return printJson(client, {
      plan: response.plan,
      teamId: team.teamId,
      outcome,
      ...(approval.warnings.length > 0 ? { warnings: approval.warnings } : {}),
      next: nextSteps,
    });
  }

  printAutomationReceipt('Revoked', response.plan.id, [
    ['Title', response.plan.title],
  ]);
  printStdoutIdentifier(client, response.plan.id);
  return 0;
}

export async function plansRunCommand(
  client: Client,
  argv: string[],
  opts: { pollIntervalMs?: number } = {}
): Promise<number> {
  const parsed = parseSubcommand(client, argv, plansRunSubcommand.options, [
    'plans',
    'run',
  ]);
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  const planId = readPlanArg(client, json, args, 'run');
  if (typeof planId === 'number') return planId;

  const follow = Boolean(flags['--follow']);
  const rawTimeout = flags['--timeout'];
  if (rawTimeout !== undefined && !follow) {
    return usageError(
      client,
      json,
      '--timeout can only be used with --follow.',
      ['plans', 'run']
    );
  }
  const duration = parseDurationMs(rawTimeout);
  if (!duration.valid) {
    return usageError(client, json, duration.error, ['plans', 'run']);
  }

  const team = await resolveAutomationsTeam(client, json, [
    'plans',
    'run',
    planId,
  ]);
  if (typeof team === 'number') return team;

  const idempotencyKey = randomUUID();
  progress(client, json, `Starting Plan ${planId}…`);
  let response;
  try {
    response = await runPlan(client, team.teamId, planId, idempotencyKey);
  } catch (err) {
    return handleAutomationsApiError(client, json, err, {
      action: `run Plan ${planId}`,
      isMutation: true,
      targetId: planId,
      resourceKind: 'plan',
      idempotencyKey,
      recoveryStep: step(
        client,
        ['plans', 'inspect', planId],
        'Inspect the Plan execution status'
      ),
    });
  }
  output.stopSpinner();

  if (follow) {
    return followPlan(client, team.teamId, response.plan, json, {
      timeoutMs: duration.ms,
      pollIntervalMs: opts.pollIntervalMs,
      emitInitialStart: true,
      startedByMutation: true,
    });
  }

  const inspectStep = step(
    client,
    ['plans', 'inspect', response.plan.id],
    'Inspect the Plan progress'
  );

  if (json) {
    return printJson(client, {
      plan: response.plan,
      teamId: team.teamId,
      outcome: response.outcome ?? 'started',
      next: [inspectStep],
    });
  }

  printAutomationReceipt('Started', response.plan.id, [
    ['Title', response.plan.title],
  ]);
  printHumanNextSteps([inspectStep]);
  printStdoutIdentifier(client, response.plan.id);
  return 0;
}
