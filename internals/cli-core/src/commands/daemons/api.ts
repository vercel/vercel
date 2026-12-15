import chalk from 'chalk';
import ms from 'ms';
import type { Project } from '@vercel-internals/types';
import type Client from '../../util/client';
import output from '../../output-manager';
import { withGlobalFlags } from '../../util/agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { printError } from '../../util/error';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import {
  validateJsonOutput,
  wantsMachineReadableOutput,
} from '../../util/output-format';
import cmd from '../../util/output/cmd';
import table from '../../util/output/table';
import { requireProjectContext } from '../../util/projects/require-project-context';
import { resolveProjectContext } from '../../util/projects/resolve-project-context';
import { writeJsonError } from '../../util/observability/jsonl';
import { isAPIError } from '../../util/errors-ts';
import { getErrorRecovery } from '../../util/error-recovery';
import { DaemonsTelemetryClient } from '../../util/telemetry/commands/daemons';
import { quoteArg } from '../../util/flags/quote-arg';
import {
  getCustomEnvironments,
  pickCustomEnvironment,
} from '../../util/target/get-custom-environments';
import type arg from 'arg';
import type { CommandOption } from '../help';

export function isJsonOutput(client: Client): boolean {
  return (
    wantsMachineReadableOutput('daemons', client.argv) || client.nonInteractive
  );
}

/** Reports thrown errors using the command's selected output format. */
export function reportError(
  client: Client,
  err: unknown,
  exitCode = 1
): number {
  if (!isJsonOutput(client)) {
    printError(err, client);
    return exitCode;
  }
  const apiError = isAPIError(err) ? err : undefined;
  const reason =
    exitCode === 2 ? AGENT_REASON.INVALID_ARGUMENTS : AGENT_REASON.API_ERROR;
  const message =
    exitCode === 2 && err instanceof Error
      ? err.message
      : "Couldn't complete the daemon command.";
  return writeJsonError(
    client,
    {
      status: AGENT_STATUS.ERROR,
      reason,
      message,
      ...(apiError && {
        ...getErrorRecovery(apiError, client),
        data: { httpStatus: apiError.status },
      }),
    },
    exitCode
  );
}

export interface DaemonInstance {
  id: string;
  region: string;
  startedAt: string;
  alive?: boolean;
  image?: string;
  lastCheckedAt?: string;
  memoryMiB?: number;
  stoppedAt?: string;
  process?: { crashLooping: boolean; restarts: number; lastExitCode?: number };
}

export interface Daemon {
  name: string;
  status: string;
  updatedAt: string;
  deploymentId?: string;
  config?: {
    instances: number | Record<string, number>;
    configuredInstances?: number | Record<string, number>;
    image?: { requested: string; resolved: string };
    resources?: { requests: { memory: string } };
  };
  instances: { desired: number; ready: number; items: DaemonInstance[] };
}

type DaemonConfig = NonNullable<Daemon['config']>;

/**
 * A daemon from an API that still uses the `replicas` names.
 * Remove when vercel/api#100122 is deployed.
 */
interface LegacyDaemon extends Omit<Daemon, 'config' | 'instances'> {
  config?: Omit<DaemonConfig, 'instances' | 'configuredInstances'> & {
    replicas: DaemonConfig['instances'];
    configuredReplicas?: DaemonConfig['configuredInstances'];
  };
  replicas: Daemon['instances'];
}

function toDaemon(daemon: Daemon | LegacyDaemon): Daemon {
  if (!('replicas' in daemon)) return daemon;
  const { replicas: instances, config, ...rest } = daemon;
  if (!config) return { ...rest, instances };
  const { replicas, configuredReplicas, ...restConfig } = config;
  return {
    ...rest,
    config: {
      ...restConfig,
      instances: replicas,
      configuredInstances: configuredReplicas,
    },
    instances,
  };
}

export const DAEMON_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/;

/**
 * The environment whose daemons a command reads or changes. `name` is the
 * custom environment's slug, or its ID when the slug isn't a plain identifier,
 * so it is safe in output and in commands.
 */
export type DaemonEnvironment =
  | { type: 'production' }
  | { type: 'custom'; id: string; name: string };

/** The environment's name in prose and JSON: `production` or its name. */
export function environmentName(environment: DaemonEnvironment): string {
  return environment.type === 'production' ? 'production' : environment.name;
}

/** The environment's name in aligned labels. */
export function environmentLabel(environment: DaemonEnvironment): string {
  return environment.type === 'production' ? 'Production' : environment.name;
}

const ENVIRONMENT_SELECTOR_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const UNSUPPORTED_ENVIRONMENTS = ['preview', 'development'];

/**
 * The validated `--environment` of the current run, so hints made before it
 * resolves keep it.
 */
