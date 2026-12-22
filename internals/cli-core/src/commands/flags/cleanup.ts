import chalk from 'chalk';
import ms from 'ms';
import plural from 'pluralize';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { canPromptOnTerminal } from '../../util/can-prompt';
import { isPromptCanceledError } from '../../util/input/prompt-cancellation';
import { getCommandName, packageName } from '../../util/pkg-name';
import {
  buildCommandWithGlobalFlags,
  outputAgentError,
} from '../../util/agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import formatTable from '../../util/format-table';
import stamp from '../../util/output/stamp';
import { remoteText } from '../../util/output/remote-text';
import output from '../../output-manager';
import sleep from '../../util/sleep';
import { isAPIError } from '../../util/errors-ts';
import {
  getCleanupCommand,
  hasPendingPullRequest,
} from '../../util/flags/cleanup-commands';
import { getFlagDashboardUrl } from '../../util/flags/dashboard-url';
import { getFlag } from '../../util/flags/get-flags';
import { formatRepository } from '../../util/git/connected-repository';
import {
  getFlagCleanup,
  getFlagCleanupRun,
  startFlagCleanup,
} from '../../util/flags/flag-cleanup';
import { quoteArg } from '../../util/flags/quote-arg';
import { formatVariantValue } from '../../util/flags/resolve-variant';
import type {
  Flag,
  FlagCleanup,
  FlagCleanupCheck,
  FlagCleanupRecommendation,
  FlagCleanupReplacement,
  FlagCleanupRun,
  FlagCleanupStep,
} from '../../util/flags/types';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { formatProject } from '../../util/projects/format-project';
import { FlagsCleanupTelemetryClient } from '../../util/telemetry/commands/flags/cleanup';
import { cleanupSubcommand } from './command';
import { getLinkedFlagsProject, getProjectNameFromFlags } from './project';

const DEFAULT_WAIT_TIMEOUT = '15m';
const WAIT_POLL_INTERVAL_MS = 5_000;

interface Recommendation extends FlagCleanupRecommendation {
  command: string | null;
  when: string | null;
}

