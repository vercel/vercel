import type { DriveMetadata } from '@vercel/drives';
import type arg from 'arg';
import bytes from 'bytes';
import ms from 'ms';
import type Client from '../../util/client';
import output from '../../output-manager';
import {
  AGENT_REASON,
  AGENT_STATUS,
  type AgentReason,
} from '../../util/agent-output-constants';
import { describeApiError } from '../../util/describe-api-error';
import { isAPIError } from '../../util/errors-ts';
import { isArgumentError, parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import {
  detectExplicitScope,
  isGroupedScopeFlag,
  scopeFlagPassed,
} from '../../util/get-scope';
import {
  jsonNextStep,
  writeJsonFailure,
  type JsonNextStep,
} from '../../util/json-output';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import { resolveProjectContext } from '../../util/projects/resolve-project-context';
import { packageName } from '../../util/pkg-name';
import { quoteArg, quoteWindowsArg } from '../../util/flags/quote-arg';
import getTeamByIdOrSlug from '../../util/teams/get-team-by-id-or-slug';
import { getCachedTeamSlug } from '../../util/teams/team-name-cache';
import {
  DrivesTelemetryClient,
  type DrivesFlags,
} from '../../util/telemetry/commands/drives';
import type { CommandOption } from '../help';

export type { DriveMetadata };

export function failure(
  client: Client,
  reason: AgentReason,
  message: string,
  exitCode = 1,
  data?: Record<string, unknown>,
  next: JsonNextStep[] = []
) {
  output.stopSpinner();
  if (client.jsonMode) {
    return writeJsonFailure(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason,
        message,
        data,
        next,
        retryable: false,
      },
      exitCode
    );
  }
  output.fatal(message);
  if (typeof data?.remoteMessage === 'string') {
    output.print(`\n  Vercel API: ${data.remoteMessage}\n`);
  }
  for (const step of next) {
    output.print(`\n  ${step.when}:\n    ${remoteText(step.command)}\n`);
  }
  return exitCode;
}

interface DriveErrorContext {
  action: string;
  name?: string;
  snapshotName?: string;
  forkName?: string;
  projectTarget?: string;
  mutation?: boolean;
  recovery?: JsonNextStep;
}

function headlineSelector(value: string, pattern = /^[\w.-]+$/) {
  return pattern.test(value) && remoteText(value) === value ? value : undefined;
}

export function describeError(
  error: unknown,
  {
    action,
    name,
    snapshotName,
    forkName,
    projectTarget,
    mutation,
  }: DriveErrorContext
) {
  const driveName = name === undefined ? undefined : headlineSelector(name);
  const drive = driveName
    ? `drive ${driveName}`
    : name === undefined
      ? 'drives'
      : 'the drive';
  const location =
    projectTarget && headlineSelector(projectTarget, /^[\w.-]+(?:\/[\w.-]+)?$/);
  const snapshot = snapshotName && headlineSelector(snapshotName);
  const resource = snapshot
    ? `snapshot ${snapshot}${name === undefined ? '' : ` of ${drive}`}`
    : drive;
  const target = location ? `${resource} in ${location}` : resource;
  const failure = describeApiError(error, {
    action,
    target,
    notFoundTarget:
      name === undefined && !snapshot && location
        ? `project ${location}`
        : target,
    mutation,
  });
  const apiError = isAPIError(error) ? error : undefined;
  const remoteMessage =
    apiError &&
    [400, 402, 409].includes(apiError.status) &&
    apiError.serverMessage
      ? remoteText(apiError.serverMessage)
      : undefined;
  let reason: AgentReason = failure.reason;
  let { message } = failure;
  if (
    snapshot &&
    action === 'create' &&
    apiError?.code === 'drive_not_initialized'
  ) {
    reason = AGENT_REASON.DRIVE_NOT_INITIALIZED;
    message = `Can't create ${target}. The drive has no saved data yet. Mount it read-write in a sandbox first.`;
  } else if (snapshot && action === 'create' && apiError?.status === 404) {
    const source = location ? `${drive} in ${location}` : drive;
    message =
      apiError.serverMessage === 'Drive not found.'
        ? `Couldn't find ${source}.`
        : `Couldn't create ${target}. Check that the drive exists and snapshots are available for this team.`;
  } else if (snapshot && action === 'create' && apiError?.code === 'conflict') {
    message = `Can't create ${target}. The snapshot name already exists on this drive.`;
  } else if (forkName !== undefined && apiError?.status === 409) {
    if (apiError.code === 'drive_not_initialized') {
      reason = AGENT_REASON.DRIVE_NOT_INITIALIZED;
      message = `Can't fork ${target}. The drive has no saved data yet. Mount it read-write in a sandbox first.`;
    } else if (apiError.code === 'conflict') {
      const destination = headlineSelector(forkName);
      message = `Can't fork ${target}. ${destination ? `Drive ${destination}` : 'The destination drive'} already exists.`;
    }
  }
  return {
    ...failure,
    reason,
    message,
    data: { ...failure.data, ...(remoteMessage && { remoteMessage }) },
  };
}

