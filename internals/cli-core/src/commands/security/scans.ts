import ms from 'ms';
import type { JSONObject, Project } from '@vercel-internals/types';
import type Client from '../../util/client';
import type { FetchOptions } from '../../util/client';
import output from '../../output-manager';
import formatDate from '../../util/format-date';
import getSubcommand from '../../util/get-subcommand';
import getProjectByNameOrId from '../../util/projects/get-project-by-id-or-name';
import { resolveProjectContext } from '../../util/projects/resolve-project-context';
import { canPromptOnTerminal } from '../../util/can-prompt';
import sleep from '../../util/sleep';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { isAPIError, ProjectNotFound } from '../../util/errors-ts';
import { getPlatformEnv } from '@vercel/build-utils';
import { quoteSuggestionToken } from '../../util/agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { getGlobalFlagsFromArgs, jsonOption } from '../../util/arg-common';
import type { JsonNextStep } from '../../util/json-output';
import { writeJsonError } from '../../util/observability/jsonl';
import { formatUsd } from '../../util/budget/api';
import { parseWait, type Wait } from '../../util/parse-wait';
import { getCommandNamePlain, packageName } from '../../util/pkg-name';
import { formatAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import {
  SecurityScansCancelTelemetryClient,
  SecurityScansInspectTelemetryClient,
  SecurityScansPrepareTelemetryClient,
  SecurityScansStartTelemetryClient,
  SecurityScansTelemetryClient,
} from '../../util/telemetry/commands/security/scans';
import { getCommandAliases } from '..';
import {
  scansCancelSubcommand,
  scansInspectSubcommand,
  scansPrepareSubcommand,
  scansStartSubcommand,
} from './command';
import {
  REPOSITORY_PATTERN,
  SCAN_PATTERN,
  fail,
  failRequest,
  getContext,
  getSecurityReviewApiUrl,
  parseCommand,
  printJson,
  printNextStep,
  usageError,
  type Context,
  type Failure,
} from './shared';
import type { SecurityScan, SecurityScansResponse } from './types';

/** The Git providers a project's link names for a GitHub repository. */
const GITHUB_LINK_TYPES = ['github', 'github-limited'];
const DEFAULT_PLAN_WAIT = '5m';
/** A project name as the API allows it, which is safe to print in a message. */
const PROJECT_NAME_PATTERN = /^[\w.-]+$/;
/** A team slug as the API allows it, which is safe to print in a command. */
const TEAM_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const SCAN_USAGE =
  'Pass one scan: its ID, as `vercel security scans prepare` prints it.';
/** How often a preparing scan is read, which is how often the dashboard reads it. */
const POLL_INTERVAL_MS = 5_000;
/** The least time one read of a preparing scan gets, so a wait that is nearly over still reads it. */
const MIN_READ_MS = 5_000;
/** Who the API lets prepare a deep scan, start one, and cancel one. */
const PREPARE_ROLES = 'Only team owners and members can prepare deep scans.';
const START_ROLES = 'Only team owners can start deep scans.';
const CANCEL_ROLES =
  "Only team owners can cancel a deep scan that has started. Team owners and members can cancel one that hasn't.";
const STATUS_LABELS: Record<string, string> = {
  preparing: 'Preparing',
  awaiting_start: 'Awaiting start',
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
  skipped: 'Skipped',
  canceled: 'Canceled',
};
const TYPE_LABELS: Record<string, string> = {
  deep: 'Deep scan',
  diff: 'Diff scan',
};
/** Why a scan that isn't awaiting its start can't be started. */
const ENDED: Record<string, string> = {
  completed: 'It already completed.',
  failed: 'It already failed.',
  skipped: 'It was skipped.',
  canceled: 'It was canceled.',
};
const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;

const COMMAND_CONFIG = {
  prepare: getCommandAliases(scansPrepareSubcommand),
  start: getCommandAliases(scansStartSubcommand),
  inspect: getCommandAliases(scansInspectSubcommand),
  cancel: getCommandAliases(scansCancelSubcommand),
};

/** What a deep scan covers, as the request names it, and how messages name it. */
interface Target {
  body: { projectId: string } | { repository: { owner: string; repo: string } };
  /** `project web-app` or `repository acme/app`, from what the user passed. */
  subject: string;
  /** The option that selects it again, such as `--project web-app`. Empty for the linked project. */
  option: string[];
  /** The repository the scan reads, known before the scan has reviews to name it. */
  repository: string;
}

type ProjectTarget = Target & { projectId: string };

/** What a command acts on, with the team it belongs to. */
interface Resolved<T extends Target = Target> {
  ctx: Context;
  target: T;
}

export default async function scans(client: Client, argv: string[]) {
  // A scan reads the repository on GitHub, so link lookups in an untrusted
  // checkout must not start a `git` process from the working directory.
  client.filesystemOnlyRepoDiscovery = true;
  const { subcommand, args, subcommandOriginal } = getSubcommand(
    argv,
    COMMAND_CONFIG
  );
  const telemetry = new SecurityScansTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  switch (subcommand) {
    case 'prepare':
      telemetry.trackCliSubcommandPrepare(subcommandOriginal);
      return prepare(client, args);
    case 'start':
      telemetry.trackCliSubcommandStart(subcommandOriginal);
      return start(client, args);
    case 'inspect':
      telemetry.trackCliSubcommandInspect(subcommandOriginal);
      return inspect(client, args);
    case 'cancel':
      telemetry.trackCliSubcommandCancel(subcommandOriginal);
      return cancel(client, args);
    default: {
      // Without a command the group prepares a scan. A word that names no
      // command is a mistake, not something to scan.
      const [first] = argv;
      if (first !== undefined && !first.startsWith('-')) {
        return unknownCommand(client, first, argv);
      }
      telemetry.trackCliSubcommandPrepare(subcommandOriginal);
      return prepare(client, argv);
    }
  }
}

async function prepare(client: Client, argv: string[]) {
  const command = 'security scans prepare';
  const parsedArgs = parseCommand(
    client,
    argv,
    () =>
      parseArguments(
        argv,
        getFlagsSpecification(scansPrepareSubcommand.options)
      ),
    { command }
  );
  if (typeof parsedArgs === 'number') return parsedArgs;
  const { args, flags: opts } = parsedArgs;
  const json = Boolean(opts['--json']);
  const project = opts['--project'];
  const repository = opts['--repository'];
  const skipCache = Boolean(opts['--skip-cache']);
  const wait = parseWait(opts, DEFAULT_PLAN_WAIT);
  const problems = [
    args.length > 0 &&
      'Prepare takes no arguments. Pass the project to scan with --project, or a whole GitHub repository with --repository.',
    project !== undefined &&
      repository !== undefined &&
      "Can't use --project with --repository.",
    project !== undefined &&
      !project.trim() &&
      '--project must be a project name or ID.',
    repository !== undefined &&
      !REPOSITORY_PATTERN.test(repository) &&
      '--repository must be <owner>/<repo>.',
    typeof wait === 'string' && wait,
  ].filter((problem): problem is string => Boolean(problem));
  if (problems.length > 0 || typeof wait === 'string') {
    return usageError(client, json, problems, { command });
  }

  const telemetry = new SecurityScansPrepareTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliOptionProject(project);
  telemetry.trackCliOptionRepository(repository);
  telemetry.trackCliFlagSkipCache(opts['--skip-cache']);
  telemetry.trackCliFlagNoWait(opts['--no-wait']);
  telemetry.trackCliOptionTimeout(opts['--timeout']);
  telemetry.trackCliFlagJson(opts['--json']);

  const resolved = repository
    ? await resolveRepository(client, json, repository)
    : await resolveProject(client, json, project, {
        verb: 'prepare a deep scan of',
        command,
        notLinked: {
          message:
            "Can't prepare a deep scan without a project or a repository. This directory isn't linked to a project.",
          next: nextStep(
            client,
            ['prepare', '--project', '<PROJECT>'],
            'Pass a project with --project, or a whole GitHub repository with --repository <REPOSITORY>'
          ),
        },
      });
  if (typeof resolved === 'number') return resolved;
  const { ctx, target } = resolved;

  const scanId = await requestScan(client, ctx, target, skipCache);
  if (typeof scanId === 'number') return scanId;

  if (wait.noWait) {
    output.stopSpinner();
    const next = scanStep(
      client,
      ctx,
      'inspect',
      scanId,
      'Read its plan and estimated cost once Security Review has planned it'
    );
    if (json) {
      return printJson(client, {
        scan: { scanId },
        outcome: 'accepted',
        next: [next],
      });
    }
    output.print(
      `  Deep scan ${scanId} of ${target.subject} accepted. Security Review is planning its reviews.\n`
    );
    printNextStep(next);
    printIdentifier(client, scanId);
    return 0;
  }

  const scan = await awaitPlan(client, ctx, target, scanId, wait);
  if (typeof scan === 'number') return scan;

  const next = planNext(client, ctx, target, scan, skipCache);
  if (json) {
    return printJson(client, {
      scan,
      outcome: 'prepared',
      next: [
        ...(next ? [next] : []),
        scanStep(client, ctx, 'inspect', scanId, 'See the scan'),
      ],
    });
  }
  printPlan(ctx, target, scan, skipCache);
  if (next) printNextStep(next);
  printIdentifier(client, scanId);
  return 0;
}

/**
 * Asks Security Review to prepare a deep scan of `target`, on the model the
 * API picks. Returns the scan's ID, or the exit code of a failure it has
 * reported.
 */
async function requestScan(
  client: Client,
  ctx: Context,
  target: Target,
  skipCache: boolean
): Promise<string | number> {
  try {
    if (!ctx.json) output.spinner('Preparing deep scan…');
    const prepared = await postDeepScan<{ scanId?: unknown } | null>(
      client,
      ctx,
      '',
      { ...target.body, skipCache }
    );
    // The ID goes into the commands this prints, so it has to read as one.
    if (
      typeof prepared?.scanId !== 'string' ||
      !SCAN_PATTERN.test(prepared.scanId)
    ) {
      return fail(client, ctx.json, {
        reason: AGENT_REASON.UNKNOWN_OUTCOME,
        message: `Can't confirm whether a deep scan of ${target.subject} was prepared. The Vercel API's answer names no scan.`,
        retryable: false,
        data: { remote: 'unknown' },
        url: {
          href: scansUrl(ctx),
          when: "Check the team's scans before preparing another",
        },
      });
    }
    return prepared.scanId;
  } catch (error) {
    return failPrepare(client, ctx, error, target);
  }
}

/**
 * Waits for a preparing scan's plan. Returns the scan once it has one, which
 * may hold no reviews, or the exit code of a failure it has reported.
 */
async function awaitPlan(
  client: Client,
  ctx: Context,
  target: Target,
  scanId: string,
  wait: Wait
): Promise<SecurityScan | number> {
  const { json } = ctx;
  const { subject } = target;
  const inspectStep = (when: string) =>
    scanStep(client, ctx, 'inspect', scanId, when);
  // The ID is on screen before the wait, so a run cut short still has it.
  if (!json) output.spinner(`Planning deep scan ${scanId}…`);
  const planned = await waitForPlan(client, ctx, scanId, wait.waitMs);
  if ('stopped' in planned) {
    // Stopping the wait doesn't stop the scan, which nothing here cancels.
    output.stopSpinner();
    const message = `Stopped waiting. Deep scan ${scanId} may still be preparing.`;
    const next = inspectStep('Check its plan');
    if (json) {
      return writeJsonError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.CANCELED,
          message,
          next: [next],
          data: {
            scanId,
            scanStatus: planned.scan?.status ?? null,
            remote: 'may_continue',
          },
        },
        planned.stopped
      );
    }
    output.print(`  ${message}\n`);
    printNextStep(next);
    return planned.stopped;
  }
  if ('timedOut' in planned) {
    return fail(client, json, {
      reason: AGENT_REASON.TIMEOUT,
      message: `Can't confirm whether the plan of deep scan ${scanId} is ready. Waiting timed out after ${wait.timeout}, and the scan may still be preparing.`,
      retryable: false,
      data: {
        scanId,
        scanStatus: planned.scan?.status ?? null,
        remote: 'may_continue',
      },
      next: inspectStep('Check its plan'),
    });
  }
  if ('refused' in planned) {
    output.debug(planned.refused);
    return fail(client, json, {
      reason: AGENT_REASON.API_ERROR,
      message: `Failed to read the plan of deep scan ${scanId}. The scan may still be preparing.`,
      retryable: false,
      data: { scanId, remote: 'may_continue' },
      next: inspectStep('Check its plan'),
    });
  }
  output.stopSpinner();
  if ('deleted' in planned) {
    return fail(client, json, {
      reason: AGENT_REASON.NOT_FOUND,
      message: `Couldn't find deep scan ${scanId} of ${subject} anymore. A scan that is canceled before it starts is deleted.`,
      data: { scanId, remote: 'finished' },
    });
  }
  const { scan } = planned;
  if (scan.status === 'failed') {
    return fail(client, json, {
      reason: AGENT_REASON.API_ERROR,
      message: `Failed to prepare a deep scan of ${subject}.`,
      remoteMessage: scan.error ?? undefined,
      data: { scanId, scanStatus: scan.status, remote: 'finished' },
      next: inspectStep('See the scan'),
    });
  }
  if (scan.status === 'canceled' || scan.status === 'skipped') {
    return fail(client, json, {
      reason: AGENT_REASON.CONFLICT,
      message: `Can't prepare a deep scan of ${subject}. Scan ${scanId} ${scan.status === 'canceled' ? 'was canceled' : 'was skipped'}.`,
      data: { scanId, scanStatus: scan.status, remote: 'finished' },
    });
  }
  return scan;
}