export default async function cleanup(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetryClient = new FlagsCleanupTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(cleanupSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const { args, flags } = parsedArgs;
  const [flagArg] = args;
  const json = flags['--json'] as boolean | undefined;
  const useVercelAgent = flags['--vercel-agent'] as boolean | undefined;
  const force = flags['--force'] as boolean | undefined;
  const wait = flags['--wait'] as boolean | undefined;
  const timeoutArg = flags['--timeout'] as string | undefined;
  const projectName = getProjectNameFromFlags(flags);

  if (!flagArg) {
    outputAgentError(client, {
      status: AGENT_STATUS.ERROR,
      reason: AGENT_REASON.MISSING_ARGUMENTS,
      message: 'Missing required argument: flag.',
      next: [
        {
          command: buildCommandWithGlobalFlags(
            client.argv,
            'flags cleanup <FLAG>'
          ),
          when: 'Replace <FLAG> with a flag slug or ID from `flags list`',
        },
      ],
    });
    output.error(
      `Missing required argument: flag. Usage: ${getCommandName('flags cleanup <flag>')}`
    );
    return 2;
  }

  telemetryClient.trackCliArgumentFlag(flagArg);
  telemetryClient.trackCliOptionProject(projectName);
  telemetryClient.trackCliFlagJson(json);
  telemetryClient.trackCliFlagVercelAgent(useVercelAgent);
  telemetryClient.trackCliFlagForce(force);
  telemetryClient.trackCliFlagWait(wait);
  telemetryClient.trackCliOptionTimeout(timeoutArg);

  if (timeoutArg !== undefined && !wait) {
    output.error('--timeout requires --wait.');
    return 2;
  }
  const timeout = ms(timeoutArg ?? DEFAULT_WAIT_TIMEOUT);
  if (typeof timeout !== 'number' || timeout <= 0) {
    output.error(
      `Invalid timeout "${timeoutArg}". Pass a duration such as 10m or 1h.`
    );
    return 2;
  }

  const link = await getLinkedFlagsProject(client, projectName);
  if (link.status === 'error') {
    return link.exitCode;
  } else if (link.status === 'not_linked') {
    outputAgentError(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.NOT_LINKED,
        message:
          "Your codebase isn't linked to a project on Vercel. Pass --project, or link it first.",
        next: [
          {
            command: buildCommandWithGlobalFlags(client.argv, 'link'),
            when: 'link the project',
          },
        ],
      },
      1
    );
    output.error(
      `Your codebase isn't linked to a project on Vercel. Pass --project <name>, or run ${getCommandName('link')} to link it.`
    );
    return 1;
  }

  client.config.currentTeam =
    link.org.type === 'team' ? link.org.id : undefined;

  const { project, org } = link;
  const checkStamp = stamp();

  let flag: Flag;
  try {
    flag = await getFlag(client, project.id, flagArg);
  } catch (err) {
    printError(err);
    return 1;
  }

  const printContext = { slug: flag.slug, wait: Boolean(wait) };
  const printedSteps = new Set<string>();
  if (!json) {
    output.spinner(`Checking ${flag.slug} for cleanup`);
  }
  let cleanup: FlagCleanup;
  try {
    cleanup = await getFlagCleanup(client, project.id, flag.id);
  } catch (err) {
    if (isAPIError(err) && err.status === 404) {
      output.error("Flag cleanup isn't available for this team yet.");
      return 1;
    }
    printError(err);
    return 1;
  } finally {
    output.stopSpinner();
  }

  let startedRun: FlagCleanupRun | null = null;
  // Vercel Agent already opened a pull request: show it, and only start a new
  // run after a confirmation or with --force.
  const existingRun =
    useVercelAgent && !force && cleanup.run?.result?.pullRequestUrl
      ? cleanup.run
      : null;
  if (useVercelAgent && !existingRun) {
    const run = await startVercelAgentCleanup(
      client,
      project.id,
      flag,
      cleanup.run,
      json
    );
    if (typeof run === 'number') {
      return run;
    }
    startedRun = run;
    cleanup = withStartedRun(cleanup, run);
  }

  let exitCode = 0;
  if (wait) {
    const waited = await waitForRun(client, project.id, flag, cleanup, {
      timeout,
      json,
      printedSteps,
    });
    cleanup = waited.cleanup;
    exitCode = waited.exitCode;
  }

  if (json) {
    const recommendations = formatRecommendations(client, flag, cleanup);
    if (existingRun) {
      recommendations.push(getRetryRecommendation(client, flag.slug));
    }
    client.stdout.write(
      `${JSON.stringify(
        {
          flag: {
            id: flag.id,
            slug: flag.slug,
            kind: flag.kind,
            state: flag.state,
            permanent: flag.permanent ?? false,
            description: flag.description ?? null,
            url: getFlagDashboardUrl(org.slug, project.name, flag.slug),
          },
          project: {
            id: project.id,
            name: project.name,
            repository: formatRepository(project.link),
          },
          ready: cleanup.ready,
          checks: cleanup.checks,
          replacement: cleanup.replacement,
          run: cleanup.run,
          ...(startedRun
            ? { outcome: 'started' }
            : existingRun
              ? { outcome: 'unchanged' }
              : {}),
          recommendations,
          next: recommendations.flatMap(({ command, when }) =>
            command ? [when ? { command, when } : { command }] : []
          ),
        },
        null,
        2
      )}\n`
    );
    return exitCode;
  }

  output.log(
    `Cleanup checks for ${chalk.bold(flag.slug)} in ${formatProject(org.slug, project.name)} ${chalk.gray(checkStamp())}`
  );
  client.stdout.write(`\n${formatChecksTable(cleanup.checks)}\n`);
  printSummary(cleanup);
  const isNewRun = startedRun !== null && cleanup.run?.status === 'running';
  if (!isNewRun) {
    printVercelAgent(client, cleanup.run, false, printContext, printedSteps);
  }

  // Offer the choice between cleaning up by hand and starting Vercel Agent.
  // Without a terminal, both stay in the next steps instead.
  let choice: CleanupChoice | null = null;
  if (existingRun && canPromptOnTerminal(client)) {
    output.print('\n');
    try {
      const retry = await client.withEscapePromptCancellation(() =>
        client.input.confirm(
          'Vercel Agent already opened a pull request for this flag. Start a new cleanup?',
          false
        )
      );
      if (retry) {
        choice = 'agent';
      }
    } catch (err) {
      if (isPromptCanceledError(err)) {
        output.print('  Canceled.\n');
        return 0;
      }
      throw err;
    }
  } else if (
    !useVercelAgent &&
    canPromptOnTerminal(client) &&
    cleanup.recommendations.some(
      recommendation => recommendation.action === 'start_agent_cleanup'
    )
  ) {
    output.print('\n');
    try {
      choice = await promptCleanupChoice(client, flag.slug, cleanup.ready);
    } catch (err) {
      if (isPromptCanceledError(err)) {
        output.print('  Canceled.\n');
        return 0;
      }
      throw err;
    }
  }

  if (choice === 'agent') {
    const run = await startVercelAgentCleanup(
      client,
      project.id,
      flag,
      cleanup.run,
      json
    );
    if (typeof run === 'number') {
      return run;
    }
    startedRun = run;
    cleanup = withStartedRun(cleanup, run);
    if (wait) {
      const waited = await waitForRun(client, project.id, flag, cleanup, {
        timeout,
        json,
        printedSteps,
      });
      cleanup = waited.cleanup;
      exitCode = waited.exitCode;
      if (cleanup.run?.status !== 'running') {
        printVercelAgent(
          client,
          cleanup.run,
          false,
          printContext,
          printedSteps
        );
      }
    }
  }

  const recommendations = formatRecommendations(client, flag, cleanup).filter(
    recommendation =>
      choice !== 'manual' || recommendation.action !== 'start_agent_cleanup'
  );
  if (existingRun && !startedRun) {
    recommendations.push(getRetryRecommendation(client, flag.slug));
  }
  if (startedRun && cleanup.run?.status === 'running') {
    printVercelAgent(client, cleanup.run, true, printContext, printedSteps);
  }
  printRecommendations(recommendations);
  if (startedRun && (!client.stdout.isTTY || client.nonInteractive)) {
    client.stdout.write(`${startedRun.id}\n`);
  }

  return exitCode;
}