export function reportError(
  client: Client,
  error: unknown,
  context: DriveErrorContext,
  extra?: Record<string, unknown>
) {
  if (isArgumentError(error)) return usageError(client, error.message);
  const described = describeError(error, context);
  const { reason, message } = described;
  const data = { ...described.data, ...extra };
  const next: JsonNextStep[] = [];
  if (reason === AGENT_REASON.LOGIN_REQUIRED) {
    const { tokenSource } = client.authConfig;
    if (tokenSource === 'flag' || tokenSource === 'env') {
      const recovery =
        tokenSource === 'flag'
          ? 'Pass a valid token with --token.'
          : 'Set VERCEL_TOKEN to a valid token.';
      return failure(client, reason, `${message} ${recovery}`, 1, data);
    }
    const argv = [packageName, 'login'];
    next.push({ argv, command: argv.join(' '), when: 'Log in to Vercel' });
  } else if (reason === AGENT_REASON.UNKNOWN_OUTCOME) {
    next.push(
      context.recovery ??
        nextStep(client, ['list'], 'Check the drives before trying again')
    );
  } else if (
    context.mutation &&
    reason === AGENT_REASON.PAYMENT_REQUIRED &&
    isAPIError(error) &&
    error.code === 'payment_required'
  ) {
    next.push(nextStep(client, ['list'], 'Find drives to delete'));
  }
  return failure(client, reason, message, 1, data, next);
}

export function parse(
  client: Client,
  argv: string[],
  options: readonly CommandOption[]
) {
  const specification = getFlagsSpecification(options) as arg.Spec;
  const parsed = parseArguments(argv, specification);
  const flags: DrivesFlags = parsed.flags;
  const telemetry = new DrivesTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackOptions(flags);
  return { args: parsed.args, flags, telemetry };
}

export function usageError(client: Client, message: string) {
  return failure(
    client,
    AGENT_REASON.INVALID_ARGUMENTS,
    message,
    2,
    undefined,
    [helpStep()]
  );
}

// Help needs no project or scope, and a scope can be an account email.
export function helpStep(
  when = 'Show drive commands',
  path = ['drives']
): JsonNextStep {
  const argv = [packageName, ...path, '--help'];
  return { command: argv.join(' '), argv, when };
}

export function validNames(names: string[]) {
  return names.every(
    name => name.trim().length > 0 && remoteText(name) === name
  );
}

export function isValidDriveName(name: string) {
  return /^[A-Za-z0-9_-]{1,64}$/.test(name);
}

export function parseDriveSize(input: string): number | undefined {
  const match = /^\s*(\d+(?:\.\d+)?)\s*(?:([kmgt])(?:i?b)?|b)?\s*$/i.exec(
    input
  );
  if (!match) return undefined;
  const [, amount, unit] = match;
  const exponent = unit ? 'kmgt'.indexOf(unit.toLowerCase()) + 1 : 0;
  const size = Math.round(Number(amount) * 1024 ** exponent);
  return Number.isSafeInteger(size) && size > 0 ? size : undefined;
}