/** What to run after a plan: the start, or a scan that skips the cache when the plan holds no reviews. */
function planNext(
  client: Client,
  ctx: Context,
  target: Target,
  scan: SecurityScan,
  skipCache: boolean
): Next | undefined {
  if (isStartable(scan)) {
    return scanStep(
      client,
      ctx,
      'start',
      scan.scanId,
      'Start the scan within 30 minutes. Its reviews are billed as Security Review usage'
    );
  }
  if (skipCache || scan.plannedReviewCount !== 0) return undefined;
  return nextStep(
    client,
    ['prepare', ...target.option, '--skip-cache'],
    'Scan code that an earlier deep scan already covered'
  );
}

/** Prints a scan's plan: its receipt, or that it holds nothing to review. */
function printPlan(
  ctx: Context,
  target: Target,
  scan: SecurityScan,
  skipCache: boolean
) {
  if (scan.plannedReviewCount === 0) {
    output.print(
      skipCache
        ? `  Nothing to review in ${target.subject}. It has no files that scans review.\n`
        : `  Nothing to review in ${target.subject}. An earlier deep scan already reviewed its code and it hasn't changed since, or it has no files that scans review.\n`
    );
    return;
  }
  output.print(
    `${formatAlignedLabel('Prepared', scan.scanId, { gutter: '✓' })}\n${formatRows(receiptRows(ctx, scan, target.repository))}\n`
  );
}