type CleanupChoice = 'manual' | 'agent';

async function promptCleanupChoice(
  client: Client,
  slug: string,
  ready: boolean
): Promise<CleanupChoice> {
  return client.withEscapePromptCancellation(() =>
    client.input.select<CleanupChoice>({
      message: `How do you want to clean up ${slug}?`,
      choices: [
        {
          name: 'Manually',
          value: 'manual',
          description: ready
            ? 'Show the steps to remove the flag from code'
            : 'Show what to review before removing the flag',
        },
        {
          name: 'With Vercel Agent',
          value: 'agent',
          description: ready
            ? 'Vercel Agent removes the flag from code and opens a pull request'
            : 'Vercel Agent verifies the safe value, removes the flag from code, and opens a pull request',
        },
      ],
    })
  );
}

/**
 * Starts a Vercel Agent cleanup run, or returns the exit code when it can't
 * start: a run is already running, or the request failed.
 */
async function startVercelAgentCleanup(
  client: Client,
  projectId: string,
  flag: Flag,
  latestRun: FlagCleanupRun | null,
  json: boolean | undefined
): Promise<FlagCleanupRun | number> {
  if (latestRun?.status === 'running') {
    output.error(
      `A Vercel Agent cleanup is already running for this flag. Run ${getCommandName(`flags cleanup ${quoteArg(flag.slug)}`)} to check on it.`
    );
    return 1;
  }

  try {
    if (!json) {
      output.spinner(`Starting Vercel Agent cleanup for ${flag.slug}`);
    }
    // A completed run would be returned as is, so asking for a new cleanup
    // after one finished has to force a new run.
    const started = await startFlagCleanup(client, projectId, flag.id, {
      force: latestRun?.status === 'completed',
    });
    return await withRunSteps(client, projectId, flag.id, started);
  } catch (err) {
    printError(err);
    return 1;
  } finally {
    output.stopSpinner();
  }
}

/**
 * Starting a run answers without its steps, so load them for the started run.
 * The steps are only for display: any failure keeps the run as started.
 */
async function withRunSteps(
  client: Client,
  projectId: string,
  flagId: string,
  run: FlagCleanupRun
): Promise<FlagCleanupRun> {
  if (run.steps && run.steps.length > 0) {
    return run;
  }
  try {
    const latest = await getFlagCleanupRun(client, projectId, flagId);
    return latest?.id === run.id ? { ...run, ...latest } : run;
  } catch (err) {
    output.debug(
      `Could not load the steps of the cleanup run: ${err instanceof Error ? err.message : String(err)}`
    );
    return run;
  }
}

