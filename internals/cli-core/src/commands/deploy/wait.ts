import type { Deployment } from '@vercel-internals/types';
import type Client from '../../util/client';
import output from '../../output-manager';
import { outputAgentError } from '../../util/agent-output';
import {
  AGENT_REASON,
  AGENT_STATUS,
  getExitCodeForReason,
} from '../../util/agent-output-constants';
import { BLOCKED_DEPLOYMENT_REASON } from '../../util/deploy/blocked-deployment';
import {
  createStageRecorder,
  formatStageLine,
  stageOf,
  stagesFromDeployment,
  type Stage,
  type StageName,
} from '../../util/deploy/deployment-stages';
import { readEnabledProtection } from '../../util/deploy/get-enabled-protection';
import { printDeploymentStatus } from '../../util/deploy/print-deployment-status';
import { printError } from '../../util/error';
import { ProjectNotFound } from '../../util/errors-ts';
import { parseArguments } from '../../util/get-args';
import getDeployment from '../../util/get-deployment';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { getContextName } from '../../util/get-scope';
import {
  jsonNextStep,
  runWithJsonOutput,
  writeJsonResult,
  type JsonNextStep,
} from '../../util/json-output';
import { printNextSteps } from '../../util/output/next-steps';
import stamp from '../../util/output/stamp';
import {
  parseDeploymentUrl,
  resolveDeploymentUrl,
} from '../../util/parse-deployment-url';
import { parseWait } from '../../util/parse-wait';
import getProjectByNameOrId from '../../util/projects/get-project-by-id-or-name';
import sleep from '../../util/sleep';
import { DeployWaitTelemetryClient } from '../../util/telemetry/commands/deploy/wait';
import { DEFAULT_WAIT_TIMEOUT, waitSubcommand } from './command';
import { getDeploymentOutputJson } from './index';

const POLL_INTERVAL_MS = 2_000;
const MAX_POLL_INTERVAL_MS = 10_000;

/**
 * `vercel deploy wait <deployment>`: waits for a deployment that exists, such
 * as one from `vercel deploy --no-wait`. It only reads the deployment.
 */
export default async function wait(client: Client): Promise<number> {
  // `runWithJsonOutput` writes the error document for an error that `run` throws.
  if (client.argv.includes('--json')) {
    return runWithJsonOutput(client, () => run(client));
  }
  try {
    return await run(client);
  } catch (err) {
    // An error of the API. It says nothing about the deployment.
    printError(err, client);
    return 1;
  }
}