async function start(client: Client, argv: string[]) {
  const command = 'security scans start';
  const parsedArgs = parseCommand(
    client,
    argv,
    () =>
      parseArguments(argv, getFlagsSpecification(scansStartSubcommand.options)),
    { command }
  );
  if (typeof parsedArgs === 'number') return parsedArgs;
  const { args, flags: opts } = parsedArgs;
  const json = Boolean(opts['--json']);
  const [scanId] = args;
  const project = opts['--project'];
  // Only a start without a scan ID waits: for the plan of the scan it finds.
  const wait = parseWait({ '--timeout': opts['--timeout'] }, DEFAULT_PLAN_WAIT);
  const problems = [
    (args.length > 1 || (scanId !== undefined && !SCAN_PATTERN.test(scanId))) &&
      SCAN_USAGE,
    scanId !== undefined &&
      project !== undefined &&
      "Can't use --project with a scan ID.",
    scanId !== undefined &&
      opts['--timeout'] !== undefined &&
      "Can't use --timeout with a scan ID.",
    project !== undefined &&
      !project.trim() &&
      '--project must be a project name or ID.',
    typeof wait === 'string' && wait,
  ].filter((problem): problem is string => Boolean(problem));
  if (problems.length > 0 || typeof wait === 'string') {
    return usageError(client, json, problems, { command });
  }
  // Finding the scan to start ends in a question, so it needs a terminal.
  if (scanId === undefined && (json || !canPromptOnTerminal(client))) {
    return fail(client, json, {
      reason: AGENT_REASON.MISSING_ARGUMENTS,
      message: "Can't start a scan without its ID in non-interactive mode.",
      next: nextStep(
        client,
        ['start', '<SCAN>'],
        'Pass the scan ID that `vercel security scans prepare` prints'
      ),
      actionRequired: true,
    });
  }

  const telemetry = new SecurityScansStartTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliArgumentScan(scanId);
  telemetry.trackCliOptionProject(project);
  telemetry.trackCliOptionTimeout(opts['--timeout']);
  telemetry.trackCliFlagJson(opts['--json']);

  if (scanId === undefined) return startPrepared(client, project, wait);

  const ctx = await getContext(client, json, 'scans');
  if (typeof ctx === 'number') return ctx;

  let scan: SecurityScan | undefined;
  try {
    if (!json) output.spinner('Fetching scan…');
    scan = await fetchScan(client, ctx, scanId);
  } catch (error) {
    return failRequest(client, ctx, error, `start scan ${scanId}`);
  }
  output.stopSpinner();
  if (!scan) return notFound(client, ctx, scanId);

  if (scan.type === 'deep' && scan.status === 'running') {
    if (json) {
      return printJson(client, {
        scan,
        outcome: 'unchanged',
        next: [scanStep(client, ctx, 'inspect', scanId, 'Check its progress')],
      });
    }
    output.print(`  Scan ${scanId} is already running.\n`);
    printIdentifier(client, scanId);
    return 0;
  }
  const blocker = startBlocker(scan);
  if (blocker) {
    // The scan's record stays out of the error: `inspect` shows it to who asks.
    return fail(client, json, {
      reason: AGENT_REASON.CONFLICT,
      message: `Can't start scan ${scanId}. ${blocker}`,
      data: { scanId, scanStatus: scan.status, remote: 'none' },
      next: scanStep(
        client,
        ctx,
        'inspect',
        scanId,
        scan.status === 'preparing'
          ? 'Check whether its plan is ready'
          : 'See the scan'
      ),
    });
  }
  return startScan(client, ctx, scan);
}

/**
 * Starts the scan prepared for a project, in a terminal: the project that
 * `--project` names, or the one the directory is linked to. When no scan is
 * prepared, it waits for one that is preparing, or prepares one. It asks
 * before it starts a scan that the command line didn't name.
 */
async function startPrepared(
  client: Client,
  project: string | undefined,
  wait: Wait
) {
  const resolved = await resolveProject(client, false, project, {
    verb: 'start a scan of',
    command: 'security scans start',
    notLinked: {
      message:
        "Can't start a scan without its ID or a project. This directory isn't linked to a project.",
      next: nextStep(
        client,
        ['start', '<SCAN>'],
        'Pass the scan ID, or the project it was prepared for with --project'
      ),
    },
  });
  if (typeof resolved === 'number') return resolved;
  const { ctx, target } = resolved;
  const { subject } = target;

  let unstarted: SecurityScan[];
  try {
    output.spinner('Fetching prepared scans…');
    unstarted = await fetchUnstartedScans(client, ctx, target.projectId);
  } catch (error) {
    return failRequest(client, ctx, error, `start a scan of ${subject}`);
  }
  output.stopSpinner();
  const prepared = unstarted.filter(isStartable);

  if (prepared.length > 1) {
    // Choosing from the list names the scan, with its cost in view.
    const chosen = await client.input.select<SecurityScan>({
      message: 'Which scan?',
      choices: prepared.map(scan => ({
        name: formatChoice(scan),
        value: scan,
      })),
    });
    return startScan(client, ctx, chosen);
  }

  let [scan] = prepared;
  if (scan) {
    output.print(
      `  Found a prepared scan of ${subject}\n${formatAlignedLabel('Scan ID', scan.scanId)}\n${formatRows(previewRows(ctx, scan, target.repository))}\n`
    );
  } else {
    const preparing = unstarted.find(({ status }) => status === 'preparing');
    let scanId: string | number;
    if (preparing) {
      scanId = preparing.scanId;
    } else {
      output.print(`  No scan of ${subject} is prepared. Preparing one.\n`);
      scanId = await requestScan(client, ctx, target, false);
      if (typeof scanId === 'number') return scanId;
    }
    const planned = await awaitPlan(client, ctx, target, scanId, wait);
    if (typeof planned === 'number') return planned;
    printPlan(ctx, target, planned, false);
    if (!isStartable(planned)) {
      const next = planNext(client, ctx, target, planned, false);
      if (next) printNextStep(next);
      return 0;
    }
    scan = planned;
  }

  // The consequence is its own line, so the question fits a terminal's width.
  output.print('\n  Starting it bills its reviews as Security Review usage.\n');
  const confirmed = await client.input.confirm(
    `Start scan ${scan.scanId}?`,
    true
  );
  if (!confirmed) {
    output.print(
      `  Canceled. Scan ${scan.scanId} wasn't started, and stays prepared until it expires.\n`
    );
    return 130;
  }
  return startScan(client, ctx, scan);
}

