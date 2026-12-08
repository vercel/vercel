import chalk from 'chalk';
import { URLSearchParams } from 'url';
import type { Deployment } from '@vercel-internals/types';
import type Client from '../../util/client';
import output from '../../output-manager';
import { withGlobalFlags } from '../../util/agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { validateOptionalIntegerRange } from '../../util/command-validation';
import { getDeploymentByIdOrURL } from '../../util/deploy/get-deployment-by-id-or-url';
import { printError } from '../../util/error';
import { getErrorRecovery } from '../../util/error-recovery';
import { isAPIError } from '../../util/errors-ts';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { writeJsonError } from '../../util/observability/jsonl';
import {
  validateJsonOutput,
  wantsMachineReadableOutput,
} from '../../util/output-format';
import cmd from '../../util/output/cmd';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import table from '../../util/output/table';
import { requireProjectContext } from '../../util/projects/require-project-context';
import { resolveProjectContext } from '../../util/projects/resolve-project-context';
import {
  getCustomEnvironments,
  pickCustomEnvironment,
} from '../../util/target/get-custom-environments';
import { QueuesTelemetryClient } from '../../util/telemetry/commands/queues';
import { listSubcommand } from './command';

const USAGE = 'queues list';
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 1000;

/** A push consumer, as declared in a deployment's build output. */
interface Subscription {
  path?: string;
  service?: string;
  config: {
    type: string;
    topic: string;
    consumer: string;
    maxDeliveries?: number;
    retryAfterSeconds?: number;
    initialDelaySeconds?: number;
    maxConcurrency?: number;
  };
}

/**
 * `GET /v1/queues/consumers`. `trackId` identifies the shared queue the
 * deployment belongs to; it is internal and never printed.
 */
interface ConsumersResponse {
  subscriptions: Subscription[];
  trackId?: string | null;
}

/** `GET /v1/queues/track`: the deployment that currently serves a queue. */
interface LeaderResponse {
  deploymentId: string | null;
}

export interface QueueConsumer {
  consumer: string;
  type: 'push';
  path: string | null;
  service: string | null;
  maxDeliveries: number | null;
  maxConcurrency: number | null;
  retryAfterSeconds: number | null;
  initialDelaySeconds: number | null;
}

export interface QueueTopic {
  topic: string;
  consumers: QueueConsumer[];
}

type Selection =
  | { kind: 'environment'; environment: string }
  | { kind: 'branch'; branch: string }
  | { kind: 'pinned'; deployment: string };

function isJsonOutput(client: Client): boolean {
  return (
    wantsMachineReadableOutput('queues', client.argv) || client.nonInteractive
  );
}

function queuesCommandString(client: Client, command: string): string {
  return withGlobalFlags(client, command, { preserveProject: true });
}

/** Reports a failure with one next step and returns its exit code. */
export function failure(
  client: Client,
  reason: string,
  message: string,
  next: { command: string; when: string },
  exitCode = 1
): number {
  const command = queuesCommandString(client, next.command);
  output.stopSpinner();
  if (isJsonOutput(client)) {
    return writeJsonError(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason,
        message,
        next: [{ ...next, command }],
      },
      exitCode
    );
  }
  output.fatal(message);
  output.print(`\n  ${next.when}:\n    ${cmd(command)}\n`);
  return exitCode;
}

function usageError(client: Client, message: string): number {
  return failure(
    client,
    AGENT_REASON.INVALID_ARGUMENTS,
    message,
    { command: `${USAGE} --help`, when: 'See the supported options' },
    2
  );
}

function reportError(client: Client, err: unknown): number {
  output.stopSpinner();
  if (!isJsonOutput(client)) {
    printError(err, client);
    return 1;
  }
  const apiError = isAPIError(err) ? err : undefined;
  return writeJsonError(
    client,
    {
      status: AGENT_STATUS.ERROR,
      reason: AGENT_REASON.API_ERROR,
      message:
        err instanceof Error ? err.message : "Couldn't list the queue topics.",
      ...(apiError && {
        ...getErrorRecovery(apiError, client),
        data: { httpStatus: apiError.status },
      }),
    },
    1
  );
}

/**
 * Picks the deployment whose queue config is shown, the way `vercel schedules`
 * picks its scope: production by default, a custom environment with
 * `--environment`, or a preview branch with `--git-branch`. `--pinned-deployment`
 * names one deployment and is the only way to see its pinned queues.
 */