async function run(client: Client): Promise<number> {
  let parsed;
  try {
    parsed = parseArguments(
      client.argv.slice(2),
      getFlagsSpecification(waitSubcommand.options)
    );
  } catch (err) {
    printError(err, client);
    return 2;
  }

  // Positionals start with `wait`, after `deploy` when it was typed.
  const args = parsed.args[0] === 'deploy' ? parsed.args.slice(1) : parsed.args;
  const [, target, ...extra] = args;
  const telemetry = new DeployWaitTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliArgumentDeployment(target);
  telemetry.trackCliOptionTimeout(parsed.flags['--timeout']);
  telemetry.trackCliFlagJson(parsed.flags['--json']);

  if (!target || extra.length > 0) {
    return fail(
      client,
      target ? AGENT_REASON.INVALID_ARGUMENTS : AGENT_REASON.MISSING_ARGUMENTS,
      'vercel deploy wait takes one deployment ID or URL.',
      jsonNextStep(
        client,
        ['deploy', './wait'],
        'To deploy a folder named wait, give its path'
      )
    );
  }
  const timeout = parseWait(
    { '--timeout': parsed.flags['--timeout'] },
    DEFAULT_WAIT_TIMEOUT
  );
  if (typeof timeout === 'string') {
    return fail(client, AGENT_REASON.INVALID_ARGUMENTS, timeout);
  }

  const waitStamp = stamp();
  const deadline = Date.now() + timeout.waitMs;
  const savedTeam = client.config.currentTeam;
  const idOrHost = await resolveDeploymentUrl(client, target);
  const contextName = await getContextName(client);
  // A next command names the deployment by its ID, never by the argument as
  // typed, and names the team that a dashboard URL selected.
  const { scope } = parseDeploymentUrl(target);
  const nextScope =
    scope &&
    client.config.currentTeam !== savedTeam &&
    /^[a-z0-9._-]+$/i.test(scope)
      ? ['--scope', scope]
      : [];

  const showStage = (name: StageName, previous?: Stage) => {
    const line = formatStageLine(name, previous);
    // An agent gets no spinner. Without a terminal on stderr, the spinner
    // prints the line one time. `--json` prints nothing.
    if (output.spinnersHidden) {
      output.print(`${line}\n`);
    } else {
      output.spinner(line, 0);
    }
  };
  const recorder = createStageRecorder({ onStart: showStage });

  let deployment = await getDeployment(client, contextName, idOrHost);
  // The project is read one time at most: for Rolling Releases, and for the
  // Deployment Protection of the JSON result. With a token that cannot read
  // it, the wait goes on and the result has no protection.
  let projectRead: ReturnType<typeof getProjectByNameOrId> | undefined;
  const readProject = async () => {
    projectRead ??= getProjectByNameOrId(client, deployment.projectId ?? '');
    const project = await projectRead.catch(() => undefined);
    return project instanceof ProjectNotFound ? undefined : project;
  };
  // This stage started before the command, so the command cannot time it.
  const first = stageInProgress(deployment);
  if (first) showStage(first);

  let interval = POLL_INTERVAL_MS;
  for (let stage = first; stage; stage = stageInProgress(deployment)) {
    if (stage !== first) recorder.start(stage);
    // As `vercel deploy`: a project with Rolling Releases assigns the aliases
    // later, in the release.
    if (stage === 'aliasing' && (await readProject())?.rollingRelease) break;
    const left = deadline - Date.now();
    if (left <= 0) {
      return fail(
        client,
        AGENT_REASON.TIMEOUT,
        `Waiting for deployment ${deployment.id} timed out after ${timeout.timeout}. The deployment may still be running.`,
        jsonNextStep(
          client,
          ['deploy', 'wait', deployment.id, ...nextScope],
          'Wait for the deployment again'
        )
      );
    }
    await sleep(Math.min(interval, left));
    interval = Math.min(interval * 1.5, MAX_POLL_INTERVAL_MS);
    deployment = await getDeployment(client, contextName, deployment.id);
  }
  output.stopSpinner();

  const failure = failureOf(deployment);
  if (failure) {
    const [reason, verb, hasBuildLogs] = failure;
    return fail(
      client,
      reason,
      `Deployment ${deployment.id} ${verb}.`,
      hasBuildLogs
        ? jsonNextStep(
            client,
            ['inspect', deployment.id, ...nextScope, '--logs'],
            'See the build logs'
          )
        : jsonNextStep(
            client,
            ['inspect', deployment.id, ...nextScope],
            'See the deployment'
          )
    );
  }

  // The times of the API have priority over the stages that the command saw.
  const stages = stagesFromDeployment(deployment);
  for (const stage of recorder.finish()) {
    if (!stages.some(({ name }) => name === stage.name)) stages.push(stage);
  }
  if (parsed.flags['--json']) {
    const project = await readProject();
    return writeJsonResult(client, {
      // The fields of the `vercel deploy` result.
      deployment: {
        ...getDeploymentOutputJson(deployment, client.apiUrl),
        deploymentProtection: project
          ? readEnabledProtection(project, { passport: true }).map(
              ({ id }) => id
            )
          : null,
      },
      outcome: 'deployed',
      stages,
    });
  }

  // The summary of `vercel deploy`, then the deployment URL on stdout.
  const exitCode = await printDeploymentStatus(
    client,
    {
      ...deployment,
      alias: deployment.alias ?? [],
      aliasError: deployment.aliasError as unknown as Error,
      aliasWarning: deployment.aliasWarning ?? undefined,
      target: deployment.target ?? '',
      indications: [],
    },
    waitStamp,
    false,
    false
  );
  client.stdout.write(`https://${deployment.url}\n`);
  return exitCode;
}

/** The stage in progress, or `undefined` when the wait is over. */
function stageInProgress(deployment: Deployment): StageName | undefined {
  // A ready deployment is complete when its aliases are assigned or failed.
  // Its aliases are not assigned when its checks fail.
  return deployment.readyState === 'READY' &&
    (deployment.aliasAssigned ||
      deployment.aliasError ||
      hasFailedChecks(deployment))
    ? undefined
    : stageOf(deployment.readyState);
}

/** The reason and the wording when the wait ends with no success. */
function failureOf(
  deployment: Deployment
): [reason: string, verb: string, hasBuildLogs?: boolean] | undefined {
  if (hasFailedChecks(deployment)) {
    return ['checks_failed', 'did not pass its checks'];
  }
  switch (deployment.readyState) {
    case 'READY':
      // `vercel deploy` also fails when the aliases are not assigned.
      return deployment.aliasError
        ? ['alias_error', 'is ready, but its aliases were not assigned']
        : undefined;
    case 'CANCELED':
      return [AGENT_REASON.DEPLOYMENT_CANCELED, 'was canceled'];
    case 'BLOCKED':
      return [BLOCKED_DEPLOYMENT_REASON, 'is blocked'];
    default:
      return [AGENT_REASON.BUILD_FAILED, 'failed', true];
  }
}

/** The checks failed, as the first or the second Checks API reports it. */
function hasFailedChecks(deployment: Deployment): boolean {
  return (
    deployment.checksConclusion === 'failed' ||
    deployment.checks?.['deployment-alias']?.state === 'failed'
  );
}

/**
 * Reports a failure. An agent or `--json` gets one error document. Other runs
 * get one error line and the command to run next.
 */
function fail(
  client: Client,
  reason: string,
  message: string,
  next?: JsonNextStep
): number {
  output.stopSpinner();
  outputAgentError(client, {
    status: AGENT_STATUS.ERROR,
    reason,
    message,
    ...(next ? { next: [next] } : {}),
  });
  output.error(message);
  if (next) {
    printNextSteps([{ label: next.when ?? 'Next', command: next.command }]);
  }
  return getExitCodeForReason(reason);
}