/** Starts a scan that awaits its start, and reports where it is afterwards. */
async function startScan(client: Client, ctx: Context, scan: SecurityScan) {
  const { json } = ctx;
  const { scanId } = scan;
  try {
    if (!json) output.spinner('Starting scan…');
    await postDeepScan(client, ctx, '/start', { scanId });
  } catch (error) {
    return failStart(client, ctx, error, scanId);
  }
  // The start is accepted. The scan is read again for where it is now: it can
  // await its start for a while longer, and the read can fail.
  const read = await fetchScan(client, ctx, scanId, boundedRead()).catch(
    error => {
      output.debug(error);
      return undefined;
    }
  );
  output.stopSpinner();
  // Only a scan that left `awaiting_start` is known to have started.
  const started = read && read.status !== 'awaiting_start' ? read : undefined;

  const next = scanStep(client, ctx, 'inspect', scanId, 'Check its progress');
  if (json) {
    return printJson(client, {
      scan: read ?? { scanId },
      outcome: started ? 'started' : 'accepted',
      next: [next],
    });
  }
  if (started) {
    output.print(
      `${formatAlignedLabel('Started', scanId, { gutter: '✓' })}\n${formatRows(receiptRows(ctx, started))}\n`
    );
  } else {
    output.print(`  Start of scan ${scanId} accepted. It isn't running yet.\n`);
  }
  printNextStep(next);
  printIdentifier(client, scanId);
  return 0;
}

async function inspect(client: Client, argv: string[]) {
  const command = 'security scans inspect';
  const parsedArgs = parseCommand(
    client,
    argv,
    () =>
      parseArguments(
        argv,
        getFlagsSpecification(scansInspectSubcommand.options)
      ),
    { command }
  );
  if (typeof parsedArgs === 'number') return parsedArgs;
  const { args, flags: opts } = parsedArgs;
  const json = Boolean(opts['--json']);
  const [scanId] = args;
  const invalid = scanError(args);
  if (invalid) return usageError(client, json, invalid, { command });

  const telemetry = new SecurityScansInspectTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliArgumentScan(scanId);
  telemetry.trackCliFlagJson(opts['--json']);

  const ctx = await getContext(client, json, 'scans');
  if (typeof ctx === 'number') return ctx;

  let scan: SecurityScan | undefined;
  try {
    if (!json) output.spinner('Fetching scan…');
    scan = await fetchScan(client, ctx, scanId);
  } catch (error) {
    return failRequest(client, ctx, error, `inspect scan ${scanId}`);
  }
  output.stopSpinner();
  if (!scan) return notFound(client, ctx, scanId);

  const nextSteps = [
    ...(isStartable(scan)
      ? [
          scanStep(
            client,
            ctx,
            'start',
            scanId,
            'Start the scan. Its reviews are billed as Security Review usage'
          ),
        ]
      : []),
    ...(scan.findingCount > 0
      ? [
          findingsStep(
            client,
            ctx,
            scanId,
            'List the vulnerabilities this scan found'
          ),
        ]
      : []),
  ];
  if (json) {
    return printJson(client, {
      scan,
      ...(nextSteps.length > 0 ? { next: nextSteps } : {}),
    });
  }
  client.stdout.write(
    `${formatAlignedLabel('Scan ID', scan.scanId)}\n${formatRows(scanRows(ctx, scan))}\n`
  );
  for (const next of nextSteps) {
    printNextStep(next);
  }
  return 0;
}

/**
 * Cancels a deep scan. One that has not started is deleted, and a running one
 * stops before its next review. Canceling one scan named on the command line
 * asks nothing, as the dashboard's Cancel doesn't.
 */
async function cancel(client: Client, argv: string[]) {
  const command = 'security scans cancel';
  const parsedArgs = parseCommand(
    client,
    argv,
    () =>
      parseArguments(
        argv,
        getFlagsSpecification(scansCancelSubcommand.options)
      ),
    { command }
  );
  if (typeof parsedArgs === 'number') return parsedArgs;
  const { args, flags: opts } = parsedArgs;
  const json = Boolean(opts['--json']);
  const [scanId] = args;
  const invalid = scanError(args);
  if (invalid) return usageError(client, json, invalid, { command });

  const telemetry = new SecurityScansCancelTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliArgumentScan(scanId);
  telemetry.trackCliFlagJson(opts['--json']);

  const ctx = await getContext(client, json, 'scans');
  if (typeof ctx === 'number') return ctx;

  let scan: SecurityScan | undefined;
  try {
    if (!json) output.spinner('Fetching scan…');
    scan = await fetchScan(client, ctx, scanId);
  } catch (error) {
    return failRequest(client, ctx, error, `cancel scan ${scanId}`);
  }
  output.stopSpinner();
  if (!scan) return notFound(client, ctx, scanId);

  const inspectStep = (when: string) =>
    scanStep(client, ctx, 'inspect', scanId, when);
  if (scan.type === 'deep' && scan.status === 'canceled') {
    if (json) {
      return printJson(client, {
        scan,
        outcome: 'unchanged',
        next: [inspectStep('See the scan')],
      });
    }
    output.print(`  Scan ${scanId} is already canceled.\n`);
    printIdentifier(client, scanId);
    return 0;
  }
  const blocker =
    scan.type !== 'deep'
      ? "It's a diff scan, which can't be canceled."
      : ENDED[scan.status];
  if (blocker) {
    return fail(client, json, {
      reason: AGENT_REASON.CONFLICT,
      message: `Can't cancel scan ${scanId}. ${blocker}`,
      data: { scanId, scanStatus: scan.status, remote: 'none' },
      next: inspectStep('See the scan'),
    });
  }

  try {
    if (!json) output.spinner('Canceling scan…');
    await postDeepScan(client, ctx, '/cancel', { scanId });
  } catch (error) {
    return failCancel(client, ctx, error, scanId);
  }
  output.stopSpinner();

  // A scan that had not started is deleted, so there is nothing left to read.
  if (scan.status !== 'running') {
    if (json) {
      return printJson(client, { scan: { scanId }, outcome: 'canceled' });
    }
    output.print(
      `${formatAlignedLabel('Canceled', scanId, { gutter: '✓' })}\n  It hadn't started, so it was deleted. Nothing was billed.\n`
    );
    printIdentifier(client, scanId);
    return 0;
  }

  const next = inspectStep('See what it found');
  if (json) {
    // The scan is read again for where it is now, when that read succeeds.
    const read = await fetchScan(client, ctx, scanId, boundedRead()).catch(
      error => {
        output.debug(error);
        return undefined;
      }
    );
    return printJson(client, {
      scan: read ?? { scanId },
      outcome: 'canceled',
      next: [next],
    });
  }
  output.print(
    `${formatAlignedLabel('Canceled', scanId, { gutter: '✓' })}\n  It stops before its next review. The reviews it already ran are billed, and the vulnerabilities it found stay.\n`
  );
  printNextStep(next);
  printIdentifier(client, scanId);
  return 0;
}