function readSelection(flags: {
  '--environment'?: string;
  '--git-branch'?: string;
  '--pinned-deployment'?: string;
}): Selection | string {
  const given = (
    ['--environment', '--git-branch', '--pinned-deployment'] as const
  ).filter(flag => flags[flag] !== undefined);
  if (given.length > 1) {
    return `Use only one of --environment, --git-branch, and --pinned-deployment.`;
  }
  if (flags['--pinned-deployment'] !== undefined) {
    return { kind: 'pinned', deployment: flags['--pinned-deployment'] };
  }
  if (flags['--git-branch'] !== undefined) {
    if (!flags['--git-branch']) return 'Provide a Git branch name.';
    return { kind: 'branch', branch: flags['--git-branch'] };
  }
  const environment = flags['--environment'] ?? 'production';
  if (environment === 'preview') {
    return 'Preview queues belong to a Git branch. Use --git-branch <BRANCH> instead of --environment preview.';
  }
  if (environment === 'development') {
    return 'Development has no deployed queues. Use production, a custom environment, or --git-branch.';
  }
  return { kind: 'environment', environment };
}

function describeSelection(selection: Selection): string {
  switch (selection.kind) {
    case 'environment':
      return selection.environment === 'production'
        ? 'Production'
        : `Environment ${selection.environment}`;
    case 'branch':
      return `Git branch ${selection.branch}`;
    case 'pinned':
      return 'Pinned deployment';
  }
}

type ProjectTargets = Record<string, { id?: string } | undefined>;

async function resolveDeploymentId(
  client: Client,
  link: {
    org: { slug: string };
    project: { id: string; targets?: unknown };
  },
  selection: Selection
): Promise<{ id: string } | { error: string }> {
  if (selection.kind === 'pinned') {
    const deployment: Deployment = await getDeploymentByIdOrURL({
      client,
      contextName: link.org.slug,
      deployIdOrUrl: selection.deployment,
    });
    if (deployment.projectId && deployment.projectId !== link.project.id) {
      return {
        error: `Deployment ${selection.deployment} doesn't belong to this project.`,
      };
    }
    return { id: deployment.id };
  }

  if (selection.kind === 'branch') {
    const query = new URLSearchParams({
      projectId: link.project.id,
      target: 'preview',
      branch: selection.branch,
      state: 'READY',
      limit: '1',
    });
    const { deployments } = await client.fetch<{
      deployments: Array<{ uid: string }>;
    }>(`/v6/deployments?${query}`);
    const [latest] = deployments;
    if (!latest) {
      return {
        error: `No ready preview deployment found for Git branch ${selection.branch}.`,
      };
    }
    return { id: latest.uid };
  }

  const targets = (link.project.targets ?? {}) as ProjectTargets;
  if (selection.environment === 'production') {
    const id = targets.production?.id;
    return id
      ? { id }
      : { error: 'This project has no production deployment yet.' };
  }
  const environment = pickCustomEnvironment(
    await getCustomEnvironments(client, link.project.id),
    selection.environment
  );
  if (!environment) {
    return {
      error: `Environment ${selection.environment} must be production or a custom environment name or ID.`,
    };
  }
  const id = targets[environment.id]?.id;
  return id
    ? { id }
    : {
        error: `Environment ${environment.slug} has no deployment yet.`,
      };
}

function nullable<T>(value: T | undefined): T | null {
  return value === undefined ? null : value;
}

/** Groups push subscriptions by topic, sorted by topic then consumer. */
export function groupTopics(subscriptions: Subscription[]): QueueTopic[] {
  const topics = new Map<string, QueueConsumer[]>();
  for (const { path, service, config } of subscriptions) {
    if (!config?.topic) continue;
    const consumers = topics.get(config.topic) ?? [];
    consumers.push({
      consumer: config.consumer,
      type: 'push',
      path: nullable(path),
      service: nullable(service),
      maxDeliveries: nullable(config.maxDeliveries),
      maxConcurrency: nullable(config.maxConcurrency),
      retryAfterSeconds: nullable(config.retryAfterSeconds),
      initialDelaySeconds: nullable(config.initialDelaySeconds),
    });
    topics.set(config.topic, consumers);
  }
  return [...topics.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([topic, consumers]) => ({
      topic,
      consumers: consumers.sort((a, b) => a.consumer.localeCompare(b.consumer)),
    }));
}

function formatConsumerPaths(consumers: QueueConsumer[]): string {
  const labels = consumers.map(
    ({ path, service, consumer }) =>
      `${service ? `${service}: ` : ''}${path ?? consumer}`
  );
  return labels.length > 2
    ? `${labels.slice(0, 2).join(', ')}, +${labels.length - 2}`
    : labels.join(', ');
}