export async function resolveProject(
  client: Client,
  project?: string,
  projectAccountId?: string
) {
  if (project !== undefined && !project.trim()) {
    return usageError(
      client,
      '--project must be a non-empty project name or ID.'
    );
  }
  const selectedTeamId = client.config.currentTeam;
  const scopeIsExplicit = !projectAccountId && detectExplicitScope(client);
  const link = await resolveProjectContext({
    client,
    projectNameOrId: project,
    projectAccountId,
    projectNotFoundHandling: 'return',
    skipOwnerLookup: true,
    quiet: Boolean(client.jsonMode),
  });
  // A failure step must name the team the link resolved against, which can
  // come from VERCEL_ORG_ID or the --cwd link rather than the saved team.
  if (link.status !== 'linked' && !scopeIsExplicit) {
    client.config.currentTeam = link.orgId?.startsWith('team_')
      ? link.orgId
      : undefined;
  }
  if (link.status === 'error') {
    if (!client.jsonMode) return link.exitCode;
    return failure(
      client,
      AGENT_REASON.INVALID_CONFIG,
      'Cannot resolve the project. Set both VERCEL_ORG_ID and VERCEL_PROJECT_ID to valid IDs, or use --project <PROJECT>.',
      link.exitCode,
      undefined,
      [nextStep(client, ['list', '--project', '<PROJECT>'], 'Select a project')]
    );
  }
  if (link.status !== 'linked') {
    const projectName = project && headlineSelector(project);
    return failure(
      client,
      project ? AGENT_REASON.PROJECT_NOT_FOUND : AGENT_REASON.NOT_LINKED,
      project
        ? `Couldn't find ${projectName ? `project ${projectName}` : 'the project'} in the selected team.`
        : 'No linked project found. Use --project <PROJECT> or run vercel link.',
      1,
      undefined,
      [nextStep(client, ['list', '--project', '<PROJECT>'], 'Select a project')]
    );
  }
  const projectTeamId = link.org.type === 'team' ? link.org.id : undefined;
  if (scopeIsExplicit && projectTeamId !== selectedTeamId) {
    return failure(
      client,
      AGENT_REASON.CONFLICT,
      'The project does not belong to the selected team.',
      1,
      {
        projectId: link.project.id,
        projectTeamId: projectTeamId ?? null,
        scopeTeamId: selectedTeamId ?? null,
      },
      [
        nextStep(
          client,
          ['list', '--project', '<PROJECT>'],
          'Select a project in the selected team'
        ),
      ]
    );
  }
  client.config.currentTeam = projectTeamId;
  return {
    ...link,
    target: link.org.slug
      ? `${link.org.slug}/${link.project.name}`
      : link.project.name,
  };
}

export type DriveProject = Exclude<
  Awaited<ReturnType<typeof resolveProject>>,
  number
>;

// The preview names the team by slug; when it can't be read, the ID still
// identifies it exactly.
export async function teamSlug(client: Client, project: DriveProject) {
  const { org } = project;
  const known = org.slug || getCachedTeamSlug(client.config, org.id);
  if (known || org.type !== 'team') return known || org.id;
  try {
    return (await getTeamByIdOrSlug(client, org.id)).slug;
  } catch {
    return org.id;
  }
}

export function drivePath(project: DriveProject, name: string, suffix = '') {
  const query = new URLSearchParams({ projectId: project.project.id });
  return `/v1/drives/${encodeURIComponent(name)}${suffix}?${query}`;
}

export function snapshotPath(driveName: string) {
  return `/v1/drives/${encodeURIComponent(driveName)}/snapshots`;
}

export function snapshotRecoveryStep(
  client: Client,
  project: DriveProject,
  driveName: string,
  snapshotName: string
) {
  const path = drivePath(
    project,
    driveName,
    `/snapshots/${encodeURIComponent(snapshotName)}`
  );
  const step = jsonNextStep(
    client,
    ['api', path],
    'Check the snapshot before trying again'
  );
  return withoutEmailScope(client, step, project.org.id);
}

export async function getDrive(
  client: Client,
  project: DriveProject,
  name: string
) {
  const result = await client.fetch<{ drive: DriveMetadata }>(
    drivePath(project, name),
    { accountId: project.org.id, redactUrl: true }
  );
  return result.drive;
}