/** A whole repository, in the team the command runs in. */
async function resolveRepository(
  client: Client,
  json: boolean,
  repository: string
): Promise<Resolved | number> {
  const ctx = await getContext(client, json, 'scans');
  if (typeof ctx === 'number') return ctx;
  const [owner, repo] = repository.split('/');
  return {
    ctx,
    target: {
      body: { repository: { owner, repo } },
      subject: `repository ${repository}`,
      option: ['--repository', repository],
      repository,
    },
  };
}

/**
 * The project a command acts on, with its team: the project that `--project`
 * names in the team the command runs in, or the one the directory is linked
 * to. `verb` is what the command does to it, such as `prepare a deep scan of`,
 * and `notLinked` is the failure when there is no project to act on.
 */
async function resolveProject(
  client: Client,
  json: boolean,
  project: string | undefined,
  {
    verb,
    command,
    notLinked,
  }: {
    verb: string;
    /** The command that resolves it, such as `security scans prepare`. */
    command: string;
    notLinked: Pick<Failure, 'message' | 'next'>;
  }
): Promise<Resolved<ProjectTarget> | number> {
  if (project !== undefined) {
    // An option that disagrees with the project the environment pins is a
    // mistake in one of them, so neither wins. An ID is compared before any
    // request, and a name once the project is found.
    const pinned = getPlatformEnv('PROJECT_ID');
    const pinMismatch = () =>
      usageError(
        client,
        json,
        `Can't use --project with VERCEL_PROJECT_ID. --project is "${project}" and VERCEL_PROJECT_ID is "${pinned}". Remove one of them.`,
        { command }
      );
    if (pinned && project.startsWith('prj_') && project !== pinned) {
      return pinMismatch();
    }
    const ctx = await getContext(client, json, 'scans');
    if (typeof ctx === 'number') return ctx;
    let found: Project | ProjectNotFound;
    try {
      if (!json) output.spinner('Fetching project…');
      // The project's name is in the request path, which `--debug` would log.
      found = await getProjectByNameOrId(
        client,
        project,
        ctx.team.id,
        undefined,
        { redactUrl: true }
      );
    } catch (error) {
      return failRequest(client, ctx, error, `${verb} project ${project}`);
    }
    if (found instanceof ProjectNotFound) {
      return fail(client, json, {
        reason: AGENT_REASON.PROJECT_NOT_FOUND,
        message: `Couldn't find project ${project} in ${ctx.contextName}.`,
      });
    }
    if (pinned && found.id !== pinned) return pinMismatch();
    return toProjectTarget(client, ctx, found, {
      verb,
      name: project,
      option: ['--project', project],
    });
  }

  // The lookup prints its progress and errors, which JSON output can't hold.
  // A scan reads the repository on GitHub, so finding the link never compiles
  // a JS/TS config from the checkout.
  const link = await resolveProjectContext({
    client,
    quiet: json,
    allowConfigExecution: false,
  });
  if (link.status === 'error') {
    return json
      ? fail(client, json, {
          reason: AGENT_REASON.API_ERROR,
          message: 'Failed to read the project this directory is linked to.',
          next: notLinked.next,
        })
      : link.exitCode;
  }
  if (link.status === 'not_linked') {
    return fail(client, json, {
      reason: AGENT_REASON.MISSING_ARGUMENTS,
      ...notLinked,
      actionRequired: true,
    });
  }
  if (link.org.type !== 'team') {
    return fail(client, json, {
      reason: AGENT_REASON.MISSING_SCOPE,
      message: 'Security Review scans belong to a team.',
    });
  }
  const ctx: Context = {
    team: { id: link.org.id, slug: link.org.slug },
    contextName: link.org.slug,
    json,
    // `start` and `inspect` read a scan from the team the command runs in,
    // which a link to a project of another team doesn't change.
    ...(link.org.id === client.config.currentTeam
      ? {}
      : { scope: link.org.slug }),
  };
  return toProjectTarget(client, ctx, link.project, {
    verb,
    // A name the API returns is printed only when it reads as one.
    name: PROJECT_NAME_PATTERN.test(link.project.name)
      ? link.project.name
      : link.project.id,
    // Running the command again finds the project through the link.
    option: [],
  });
}

/** The project a deep scan covers, once it is known to be connected to a GitHub repository. */
function toProjectTarget(
  client: Client,
  ctx: Context,
  project: Project,
  { verb, name, option }: { verb: string; name: string; option: string[] }
): Resolved<ProjectTarget> | number {
  output.stopSpinner();
  const { link } = project;
  if (!link?.org || !GITHUB_LINK_TYPES.includes(link.type)) {
    return fail(client, ctx.json, {
      reason: AGENT_REASON.GIT_NOT_CONNECTED,
      message: `Can't ${verb} project ${name}. It isn't connected to a GitHub repository.`,
      url: {
        href: `https://vercel.com/${ctx.team.slug}/${encodeURIComponent(project.name)}/settings/git`,
        when: 'Connect a GitHub repository to the project',
      },
    });
  }
  return {
    ctx,
    target: {
      body: { projectId: project.id },
      projectId: project.id,
      subject: `project ${name}`,
      option,
      repository: `${link.org}/${link.repo}`,
    },
  };
}

function isStartable(scan: SecurityScan) {
  return (
    scan.type === 'deep' &&
    scan.status === 'awaiting_start' &&
    scan.plannedReviewCount !== 0
  );
}

/** Why a scan can't be started, or nothing when it awaits its start. */
function startBlocker(scan: SecurityScan) {
  if (scan.type !== 'deep') {
    return "It's a diff scan, which runs when a change is pushed.";
  }
  if (scan.status === 'preparing') return "Its plan isn't ready yet.";
  if (scan.status !== 'awaiting_start') {
    return ENDED[scan.status] ?? "It isn't awaiting its start.";
  }
  return scan.plannedReviewCount === 0 && 'It has nothing to review.';
}