/**
 * The checklist with the run that just started. Starting a run doesn't
 * change the checks, so the only next step is to check on the run later.
 */
function withStartedRun(
  cleanup: FlagCleanup,
  run: FlagCleanupRun
): FlagCleanup {
  return {
    ...cleanup,
    run,
    recommendations: [
      {
        action: 'wait',
        message:
          'Vercel Agent cleanup is running. Check again later for its pull request.',
      },
    ],
  };
}

/**
 * Polls the latest cleanup run until it finishes or `timeout` passes, then
 * loads the checklist again so the next steps match the finished run. Exits
 * 1 when the run failed or the wait timed out, like `inspect --wait`.
 */
async function waitForRun(
  client: Client,
  projectId: string,
  flag: Flag,
  cleanup: FlagCleanup,
  {
    timeout,
    json,
    printedSteps,
  }: { timeout: number; json: boolean | undefined; printedSteps: Set<string> }
): Promise<{ cleanup: FlagCleanup; exitCode: number }> {
  let run = cleanup.run;
  if (run?.status !== 'running') {
    return { cleanup, exitCode: run?.status === 'failed' ? 1 : 0 };
  }

  const until = Date.now() + timeout;
  const reportProgress = createProgressReporter(client, printedSteps);
  if (!json) {
    reportProgress(run);
  }
  try {
    while (run?.status === 'running') {
      if (Date.now() >= until) {
        output.stopSpinner();
        output.warning(
          `Stopped waiting after ${ms(timeout, { long: true })}. Vercel Agent cleanup is still running. Run ${getCommandName(`flags cleanup ${quoteArg(flag.slug)} --wait`)} to keep waiting.`
        );
        return { cleanup: { ...cleanup, run }, exitCode: 1 };
      }
      await sleep(WAIT_POLL_INTERVAL_MS);
      run = await getFlagCleanupRun(client, projectId, flag.id);
      if (!json && run?.status === 'running') {
        reportProgress(run);
      }
    }
  } catch (err) {
    output.stopSpinner();
    printError(err);
    return { cleanup: { ...cleanup, run }, exitCode: 1 };
  } finally {
    output.stopSpinner();
  }

  // GET /cleanup leaves the steps out of a failed run, so the polled run
  // stays the source of truth for the run it describes.
  let finished: FlagCleanup = { ...cleanup, run };
  try {
    const reloaded = await getFlagCleanup(client, projectId, flag.id);
    finished = {
      ...reloaded,
      run: run && reloaded.run?.id === run.id ? run : reloaded.run,
    };
  } catch (err) {
    output.debug(
      `Could not reload the flag cleanup: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  return { cleanup: finished, exitCode: run?.status === 'failed' ? 1 : 0 };
}

/**
 * Reports a running run's progress: each completed step once, and the
 * current phase. A rich terminal shows it on a spinner. Anywhere else, one
 * plain line is printed per phase change, so polling doesn't repeat lines.
 */
function createProgressReporter(client: Client, printedSteps: Set<string>) {
  const rich = isRichPresentation(client);
  let lastKey: string | undefined;
  return (run: FlagCleanupRun) => {
    for (const step of run.steps ?? []) {
      if (step.status === 'completed' && !printedSteps.has(step.id)) {
        printedSteps.add(step.id);
        output.print(`${formatStep(step, rich)}\n`);
      }
    }
    if (rich) {
      output.spinner(getWaitMessage(run));
      return;
    }
    const running = run.steps?.find(step => step.status === 'running');
    const key = run.phase ?? running?.id ?? 'waiting';
    if (key !== lastKey) {
      lastKey = key;
      output.print(
        `${run.phase ? `Vercel Agent cleanup: ${run.phase.replace(/_/g, ' ')}` : getWaitMessage(run)}\n`
      );
    }
  };
}

function getRetryRecommendation(client: Client, slug: string): Recommendation {
  return {
    action: 'start_agent_cleanup',
    message: 'Start a new Vercel Agent cleanup instead.',
    command: buildCommandWithGlobalFlags(
      client.argv,
      `flags cleanup ${quoteArg(slug)} --vercel-agent --force`,
      packageName,
      { preserveProject: true }
    ),
    when: 'Only if the existing pull request should be replaced',
  };
}

function formatRecommendations(
  client: Client,
  flag: Flag,
  cleanup: FlagCleanup
): Recommendation[] {
  const pendingPullRequest = hasPendingPullRequest(cleanup);
  const recommendations = [...cleanup.recommendations];
  if (
    cleanup.run?.phase === 'removed' &&
    !recommendations.some(({ action }) => action === 'archive')
  ) {
    recommendations.push({
      action: 'archive',
      message: 'The flag is removed from code. Archive it.',
    });
  }
  return recommendations.map((recommendation): Recommendation => {
    const { args: commandArgs, when } = getCleanupCommand(recommendation, {
      slug: flag.slug,
      state: flag.state,
      checks: cleanup.checks,
      pendingPullRequest,
    });
    return {
      ...recommendation,
      command: commandArgs
        ? buildCommandWithGlobalFlags(
            client.argv,
            commandArgs.map(quoteArg).join(' '),
            packageName,
            { preserveProject: true }
          )
        : null,
      when: when ?? null,
    };
  });
}

function formatChecksTable(checks: FlagCleanupCheck[]): string {
  return formatTable(
    ['Check', 'Status', 'Result'],
    ['l', 'l', 'l'],
    [
      {
        rows: checks.map(check => [
          chalk.bold(formatCheckName(check.id)),
          formatCheckStatus(check.status),
          check.message,
        ]),
      },
    ]
  );
}

function printSummary(result: FlagCleanup) {
  output.print('\n');
  if (result.ready) {
    output.print(
      `  Ready for cleanup.${result.replacement ? ` Replace the flag with ${formatReplacement(result.replacement)}.` : ''}\n`
    );
    return;
  }

  const pending = result.checks.filter(check => check.status !== 'passed');
  output.warning(
    `Not ready for cleanup: ${plural('check', pending.length, true)} did not pass.`
  );
  if (result.replacement) {
    output.print(
      `  ${result.replacement.source === 'production' ? 'Production serves' : 'Code defaults to'} ${formatReplacement(result.replacement)}.\n`
    );
  }
}

function printVercelAgent(
  client: Client,
  run: FlagCleanupRun | null,
  started: boolean,
  { slug, wait }: { slug: string; wait: boolean },
  printedSteps: Set<string> = new Set()
) {
  if (!run) {
    return;
  }

  const rich = isRichPresentation(client);
  output.print('\n');
  if (started) {
    output.print('  Started Vercel Agent cleanup.\n');
    printAlignedLabel('Run ID', run.id);
    printSteps(run.steps, rich, printedSteps);
    if (!wait) {
      output.print(
        `  Run ${chalk.cyan(buildCommandWithGlobalFlags(client.argv, `flags cleanup ${quoteArg(slug)} --wait`, packageName, { preserveProject: true }))} to follow it.\n`
      );
    }
    return;
  }

  if (run.status === 'failed' || run.phase === 'failed') {
    const failedStep = run.steps?.find(step => step.status === 'failed');
    output.print(
      failedStep
        ? `${formatStep(failedStep, rich)}\n`
        : '  Vercel Agent cleanup failed.\n'
    );
    output.print(
      `  Run ${chalk.cyan(buildCommandWithGlobalFlags(client.argv, `flags cleanup ${quoteArg(slug)} --vercel-agent`, packageName, { preserveProject: true }))} to try again.\n`
    );
    return;
  }

  printSteps(run.steps, rich, printedSteps);
  const pullRequestUrl = run.result?.pullRequestUrl;
  const pullRequest = pullRequestUrl ? remoteText(pullRequestUrl) : null;
  switch (run.phase) {
    case 'pull_request_open':
      printAlignedLabel(
        'Vercel Agent',
        pullRequest ? `Opened ${pullRequest}` : 'Pull request open'
      );
      return;
    case 'pull_request_merged':
      printAlignedLabel(
        'Vercel Agent',
        pullRequest ? `Merged ${pullRequest}` : 'Pull request merged'
      );
      return;
    case 'removed':
      printAlignedLabel(
        'Vercel Agent',
        pullRequest
          ? `Merged ${pullRequest}, flag removed from code`
          : 'Flag removed from code'
      );
      return;
    case 'blocked':
      printAlignedLabel(
        'Vercel Agent',
        `Cleanup blocked, no pull request opened${run.result?.reason ? `: ${remoteText(run.result.reason)}` : ''}`
      );
      return;
  }

  printAlignedLabel(
    'Vercel Agent',
    pullRequest
      ? `Opened ${pullRequest}`
      : run.status === 'running'
        ? 'Cleanup running'
        : 'Last cleanup finished without a pull request'
  );
  if (run.status === 'completed' && !pullRequestUrl && run.result) {
    output.print(
      `  Vercel Agent finished without a pull request: ${remoteText(run.result.reason)}\n`
    );
  }
}

/** Rich presentation needs a terminal that animates and a person at it. */
function isRichPresentation(client: Client): boolean {
  return (
    Boolean(client.stderr.isTTY) &&
    process.env.TERM !== 'dumb' &&
    !client.nonInteractive &&
    !output.spinnersHidden
  );
}

function printSteps(
  steps: FlagCleanupStep[] | null | undefined,
  rich: boolean,
  printedSteps: Set<string>
) {
  for (const step of steps ?? []) {
    if (!printedSteps.has(step.id)) {
      output.print(`${formatStep(step, rich)}\n`);
    }
  }
}

function formatDuration(milliseconds: number): string {
  if (milliseconds < 1000) {
    return `${milliseconds}ms`;
  }
  const totalSeconds = Math.round(milliseconds / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [
    hours ? `${hours}h` : '',
    minutes ? `${minutes}m` : '',
    seconds || totalSeconds === 0 ? `${seconds}s` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

const STEP_STATUS_LABEL: Record<FlagCleanupStep['status'], string> = {
  pending: 'Pending',
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
  skipped: 'Skipped',
};

function formatStep(step: FlagCleanupStep, rich: boolean): string {
  const title = remoteText(step.title);
  const duration =
    step.startedAt !== undefined && step.completedAt !== undefined
      ? formatDuration(Math.max(0, step.completedAt - step.startedAt))
      : null;
  if (!rich) {
    return `${STEP_STATUS_LABEL[step.status]}: ${title}${duration ? ` (${duration})` : ''}`;
  }
  const timing = duration ? ` ${chalk.gray(`(${duration})`)}` : '';
  switch (step.status) {
    case 'completed':
      return `  ${chalk.green('✓')} ${title}${timing}`;
    case 'failed':
      return `  ${chalk.red('✗')} ${title} failed${timing}`;
    case 'skipped':
      return chalk.gray(`  - ${title} (skipped)`);
    case 'running':
      return `  ${chalk.cyan('●')} ${title}`;
    case 'pending':
      return chalk.gray(`  ○ ${title}`);
  }
}

function getWaitMessage(run: FlagCleanupRun | null): string {
  const steps = run?.steps;
  const index = steps ? steps.findIndex(step => step.status === 'running') : -1;
  if (!steps || index === -1) {
    return 'Waiting for Vercel Agent cleanup to finish';
  }
  return `${index + 1}/${steps.length} ${remoteText(steps[index].title)}`;
}

function printRecommendations(recommendations: Recommendation[]) {
  if (recommendations.length === 0) {
    return;
  }

  output.print(`\n  Next steps:\n`);
  for (const recommendation of recommendations) {
    const when = recommendation.when
      ? chalk.gray(` (${recommendation.when})`)
      : '';
    output.print(`    ${recommendation.message}${when}\n`);
    for (const [index, step] of (recommendation.steps ?? []).entries()) {
      output.print(`      ${index + 1}. ${step}\n`);
    }
    if (recommendation.command) {
      output.print(`      ${chalk.cyan(recommendation.command)}\n`);
    }
  }
}

function formatReplacement(replacement: FlagCleanupReplacement): string {
  const value = remoteText(formatVariantValue(replacement.value));
  return replacement.label
    ? `${value} (${remoteText(replacement.label)})`
    : value;
}

function formatCheckName(id: FlagCleanupCheck['id']): string {
  switch (id) {
    case 'intent':
      return 'Intent';
    case 'configuration':
      return 'Configuration';
    case 'archived-state':
      return 'State';
    case 'deployment':
      return 'Deployment';
    case 'evaluations':
      return 'Evaluations';
  }
}

function formatCheckStatus(status: FlagCleanupCheck['status']): string {
  switch (status) {
    case 'passed':
      return chalk.green('passed');
    case 'warning':
      return chalk.yellow('warning');
    case 'unavailable':
      return chalk.gray('unavailable');
  }
}