const parsedEnvironments = new WeakMap<Client, string>();

/** Checks a given `--environment` before any request; returns an error. */
function validateEnvironment(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (!ENVIRONMENT_SELECTOR_PATTERN.test(value)) {
    return 'Expected an environment: production, or a custom environment slug or ID.';
  }
  if (UNSUPPORTED_ENVIRONMENTS.includes(value.toLowerCase())) {
    return 'Daemons run in Production and custom environments, not in Preview or Development.';
  }
  return undefined;
}

/** Returns the one instance ID in `args`, or reports a usage error. */
export function instanceIdArg(client: Client, args: string[], usage: string) {
  if (args.length === 0) {
    return failure(
      client,
      AGENT_REASON.INVALID_ARGUMENTS,
      'An instance ID is required.',
      { command: 'instances list', when: 'List available instances' },
      2
    );
  }
  if (args.length === 1 && /^dmni_[0-9a-hjkmnp-tv-z]{26}$/.test(args[0])) {
    return args[0];
  }
  const message =
    'Expected one instance ID, like dmni_01k7d0q5w3x8y9z0a1b2c3d4e5.';
  return usageError(client, message, usage);
}

/** Parses a subcommand's argv, tracks its options, and resolves JSON mode. */
export function parse<T extends ReadonlyArray<CommandOption>>(
  client: Client,
  argv: string[],
  options: T,
  usage: string
) {
  parsedEnvironments.delete(client);
  let parsed;
  try {
    const spec = getFlagsSpecification(options);
    parsed = parseArguments(argv, spec as typeof spec & arg.Spec);
  } catch (err) {
    return reportError(client, err, 2);
  }
  const telemetry = new DaemonsTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackOptions(parsed.flags);
  // Before the other checks, so their usage hints keep the environment.
  const flags = parsed.flags as { '--environment'?: string };
  const environmentError = validateEnvironment(flags['--environment']);
  if (environmentError) return usageError(client, environmentError, usage);
  if (flags['--environment'] !== undefined) {
    parsedEnvironments.set(client, flags['--environment']);
  }
  const format = validateJsonOutput(parsed.flags as { '--json'?: boolean });
  if (!format.valid) return usageError(client, format.error, usage);
  const asJson = format.jsonOutput || client.nonInteractive;
  return { ...parsed, asJson, telemetry };
}

/**
 * Resolves the linked or `--project` project and the `--environment` whose
 * daemons to use, which `parse()` validated. Never links or creates either.
 */
export async function resolveProject(
  client: Client,
  flags: { '--project'?: string; '--environment'?: string }
) {
  const project = flags['--project'];
  const environment = flags['--environment'] ?? 'production';
  const link = isJsonOutput(client)
    ? await resolveProjectContext({
        client,
        projectNameOrId: project,
        projectNotFoundHandling: 'return',
        quiet: true,
      })
    : await requireProjectContext(client, 'daemons', project);
  if (typeof link === 'number') return link;
  if (link.status === 'error') {
    return reportError(
      client,
      new Error('Could not resolve project context.'),
      link.exitCode
    );
  }
  if (link.status !== 'linked') {
    return failure(
      client,
      project ? AGENT_REASON.PROJECT_NOT_FOUND : AGENT_REASON.NOT_LINKED,
      project
        ? `Couldn't find project ${project}.`
        : 'No linked project found.',
      {
        command: 'list --project <PROJECT>',
        when: 'Select an existing project',
      }
    );
  }
  client.config.currentTeam =
    link.org.type === 'team' ? link.org.id : undefined;
  const target = `${link.org.slug}/${link.project.name}`;
  if (environment.toLowerCase() === 'production') {
    return { ...link, target, environment: { type: 'production' } as const };
  }

  const custom = pickCustomEnvironment(
    await getCustomEnvironments(client, link.project.id),
    environment
  );
  if (!custom) {
    return failure(
      client,
      AGENT_REASON.NOT_FOUND,
      `Couldn't find environment ${environment} in ${target}.`,
      {
        command: withGlobalFlags(client, 'environments list', {
          preserveProject: true,
        }),
        when: 'See the environments',
      },
      1,
      { prefixed: true }
    );
  }
  const name = ENVIRONMENT_SELECTOR_PATTERN.test(custom.slug)
    ? custom.slug
    : custom.id;
  return {
    ...link,
    target,
    environment: { type: 'custom', id: custom.id, name } as const,
  };
}

/**
 * A runnable `vercel daemons …` command that keeps the run's global flags and
 * its custom environment: the resolved one when given, else the parsed one.
 */