function scanRows(
  ctx: Context,
  scan: SecurityScan,
  repository?: string
): [string, string | null | undefined][] {
  const unstarted =
    scan.status === 'preparing' || scan.status === 'awaiting_start';
  const planned = scan.plannedReviewCount;
  return [
    ['Status', STATUS_LABELS[scan.status] ?? scan.status],
    ['Type', TYPE_LABELS[scan.type] ?? scan.type],
    ['Project', formatProjects(scan.projects ?? [])],
    ['Repository', scan.repository ?? repository],
    ['Branch', scan.branchRef],
    [
      'Cache',
      typeof scan.skipCache === 'boolean'
        ? scan.skipCache
          ? 'Skipped'
          : 'Used'
        : null,
    ],
    [
      'Reviews',
      typeof planned === 'number'
        ? unstarted
          ? String(planned)
          : `${scan.finishedReviewCount} of ${planned} finished`
        : null,
    ],
    unstarted
      ? ['Estimated Cost', formatCost(scan.estimatedUsd)]
      : ['Cost', formatCost(scan.billedUsd)],
    ['Vulnerabilities', formatVulnerabilities(scan)],
    [
      'Duration',
      typeof scan.durationMs === 'number' ? ms(scan.durationMs) : null,
    ],
    ['Failure', scan.status === 'failed' ? scan.error : null],
    ['Created', formatDate(scan.createdAt)],
    ['Dashboard', scanUrl(ctx, scan.scanId)],
  ];
}

/** What `inspect` shows of a scan that a receipt for preparing or starting it leaves out. */
const INSPECT_ONLY = ['Type', 'Created', 'Vulnerabilities', 'Duration'];

/** A receipt's rows: the scan without what the command just said, and without results it can't have yet. */
function receiptRows(ctx: Context, scan: SecurityScan, repository?: string) {
  return scanRows(ctx, scan, repository).filter(
    ([label]) => !INSPECT_ONLY.includes(label)
  );
}

/** What a person checks before starting a scan they didn't name: what it reads, what it costs, and how old it is. */
const PREVIEW = ['Repository', 'Cache', 'Reviews', 'Estimated Cost'];

function previewRows(ctx: Context, scan: SecurityScan, repository: string) {
  return scanRows(ctx, scan, repository).filter(
    ([label]) => PREVIEW.includes(label) || label === 'Created'
  );
}

/** One prepared scan as a choice in a list, short enough for one line: its ID, cost, and cache. */
function formatChoice(scan: SecurityScan) {
  return [
    scan.scanId,
    formatCost(scan.estimatedUsd),
    scan.skipCache ? 'cache skipped' : null,
  ]
    .filter((part): part is string => Boolean(part))
    .map(remoteText)
    .join('  ');
}

function formatRows(rows: [string, string | null | undefined][]) {
  return rows
    .filter((row): row is [string, string] => Boolean(row[1]))
    .map(([label, value]) => formatAlignedLabel(label, remoteText(value)))
    .join('\n');
}

/** Up to 5 project names, then how many more. */
function formatProjects(projects: SecurityScan['projects']) {
  const names = projects.slice(0, 5).map(({ name }) => name);
  if (projects.length > 5) names.push(`and ${projects.length - 5} more`);
  return names.join(', ');
}

function formatCost(usd: string | null) {
  if (!usd) return null;
  return /^\d+(\.\d+)?$/.test(usd) ? formatUsd(Number(usd)) : usd;
}

function formatVulnerabilities(scan: SecurityScan) {
  if (!scan.findingCount) return scan.status === 'completed' ? 'None' : null;
  const bySeverity = SEVERITIES.filter(
    severity => scan.findingsBySeverity?.[severity]
  ).map(severity => `${scan.findingsBySeverity[severity]} ${severity}`);
  return bySeverity.length > 0
    ? `${scan.findingCount} (${bySeverity.join(', ')})`
    : String(scan.findingCount);
}

/** Prints a mutation's scan ID alone on stdout for a script, which has no receipt to read it from. */
function printIdentifier(client: Client, scanId: string) {
  if (!client.stdout.isTTY || client.nonInteractive) {
    client.stdout.write(`${scanId}\n`);
  }
}

function scanError(args: string[]) {
  const [scanId] = args;
  return (args.length !== 1 || !SCAN_PATTERN.test(scanId)) && SCAN_USAGE;
}

/** A command to run next, which always says when to run it. */
type Next = JsonNextStep & { when: string };

/** The options that name the team a command runs in. */
const SCOPE_OPTIONS = ['--scope', '--team', '-S', '-T'];

/**
 * A `security` command to run next: the line to print and, for a caller that
 * runs it, its argv. The global options of this run (`--cwd`, …) carry over, so
 * it acts in the same place, except the team when the command names one itself.
 */
function nextStep(
  client: Client,
  args: string[],
  when: string,
  group = 'scans'
): Next {
  const globals = getGlobalFlagsFromArgs(client.argv.slice(2));
  const kept: string[] = [];
  for (let i = 0; i < globals.length; i++) {
    const [name] = globals[i].split('=');
    if (!args.includes('--scope') || !SCOPE_OPTIONS.includes(name)) {
      kept.push(globals[i]);
    } else if (!globals[i].includes('=')) {
      // The team is the next token unless it is joined with `=`.
      i++;
    }
  }
  const argv = [packageName, 'security', group, ...args, ...kept];
  return { command: argv.map(quoteSuggestionToken).join(' '), argv, when };
}

/** The options that name the team a command reads from when it isn't the team the command runs in. */
function scopeOption(ctx: Context) {
  // A slug the API returns is printed only when it reads as one.
  return ctx.scope
    ? ['--scope', TEAM_SLUG_PATTERN.test(ctx.scope) ? ctx.scope : '<TEAM>']
    : [];
}

/**
 * The command that starts or inspects a scan. It names the scan's team when
 * that isn't the team the command runs in, since both read the scan from the
 * team they run in.
 */
function scanStep(
  client: Client,
  ctx: Context,
  action: 'start' | 'inspect',
  scanId: string,
  when: string
) {
  return nextStep(client, [action, scanId, ...scopeOption(ctx)], when);
}

/**
 * The command that lists the vulnerabilities a scan found, in every status.
 * It names the scan's team when that isn't the team the command runs in, since
 * the list reads the team it runs in.
 */
function findingsStep(
  client: Client,
  ctx: Context,
  scanId: string,
  when: string
) {
  return nextStep(
    client,
    ['list', '--scan', scanId, '--status', 'all', ...scopeOption(ctx)],
    when,
    'vulnerabilities'
  );
}

function scansUrl(ctx: Context) {
  return `https://vercel.com/${ctx.team.slug}/~/security/scans`;
}

function scanUrl(ctx: Context, scanId: string) {
  return `${scansUrl(ctx)}/${encodeURIComponent(scanId)}`;
}

/**
 * A Security Review API URL. The team and scan it names are in its query, so
 * requests to it pass `redactQuery`, which keeps them out of `--debug` output.
 */