export function nextStep(
  client: Client,
  args: string[],
  when: string,
  {
    copyProject = true,
    scopeId,
  }: { copyProject?: boolean; scopeId?: string } = {}
) {
  const project =
    copyProject &&
    parseArguments(
      client.argv.slice(2),
      {
        '--project': String,
        '-p': '--project',
      },
      { permissive: true }
    ).flags['--project'];
  const separator = args.indexOf('--');
  const options = separator === -1 ? args : args.slice(0, separator);
  const step = withoutEmailScope(
    client,
    jsonNextStep(
      client,
      [
        'drives',
        ...options,
        ...(project && !options.includes('--project')
          ? ['--project', project]
          : []),
      ],
      when
    ),
    scopeId
  );
  if (separator === -1) return forWindows(step);
  const argv = [...step.argv, ...args.slice(separator)];
  return forWindows({ ...step, argv, command: argv.map(quoteArg).join(' ') });
}

// A drive path or a local file name that can't be quoted for Windows is
// printed as a placeholder for the person to fill in. argv runs without a
// shell and keeps it.
function forWindows(step: JsonNextStep): JsonNextStep {
  if (process.platform !== 'win32') return step;
  const args = step.argv.map(quoteWindowsArg);
  return {
    ...step,
    command: args.map(arg => arg ?? '<PATH>').join(' '),
    ...(args.includes(undefined) && {
      when: step.when
        ? `${step.when}, after filling in each <PATH>`
        : 'Fill in each <PATH>',
    }),
  };
}

/** A next step that names the project, which a --cwd link doesn't carry. */
export function projectStep(
  client: Client,
  project: DriveProject,
  args: string[],
  when: string
) {
  return nextStep(
    client,
    [
      ...args,
      '--project',
      project.project.id,
      ...(!scopeFlagPassed(client.argv) ? ['--scope', project.org.id] : []),
    ],
    when
  );
}

// A suggested command repeats the scope the user chose, once and exactly.
// A personal account can be selected by email, which must not be echoed, and
// a grouped flag such as `-yS` isn't copied at all; both name the resolved
// team instead, or a placeholder. Paths and URLs from the command line can
// carry shell or terminal text, so they are dropped, and the step names the
// team so the directory it runs in cannot pick another one.
function withoutEmailScope(
  client: Client,
  step: JsonNextStep,
  pinnedScope?: string
): JsonNextStep {
  const argv: string[] = [];
  let scopeValue: string | undefined;
  let teamValue: string | undefined;
  let found = false;
  let dropped = false;
  for (let index = 0; index < step.argv.length; index++) {
    const arg = step.argv[index];
    const [flag, inline] = arg.split(/=(.*)/s);
    if (
      !SCOPE_FLAGS.has(flag) &&
      !DROPPED_FLAGS.has(flag) &&
      !PLACEHOLDER_FLAGS.has(flag)
    ) {
      argv.push(arg);
      continue;
    }
    let value = inline;
    const next = step.argv[index + 1];
    if (inline === undefined && next !== undefined && !next.startsWith('-')) {
      value = next;
      index++;
    }
    if (DROPPED_FLAGS.has(flag)) {
      dropped = true;
      continue;
    }
    const placeholder = PLACEHOLDER_FLAGS.get(flag);
    if (placeholder) {
      // A replay must not quietly switch the API or the credentials, so the
      // step keeps the option for the user to fill in.
      argv.push(flag, placeholder);
      dropped = true;
      continue;
    }
    found = true;
    if (flag === '--scope' || flag === '-S') scopeValue = value;
    else teamValue = value;
  }
  const grouped = client.argv.some((_arg, index) =>
    isGroupedScopeFlag(client.argv, index)
  );
  if (!pinnedScope && !found && !grouped && !dropped) return step;
  // The parser prefers --scope over the legacy --team, last one winning.
  const effective = scopeValue || teamValue;
  const scope =
    pinnedScope ??
    (grouped || !effective || effective.includes('@')
      ? client.config.currentTeam || '<SCOPE>'
      : effective);
  argv.push('--scope', scope);
  return { ...step, command: argv.map(quoteArg).join(' '), argv };
}

/**
 * The command line with the same rules as next steps applied, for a command
 * that echoes it back, such as an approval continuation: no email scope, no
 * checkout paths, the API and credentials as placeholders, one scope naming
 * the resolved team, and the project's resolved ID, all before any `--`.
 */