export function daemonsCommand(
  client: Client,
  command: string,
  environment?: DaemonEnvironment
): string {
  const name = environment
    ? environment.type === 'custom'
      ? environment.name
      : undefined
    : parsedEnvironments.get(client);
  const suffix =
    name && name.toLowerCase() !== 'production'
      ? ` --environment ${quoteArg(name)}`
      : '';
  return withGlobalFlags(client, `daemons ${command}${suffix}`, {
    preserveProject: true,
  });
}

/** Reports a failure with one next step and returns its exit code. */
export function failure(
  client: Client,
  reason: string,
  message: string,
  next: { command: string; when: string },
  exitCode = 1,
  {
    prefixed = false,
    environment,
  }: { prefixed?: boolean; environment?: DaemonEnvironment } = {}
) {
  const command = prefixed
    ? next.command
    : daemonsCommand(client, next.command, environment);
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

/** Reports invalid input before any request and returns exit code 2. */
export function usageError(client: Client, message: string, usage: string) {
  const next = { command: usage, when: 'Usage' };
  return failure(client, AGENT_REASON.INVALID_ARGUMENTS, message, next, 2);
}

export function printJson(client: Client, value: unknown) {
  client.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  return 0;
}

export function formatAge(date: string): string {
  return `${ms(Math.max(0, Date.now() - Date.parse(date)))} ago`;
}

export function formatInstanceState(instance: DaemonInstance): string {
  if (instance.stoppedAt) return 'Stopped';
  if (instance.process?.crashLooping) return 'Crash looping';
  return instance.alive ? 'Alive' : 'Not alive';
}

export function formatStatus(status: string): string {
  const words = status.replaceAll('_', ' ');
  const state = words.toLowerCase();
  const tone =
    state === 'ready' || state === 'alive'
      ? 'success'
      : state === 'reconciling'
        ? 'pending'
        : state === 'not alive' || state === 'crash looping'
          ? 'error'
          : 'muted';
  const label = `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
  return output.formatStatus(label, tone);
}

/** Renders a stdout table with dim Title Case headers. */
export function formatTable(
  headers: string[],
  rows: string[][],
  hsep = 3
): string {
  return table([headers.map(header => chalk.dim(header)), ...rows], {
    hsep,
  })
    .split('\n')
    .map(line => `  ${line}`.trimEnd())
    .join('\n');
}

export function daemonsPath(project: Project, ...segments: string[]): string {
  const base = `/v1/projects/${encodeURIComponent(project.id)}/daemons`;
  return [base, ...segments.map(encodeURIComponent)].join('/');
}

/** The query parameters that select an environment's daemon to change. */
export function environmentQuery(environment: DaemonEnvironment): string {
  const query = new URLSearchParams(
    environment.type === 'production'
      ? { target: 'production' }
      : { customEnvironmentId: environment.id }
  );
  return query.toString();
}

/** Lists the daemons of one environment. */
export async function fetchDaemonsPage(
  client: Client,
  project: Project,
  environment: DaemonEnvironment,
  opts: { limit?: number; next?: string }
): Promise<{ daemons: Daemon[]; pagination: { next?: string } }> {
  const query = new URLSearchParams(
    environment.type === 'production'
      ? { scopeType: 'target', scopeValue: 'production' }
      : { scopeType: 'customEnvironment', scopeValue: environment.id }
  );
  if (opts.limit !== undefined) query.set('limit', String(opts.limit));
  if (opts.next) query.set('cursor', opts.next);
  const page = await client.fetch<{
    daemons: Array<Daemon | LegacyDaemon>;
    pagination: { next?: string };
  }>(`${daemonsPath(project)}?${query}`, { accountId: project.accountId });
  return { ...page, daemons: page.daemons.map(toDaemon) };
}

export async function fetchAllDaemons(
  client: Client,
  project: Project,
  environment: DaemonEnvironment
) {
  const daemons: Daemon[] = [];
  let next: string | undefined;
  do {
    const page = await fetchDaemonsPage(client, project, environment, {
      limit: 100,
      next,
    });
    daemons.push(...page.daemons);
    next = page.pagination.next;
  } while (next);
  return daemons;
}

/** Finds a running instance and the daemon that owns it. */
export async function findInstance(
  client: Client,
  link: { project: Project; target: string; environment: DaemonEnvironment },
  instanceId: string
) {
  const daemons = await fetchAllDaemons(client, link.project, link.environment);
  for (const daemon of daemons) {
    const item = daemon.instances.items.find(({ id }) => id === instanceId);
    if (item) return { ...item, daemon: daemon.name };
  }
  const environment = environmentName(link.environment);
  return failure(
    client,
    AGENT_REASON.NOT_FOUND,
    `Couldn't find running ${environment} instance ${instanceId} in ${link.target}.`,
    { command: 'instances list', when: 'See the running instances' },
    1,
    { environment: link.environment }
  );
}