function apiUrl(
  ctx: Context,
  path: string,
  query: Record<string, string> = {}
) {
  const url = new URL(`${getSecurityReviewApiUrl()}${path}`);
  url.searchParams.set('teamId', ctx.team.id);
  for (const [key, value] of Object.entries(query)) {
    url.searchParams.set(key, value);
  }
  return url.href;
}

/** Reads one of the team's scans, or nothing when the team has no scan with that ID. */
async function fetchScan(
  client: Client,
  ctx: Context,
  scanId: string,
  options?: FetchOptions
) {
  const page = await client.fetch<SecurityScansResponse>(
    apiUrl(ctx, '/v1/security-scans', { scanId, limit: '1' }),
    { ...options, redactQuery: true }
  );
  return page.scans.find(scan => scan.scanId === scanId);
}

/**
 * A project's deep scans that have not started, newest first: those still
 * preparing, and those that await their start.
 */
async function fetchUnstartedScans(
  client: Client,
  ctx: Context,
  projectId: string
) {
  const page = await client.fetch<SecurityScansResponse>(
    apiUrl(ctx, '/v1/security-scans', {
      projectId,
      type: 'deep',
      status: 'preparing,awaiting_start',
      limit: '20',
    }),
    { redactQuery: true }
  );
  // A scan of a whole repository names no project until its reviews do. The
  // ID goes into a question and the commands this prints, so it has to read
  // as one.
  return page.scans.filter(
    scan =>
      scan.type === 'deep' &&
      SCAN_PATTERN.test(scan.scanId) &&
      scan.projects?.some(({ id }) => id === projectId)
  );
}

/**
 * One read that neither retries nor waits out a rate limit, cut off after
 * `ms`, or at once when `stop` aborts.
 */
function boundedRead(ms = MIN_READ_MS, stop?: AbortSignal): FetchOptions {
  const timeout = AbortSignal.timeout(ms);
  let signal = timeout;
  if (stop) {
    const either = new AbortController();
    const abort = () => either.abort();
    timeout.addEventListener('abort', abort, { once: true });
    stop.addEventListener('abort', abort, { once: true });
    if (stop.aborted) abort();
    signal = either.signal;
  }
  return { retry: { retries: 0 }, bailOn429: true, signal };
}

/** How the wait for a deep scan's plan ended. */
type PlanWait =
  /** The scan left `preparing`: its plan is ready, or it failed or was canceled. */
  | { scan: SecurityScan }
  /** The scan was read, and then the team no longer had it. */
  | { deleted: true }
  /** `waitMs` passed. `scan` is the last read of it, when one succeeded. */
  | { timedOut: true; scan?: SecurityScan }
  /** Reading the scan was refused in a way that won't change, such as a 403. */
  | { refused: unknown }
  /** A signal stopped the wait. `stopped` is the exit code of that signal. */
  | { stopped: number; scan?: SecurityScan };

/** The signals that stop a wait, with the exit code of each (`128 + n`). */
const STOP_SIGNALS = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;

/**
 * Reads a preparing scan every `POLL_INTERVAL_MS` until it leaves `preparing`
 * or `waitMs` passes, reading it at least once. Each read is cut off at the
 * deadline (but gets at least `MIN_READ_MS`), so a slow request can't stretch
 * the wait. Reading a scan is safe to repeat, so a read that may succeed later
 * (a scan not readable yet, a 429, a 5xx, a lost or cut-off connection)
 * doesn't end the wait. Ctrl+C, or another signal that ends the command, stops
 * the wait at once and leaves the scan as it is.
 */
async function waitForPlan(
  client: Client,
  ctx: Context,
  scanId: string,
  waitMs: number
): Promise<PlanWait> {
  const deadline = Date.now() + waitMs;
  let last: SecurityScan | undefined;
  let stopped: number | undefined;
  let stop = () => {};
  const stopping = new Promise<undefined>(resolve => {
    stop = () => resolve(undefined);
  });
  // Stopping drops the read in flight, which would otherwise keep the
  // command alive until it answers or times out.
  const reads = new AbortController();
  const handlers = Object.entries(STOP_SIGNALS).map(([signal, exitCode]) => {
    const handler = () => {
      stopped = exitCode;
      reads.abort();
      stop();
    };
    process.once(signal, handler);
    return [signal, handler] as const;
  });
  try {
    for (;;) {
      try {
        const scan = await Promise.race([
          fetchScan(
            client,
            ctx,
            scanId,
            boundedRead(
              Math.max(deadline - Date.now(), MIN_READ_MS),
              reads.signal
            )
          ),
          stopping,
        ]);
        if (stopped !== undefined) return { stopped, scan: last };
        if (scan && scan.status !== 'preparing') return { scan };
        if (!scan && last) return { deleted: true };
        last = scan ?? last;
      } catch (error) {
        // The read that stopping dropped fails, which isn't a failed read.
        if (stopped !== undefined) return { stopped, scan: last };
        if (isAPIError(error) && error.status < 500 && error.status !== 429) {
          return { refused: error };
        }
        output.debug(error);
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) return { timedOut: true, scan: last };
      await Promise.race([
        sleep(Math.min(POLL_INTERVAL_MS, remaining)),
        stopping,
      ]);
      if (stopped !== undefined) return { stopped, scan: last };
    }
  } finally {
    for (const [signal, handler] of handlers) process.off(signal, handler);
  }
}

/** Sends a deep scan request once: sent again, it could prepare a second scan. */
function postDeepScan<T>(
  client: Client,
  ctx: Context,
  action: '' | '/start' | '/cancel',
  body: JSONObject
) {
  return client.fetch<T>(apiUrl(ctx, `/security-reviews/deep-scan${action}`), {
    method: 'POST',
    body,
    retry: { retries: 0 },
    redactQuery: true,
  });
}

function notFound(client: Client, ctx: Context, scanId: string) {
  return fail(client, ctx.json, {
    reason: AGENT_REASON.NOT_FOUND,
    message: `Couldn't find scan ${scanId} in ${ctx.contextName}.`,
    detail:
      'A prepared deep scan that is not started expires after 30 minutes.',
    url: { href: scansUrl(ctx), when: "See the team's scans" },
  });
}

/** A request that got no response, or a server error: the scan may or may not have changed. */
function isUnknownOutcome(error: unknown) {
  return !isAPIError(error) || error.status >= 500;
}

function unknownOutcomeCause(error: unknown) {
  return isAPIError(error)
    ? 'The Vercel API answered with a server error.'
    : 'The request got no response.';
}

function failPrepare(
  client: Client,
  ctx: Context,
  error: unknown,
  target: Target
) {
  const failure = prepareFailure(ctx, error, target);
  if (!failure) {
    return failRequest(
      client,
      ctx,
      error,
      `prepare a deep scan of ${target.subject}`,
      { requiredRoles: PREPARE_ROLES }
    );
  }
  output.debug(error);
  return fail(client, ctx.json, failure);
}