export function pinnedArgv(
  client: Client,
  projectId: string,
  teamExplicit = false
): string[] {
  const [node, bin, ...rest] = client.argv;
  const end = rest.indexOf('--');
  const head = end === -1 ? rest : rest.slice(0, end);
  const tail = end === -1 ? [] : rest.slice(end);
  const out: string[] = [];
  let scopeValue: string | undefined;
  let teamValue: string | undefined;
  let sawScope = false;
  let dropped = false;
  let grouped = false;
  for (let index = 0; index < head.length; index++) {
    const arg = head[index];
    if (isGroupedScopeFlag(head, index)) {
      out.push(arg.slice(0, -1));
      index++;
      sawScope = grouped = true;
      continue;
    }
    // A group such as `-dQ path` ends in a path option and takes the value.
    if (/^-[A-Za-z]+[AQ]$/.test(arg) && arg.length > 2) {
      out.push(arg.slice(0, -1));
      const next = head[index + 1];
      if (next !== undefined && !next.startsWith('-')) index++;
      dropped = true;
      continue;
    }
    const [flag, inline] = arg.split(/=(.*)/s);
    const project = flag === '--project' || flag === '-p';
    if (
      !SCOPE_FLAGS.has(flag) &&
      !DROPPED_FLAGS.has(flag) &&
      !PLACEHOLDER_FLAGS.has(flag) &&
      !project
    ) {
      out.push(arg);
      continue;
    }
    let value = inline;
    const next = head[index + 1];
    if (inline === undefined && next !== undefined && !next.startsWith('-')) {
      value = next;
      index++;
    }
    // A project is named by its resolved ID, which a rename can't reassign.
    if (project) continue;
    if (DROPPED_FLAGS.has(flag)) {
      dropped = true;
      continue;
    }
    const placeholder = PLACEHOLDER_FLAGS.get(flag);
    if (placeholder) {
      out.push(flag, placeholder);
      dropped = true;
      continue;
    }
    // An empty scope selects nothing, so it can't stand for the resolved team.
    if (!value) continue;
    sawScope = true;
    if (flag === '--scope' || flag === '-S') scopeValue = value;
    else teamValue = value;
  }
  // Without a chosen team, a dropped path adds no scope, so a severe command
  // still asks for one rather than treating the link's team as chosen.
  if (sawScope || (dropped && teamExplicit)) {
    const effective = scopeValue || teamValue;
    out.push(
      '--scope',
      grouped || !effective || effective.includes('@')
        ? client.config.currentTeam || '<SCOPE>'
        : effective
    );
  }
  return [node, bin, ...out, '--project', projectId, ...tail];
}

const SCOPE_FLAGS = new Set(['--scope', '--team', '-S', '-T']);
// A placeholder for a path would itself be a valid relative path, so paths
// are dropped; the API keeps a placeholder, which isn't a valid URL.
const DROPPED_FLAGS = new Set([
  '--cwd',
  '--local-config',
  '-A',
  '--global-config',
  '-Q',
]);
const PLACEHOLDER_FLAGS = new Map([['--api', '<API>']]);

export function printDrive(
  client: Client,
  drive: DriveMetadata,
  project: DriveProject,
  label: string,
  parent?: string,
  showSizeHint = false
) {
  printAlignedLabel(label, remoteText(drive.name), { gutter: '✓' });
  printAlignedLabel('Project', remoteText(project.target));
  if (parent) printAlignedLabel('Forked from', remoteText(parent));
  printAlignedLabel('Region', remoteText(drive.region));
  printAlignedLabel('Max size', bytes(drive.maxSizeBytes));
  printAlignedLabel(
    'Created',
    `${ms(Math.max(0, Date.now() - drive.createdAt))} ago`
  );
  if (showSizeHint) {
    output.print(
      '\n  Set --max-size at creation. It cannot be changed later.\n'
    );
  }
  // The name is the answer for a script; on a terminal the receipt shows it.
  if (!client.stdout.isTTY) {
    client.stdout.write(`${remoteText(drive.name)}\n`);
  }
}