function formatTopics(topics: QueueTopic[]): string {
  const rows = [
    ['Topic', 'Consumers', 'Paths'].map(header => chalk.dim(header)),
    ...topics.map(({ topic, consumers }) => [
      chalk.bold(topic),
      `${consumers.length} push`,
      formatConsumerPaths(consumers),
    ]),
  ];
  return table(rows, { hsep: 3 })
    .split('\n')
    .map(line => `  ${line}`.trimEnd())
    .join('\n');
}

/** `vercel queues list` */
export default async function list(
  client: Client,
  argv: string[]
): Promise<number> {
  let parsed;
  try {
    parsed = parseArguments(
      argv,
      getFlagsSpecification(listSubcommand.options)
    );
  } catch (err) {
    return usageError(client, err instanceof Error ? err.message : String(err));
  }
  const { args, flags } = parsed;
  new QueuesTelemetryClient({
    opts: { store: client.telemetryEventStore },
  }).trackListOptions(flags);

  const format = validateJsonOutput(flags);
  if (!format.valid) return usageError(client, format.error);
  const asJson = format.jsonOutput || client.nonInteractive;

  if (args.length > 0) return usageError(client, 'Expected no arguments.');
  const limit = validateOptionalIntegerRange(flags['--limit'], {
    flag: '--limit',
    min: 1,
    max: MAX_LIMIT,
  });
  if (!limit.valid) return usageError(client, limit.message);
  const selection = readSelection(flags);
  if (typeof selection === 'string') return usageError(client, selection);

  const link = isJsonOutput(client)
    ? await resolveProjectContext({
        client,
        projectNotFoundHandling: 'return',
        quiet: true,
      })
    : await requireProjectContext(client, 'queues');
  if (typeof link === 'number') return link;
  if (link.status === 'error') return link.exitCode;
  if (link.status !== 'linked') {
    return failure(
      client,
      AGENT_REASON.NOT_LINKED,
      'No linked project found.',
      {
        command: 'link',
        when: 'Link this directory to a project',
      }
    );
  }
  client.config.currentTeam =
    link.org.type === 'team' ? link.org.id : undefined;

  try {
    if (!asJson) output.spinner('Fetching queue topics');
    const resolved = await resolveDeploymentId(client, link, selection);
    if ('error' in resolved) {
      return failure(client, AGENT_REASON.NOT_FOUND, resolved.error, {
        command: USAGE,
        when: 'List the topics in production',
      });
    }

    const fetchConsumers = (deploymentId: string) =>
      client.fetch<ConsumersResponse>(
        `/v1/queues/consumers?${new URLSearchParams({
          deploymentId,
          teamId: link.org.id,
          project: link.project.id,
        })}`
      );

    // The newest deployment of an environment or branch may not be the one
    // serving it (it can be canceled, or rolled back). Follow the queue to
    // its current deployment, the one `vercel schedules` fires into.
    let deploymentId = resolved.id;
    let response = await fetchConsumers(deploymentId);
    if (selection.kind !== 'pinned' && response.trackId) {
      // A shared queue that hasn't been created yet has no current
      // deployment; keep the selected one.
      const leader = await client
        .fetch<LeaderResponse>(
          `/v1/queues/track?${new URLSearchParams({
            trackId: response.trackId,
            teamId: link.org.id,
            project: link.project.id,
          })}`
        )
        .catch((err: unknown) => {
          if (isAPIError(err) && err.status === 404) return null;
          throw err;
        });
      if (leader?.deploymentId && leader.deploymentId !== deploymentId) {
        deploymentId = leader.deploymentId;
        response = await fetchConsumers(deploymentId);
      }
    }
    output.stopSpinner();

    const all = groupTopics(response.subscriptions ?? []);
    const topics = all.slice(0, limit.value ?? DEFAULT_LIMIT);
    const deployment = {
      id: deploymentId,
      pinned: selection.kind === 'pinned',
    };

    if (asJson) {
      client.stdout.write(
        `${JSON.stringify({ deployment, topics, total: all.length }, null, 2)}\n`
      );
      return 0;
    }

    printAlignedLabel('Project', `${link.org.slug}/${link.project.name}`);
    printAlignedLabel(
      'Queues',
      selection.kind === 'pinned'
        ? `${describeSelection(selection)} ${deploymentId}`
        : `${describeSelection(selection)} (${deploymentId})`
    );

    if (all.length === 0) {
      output.print('\n  No queue topics are configured on this deployment.\n');
      return 0;
    }

    client.stdout.write(`\n${formatTopics(topics)}\n\n`);
    if (topics.length < all.length) {
      output.print(
        `  Showing ${topics.length} of ${all.length} topics. Use --limit to show more.\n`
      );
    }
    return 0;
  } catch (err) {
    return reportError(client, err);
  }
}
