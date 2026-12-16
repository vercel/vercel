import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { remoteText } from '../../util/output/remote-text';
import { AutomationsTelemetryClient } from '../../util/telemetry/commands/automations';
import { parseTimeFlag } from '../../util/time-utils';
import {
  runsCancelSubcommand,
  runsInspectSubcommand,
  runsListSubcommand,
} from './command';
import {
  cancelRun,
  getRunById,
  handleAutomationsApiError,
  listRunsFiltered,
} from './api';
import { followRun } from './follow';
import {
  printAutomationReceipt,
  printRunDetails,
  printRunsTable,
} from './format';
import {
  emitWarnings,
  fail,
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
import type { RunStatus, TriggerType } from './types';

const VALID_RUN_STATUSES = new Set<RunStatus>([
  'running',
  'completed',
  'failed',
  'cancelled',
]);
const VALID_TRIGGERS = new Set<TriggerType>(['event', 'cron', 'manual']);

function readRunArg(
  client: Client,
  json: boolean,
  args: string[],
  subcommand: 'inspect' | 'cancel'
): string | number {
  if (args.length === 0) {
    return fail(
      client,
      json,
      {
        reason: AGENT_REASON.MISSING_ARGUMENTS,
        message: `Can't ${subcommand} an automation run without its ID.`,
        next: [
          step(client, ['runs', 'list'], 'List recent automation runs'),
          step(
            client,
            ['runs', subcommand, '<RUN>'],
            'Run again with the automation run ID'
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
      `vercel automations runs ${subcommand} takes one run ID. Got ${args.length} arguments.`,
      ['runs', subcommand]
    );
  }
  new AutomationsTelemetryClient({
    opts: { store: client.telemetryEventStore },
  }).trackCliArgumentRun(args[0]);
  return args[0];
}

export async function runsListCommand(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(client, argv, runsListSubcommand.options, [
    'runs',
    'list',
  ]);
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  if (args.length > 0) {
    return usageError(
      client,
      json,
      'vercel automations runs list takes no positional arguments.',
      ['runs', 'list']
    );
  }

  const rawStatus = flags['--status'];
  if (
    rawStatus !== undefined &&
    !VALID_RUN_STATUSES.has(rawStatus as RunStatus)
  ) {
    return usageError(
      client,
      json,
      `Invalid --status "${rawStatus}". Use running, completed, failed, or cancelled.`,
      ['runs', 'list']
    );
  }

  const rawTrigger = flags['--trigger'];
  if (
    rawTrigger !== undefined &&
    !VALID_TRIGGERS.has(rawTrigger as TriggerType)
  ) {
    return usageError(
      client,
      json,
      `Invalid --trigger "${rawTrigger}". Use event, cron, or manual.`,
      ['runs', 'list']
    );
  }

  let sinceDate: Date | undefined;
  let untilDate: Date | undefined;
  if (flags['--since'] !== undefined) {
    try {
      sinceDate = parseTimeFlag(flags['--since']);
    } catch (err) {
      return usageError(
        client,
        json,
        err instanceof Error ? err.message : String(err),
        ['runs', 'list']
      );
    }
  }
  if (flags['--until'] !== undefined) {
    try {
      untilDate = parseTimeFlag(flags['--until']);
    } catch (err) {
      return usageError(
        client,
        json,
        err instanceof Error ? err.message : String(err),
        ['runs', 'list']
      );
    }
  }
  if (sinceDate && untilDate && sinceDate.getTime() > untilDate.getTime()) {
    return usageError(client, json, '--since must be earlier than --until.', [
      'runs',
      'list',
    ]);
  }

  const parsedLimit = parseLimit(client, json, flags['--limit'], [
    'runs',
    'list',
  ]);
  if (typeof parsedLimit === 'number') return parsedLimit;
  const { limit, warnings } = parsedLimit;

  const team = await resolveAutomationsTeam(client, json, ['runs', 'list']);
  if (typeof team === 'number') return team;

  let automationId: string | undefined;
  if (flags['--automation']) {
    const resolved = await resolveAutomationOrFail(
      client,
      team.teamId,
      json,
      flags['--automation'],
      `list runs for automation ${flags['--automation']}`
    );
    if (typeof resolved === 'number') return resolved;
    automationId = resolved.id;
  }

  progress(client, json, 'Fetching automation runs…');
  let page;
  try {
    page = await listRunsFiltered(client, team.teamId, {
      automationId,
      status: rawStatus as RunStatus | undefined,
      trigger: rawTrigger as TriggerType | undefined,
      since: sinceDate,
      until: untilDate,
      limit,
      cursor: flags['--next'],
    });
  } catch (err) {
    return handleAutomationsApiError(client, json, err, {
      action: 'list automation runs',
    });
  }
  output.stopSpinner();
  emitWarnings(json, warnings);

  const nextArgs = ['runs', 'list'];
  if (automationId) nextArgs.push('--automation', automationId);
  if (rawStatus) nextArgs.push('--status', rawStatus);
  if (rawTrigger) nextArgs.push('--trigger', rawTrigger);
  if (sinceDate) nextArgs.push('--since', sinceDate.toISOString());
  if (untilDate) nextArgs.push('--until', untilDate.toISOString());
  if (flags['--limit'] !== undefined) nextArgs.push('--limit', String(limit));
  if (page.pagination.next) nextArgs.push(`--next=${page.pagination.next}`);

  const nextSteps = page.pagination.next
    ? [step(client, nextArgs, 'Show the next page of runs')]
    : undefined;

  if (json) {
    return printJson(client, {
      runs: page.items,
      teamId: team.teamId,
      pagination: { next: page.pagination.next },
      ...(warnings.length > 0 ? { warnings } : {}),
      ...(nextSteps ? { next: nextSteps } : {}),
    });
  }

  if (page.items.length === 0) {
    if (!client.stdout.isTTY) {
      printRunsTable(client, []);
    }
    const filtered = Boolean(
      automationId || rawStatus || rawTrigger || sinceDate || untilDate
    );
    const teamName = await team.getTeamName();
    output.print(
      filtered
        ? `  No automation runs match these filters in ${remoteText(teamName)}.\n`
        : `  No automation runs in ${remoteText(teamName)}.\n`
    );
    return 0;
  }

  printRunsTable(client, page.items);
  if (nextSteps && nextSteps.length > 0) {
    printHumanNextSteps(nextSteps);
  }
  return 0;
}

export async function runsInspectCommand(
  client: Client,
  argv: string[],
  opts: { pollIntervalMs?: number } = {}
): Promise<number> {
  const parsed = parseSubcommand(client, argv, runsInspectSubcommand.options, [
    'runs',
    'inspect',
  ]);
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  const runId = readRunArg(client, json, args, 'inspect');
  if (typeof runId === 'number') return runId;

  const follow = Boolean(flags['--follow']);
  const rawTimeout = flags['--timeout'];
  if (rawTimeout !== undefined && !follow) {
    return usageError(
      client,
      json,
      '--timeout can only be used with --follow.',
      ['runs', 'inspect']
    );
  }
  const duration = parseDurationMs(rawTimeout);
  if (!duration.valid) {
    return usageError(client, json, duration.error, ['runs', 'inspect']);
  }

  const team = await resolveAutomationsTeam(client, json, [
    'runs',
    'inspect',
    runId,
  ]);
  if (typeof team === 'number') return team;

  progress(client, json, `Fetching automation run ${runId}…`);
  let run;
  try {
    run = await getRunById(client, team.teamId, runId);
  } catch (err) {
    return handleAutomationsApiError(client, json, err, {
      action: `inspect automation run ${runId}`,
      targetId: runId,
      resourceKind: 'run',
    });
  }
  output.stopSpinner();

  const stepFilter = flags['--step'];
  if (stepFilter !== undefined) {
    const steps = run.plan?.steps ?? [];
    const found = steps.find(s => s.id === stepFilter);
    if (!found) {
      const available = steps.map(s => s.id);
      return fail(
        client,
        json,
        {
          reason: AGENT_REASON.NOT_FOUND,
          message: `Couldn't find step "${stepFilter}" in run ${run.id}.`,
          ...(available.length > 0
            ? {
                detail: `Available steps: ${available.join(', ')}`,
                data: { availableSteps: available },
              }
            : {}),
          next: [
            step(
              client,
              ['runs', 'inspect', run.id],
              'Inspect the full run to see its steps'
            ),
          ],
        },
        1
      );
    }
  }

  if (follow) {
    return followRun(client, team.teamId, run, json, {
      timeoutMs: duration.ms,
      pollIntervalMs: opts.pollIntervalMs,
      observational: true,
      stepId: stepFilter,
    });
  }

  // Inspecting a failed or canceled run without --follow exits 0.
  if (json) {
    const selectedStep =
      stepFilter !== undefined
        ? run.plan?.steps.find(s => s.id === stepFilter)
        : undefined;
    return printJson(client, {
      run,
      ...(selectedStep ? { step: selectedStep } : {}),
      teamId: team.teamId,
    });
  }

  printRunDetails(client, run, { stepId: stepFilter });
  return 0;
}

export async function runsCancelCommand(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(client, argv, runsCancelSubcommand.options, [
    'runs',
    'cancel',
  ]);
  if (typeof parsed === 'number') return parsed;
  const { args, json } = parsed;

  const runId = readRunArg(client, json, args, 'cancel');
  if (typeof runId === 'number') return runId;

  const team = await resolveAutomationsTeam(client, json, [
    'runs',
    'cancel',
    runId,
  ]);
  if (typeof team === 'number') return team;

  progress(client, json, `Cancelling automation run ${runId}…`);
  let response;
  try {
    response = await cancelRun(client, team.teamId, runId);
  } catch (err) {
    return handleAutomationsApiError(client, json, err, {
      action: `cancel automation run ${runId}`,
      isMutation: true,
      targetId: runId,
      resourceKind: 'run',
      recoveryStep: step(
        client,
        ['runs', 'inspect', runId],
        'Inspect the run to check its current status'
      ),
    });
  }
  output.stopSpinner();

  const outcome =
    response.outcome ??
    (response.run.status === 'cancelled' ? 'cancelled' : 'unchanged');
  const inspectStep = step(
    client,
    ['runs', 'inspect', response.run.id],
    'Inspect the run'
  );

  if (json) {
    return printJson(client, {
      run: response.run,
      teamId: team.teamId,
      outcome,
      next: [inspectStep],
    });
  }

  if (outcome === 'unchanged') {
    output.print(
      `  Run ${remoteText(response.run.id)} is already ${response.run.status}.\n`
    );
  } else {
    printAutomationReceipt('Canceled', response.run.id);
  }
  printStdoutIdentifier(client, response.run.id);
  return 0;
}