/** What a failed request to prepare a deep scan means, when its status alone doesn't say. */
function prepareFailure(
  ctx: Context,
  error: unknown,
  { subject, body }: Target
): Failure | undefined {
  const status = isAPIError(error) ? error.status : undefined;
  const code = isAPIError(error) ? error.code : undefined;
  if (status === 404 && 'repository' in body) {
    return {
      reason: AGENT_REASON.NOT_FOUND,
      message: `Couldn't prepare a deep scan of ${subject} in ${ctx.contextName}.`,
      detail:
        "Check that deep scans are enabled for the team, that the repository's GitHub account is connected to it, and that the Vercel GitHub App can read the repository.",
    };
  }
  if (status === 404) {
    return {
      reason: AGENT_REASON.NOT_FOUND,
      message: `Couldn't prepare a deep scan of ${subject}. Deep scans aren't enabled for ${ctx.contextName}.`,
    };
  }
  if (status === 409) {
    return {
      reason: AGENT_REASON.CONFLICT,
      message: `Can't prepare a deep scan of ${subject}. A deep scan of it is already running.`,
      url: { href: scansUrl(ctx), when: "See the team's scans" },
    };
  }
  if (status === 429 && code === 'deep_scan_active_limit_reached') {
    return {
      reason: AGENT_REASON.PLAN_LIMIT,
      message: `Can't prepare a deep scan of ${subject}. ${ctx.contextName} already has the maximum number of active deep scans.`,
      detail:
        'Wait for an active deep scan to finish, or cancel one that has not started.',
      retryable: false,
      data: { remote: 'none' },
      url: { href: scansUrl(ctx), when: "See the team's scans" },
    };
  }
  if (isUnknownOutcome(error)) {
    return {
      reason: AGENT_REASON.UNKNOWN_OUTCOME,
      message: `Can't confirm whether a deep scan of ${subject} was prepared. ${unknownOutcomeCause(error)}`,
      retryable: false,
      data: { remote: 'unknown' },
      url: {
        href: scansUrl(ctx),
        when: "Check the team's scans before preparing another",
      },
    };
  }
  return undefined;
}

function failStart(
  client: Client,
  ctx: Context,
  error: unknown,
  scanId: string
) {
  const failure = startFailure(client, ctx, error, scanId);
  if (!failure) {
    return failRequest(client, ctx, error, `start scan ${scanId}`, {
      requiredRoles: START_ROLES,
    });
  }
  output.debug(error);
  return fail(client, ctx.json, failure);
}

/** What a failed request to start a deep scan means, when its status alone doesn't say. */
function startFailure(
  client: Client,
  ctx: Context,
  error: unknown,
  scanId: string
): Failure | undefined {
  const status = isAPIError(error) ? error.status : undefined;
  const code = isAPIError(error) ? error.code : undefined;
  const startStep = (when: string) =>
    scanStep(client, ctx, 'start', scanId, when);
  const inspectStep = (when: string) =>
    scanStep(client, ctx, 'inspect', scanId, when);
  if (status === 402) {
    return {
      reason: AGENT_REASON.PAYMENT_REQUIRED,
      message: `Can't start scan ${scanId}. Vercel Agent usage-based billing isn't enabled for ${ctx.contextName}.`,
      actionRequired: true,
      userActionRequired: true,
      data: { scanId, remote: 'none' },
      url: {
        href: `https://vercel.com/${ctx.team.slug}/~/settings/billing`,
        when: 'A team owner or billing member can enable it',
      },
      next: startStep('Then start the scan'),
    };
  }
  if (status === 404) {
    return {
      reason: AGENT_REASON.NOT_FOUND,
      message: `Couldn't start scan ${scanId}. Deep scans aren't enabled for ${ctx.contextName}.`,
      data: { scanId, remote: 'none' },
    };
  }
  if (status === 409) {
    return {
      reason: AGENT_REASON.CONFLICT,
      message: `Can't start scan ${scanId}. It no longer awaits its start, or another deep scan of the same project or repository started since it was prepared.`,
      data: { scanId, remote: 'none' },
      next: inspectStep('Check the scan'),
    };
  }
  // The API answers this before it starts anything, so the scan did not start.
  if (code === 'security_review_billing_status_unavailable') {
    return {
      reason: AGENT_REASON.API_ERROR,
      message: `Failed to start scan ${scanId}. Vercel Agent usage-based billing couldn't be verified for ${ctx.contextName}.`,
      retryable: true,
      data: { scanId, remote: 'none' },
      next: startStep('Start the scan again'),
    };
  }
  if (isUnknownOutcome(error)) {
    return {
      reason: AGENT_REASON.UNKNOWN_OUTCOME,
      message: `Can't confirm whether scan ${scanId} started. ${unknownOutcomeCause(error)}`,
      retryable: false,
      data: { scanId, remote: 'unknown' },
      next: inspectStep('Check its status'),
    };
  }
  return undefined;
}

function failCancel(
  client: Client,
  ctx: Context,
  error: unknown,
  scanId: string
) {
  const status = isAPIError(error) ? error.status : undefined;
  const inspectStep = (when: string) =>
    scanStep(client, ctx, 'inspect', scanId, when);
  if (status === 404) {
    output.debug(error);
    return fail(client, ctx.json, {
      reason: AGENT_REASON.NOT_FOUND,
      message: `Couldn't cancel scan ${scanId}. Deep scans aren't enabled for ${ctx.contextName}.`,
      data: { scanId, remote: 'none' },
    });
  }
  // The API answers this for a scan it can't cancel, which it leaves alone.
  if (status === 409) {
    output.debug(error);
    return fail(client, ctx.json, {
      reason: AGENT_REASON.CONFLICT,
      message: `Can't cancel scan ${scanId}. It already ended, or it expired before it started.`,
      data: { scanId, remote: 'none' },
      next: inspectStep('Check the scan'),
    });
  }
  if (isUnknownOutcome(error)) {
    output.debug(error);
    return fail(client, ctx.json, {
      reason: AGENT_REASON.UNKNOWN_OUTCOME,
      message: `Can't confirm whether scan ${scanId} was canceled. ${unknownOutcomeCause(error)}`,
      retryable: false,
      data: { scanId, remote: 'unknown' },
      next: inspectStep('Check its status'),
    });
  }
  return failRequest(client, ctx, error, `cancel scan ${scanId}`, {
    requiredRoles: CANCEL_ROLES,
  });
}

function unknownCommand(client: Client, segment: string, argv: string[]) {
  return fail(client, wantsJson(argv), {
    reason: AGENT_REASON.UNKNOWN_COMMAND,
    message: `Unknown command ${segment} for ${getCommandNamePlain('security scans')}.`,
    next: nextStep(client, ['--help'], 'See all commands'),
  });
}

/** Whether argv asks for `--json`, for input no command's options can parse. */
function wantsJson(argv: string[]) {
  try {
    const { flags } = parseArguments(
      argv,
      getFlagsSpecification([jsonOption]),
      { permissive: true }
    );
    return Boolean(flags['--json']);
  } catch {
    return false;
  }
}
