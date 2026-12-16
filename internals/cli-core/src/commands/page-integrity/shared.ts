import type arg from 'arg';
import type Client from '../../util/client';
import output from '../../output-manager';
import {
  buildCommandWithGlobalFlags,
  writeAgentError,
  writeTrackedActionRequired,
  type AgentErrorPayload,
} from '../../util/agent-output';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { getErrorRecovery } from '../../util/error-recovery';
import { isAPIError } from '../../util/errors-ts';
import { projectScope } from '../../util/firewall/scope';
import { isArgumentError, parseArguments } from '../../util/get-args';
import { detectExplicitScope } from '../../util/get-scope';
import { remoteText } from '../../util/output/remote-text';
import { getPageIntegrityConfig } from '../../util/page-integrity/api';
import type {
  PageIntegrityConfig,
  PageIntegrityConfigResult,
  PageIntegrityKind,
  PageIntegrityTarget,
} from '../../util/page-integrity/types';
import { resolveProjectContext } from '../../util/projects/resolve-project-context';
import {
  PageIntegrityTelemetryClient,
  type PageIntegrityResource as Collection,
} from '../../util/telemetry/commands/page-integrity';
import {
  mentionsPriorityProject,
  priorityProjectFix,
} from '../firewall/shared';

export const kinds: Record<Collection, PageIntegrityKind> = {
  scripts: 'script',
  headers: 'header',
  connections: 'connectSrc',
};

export const singular: Record<Collection, string> = {
  scripts: 'script',
  headers: 'header',
  connections: 'connection',
};

type LinkedProjectContext = Extract<
  Awaited<ReturnType<typeof resolveProjectContext>>,
  { status: 'linked' }
>;

export interface PageIntegrityProject {
  target: PageIntegrityTarget;
  org: LinkedProjectContext['org'];
  project: { id: string; name: string };
  /** `team/project`, sanitized for the terminal. */
  displayName: string;
  /**
   * Whether the project's own Page Integrity flag is on. The proxy reads this
   * flag, not the config. The API writes it after the config on every PUT, so
   * the two disagree when that second write failed.
   */
  flagEnabled: boolean;
}

export interface PageIntegrityContext {
  project: PageIntegrityProject;
  config: PageIntegrityConfig;
}

/** The resource and action names as the user typed them, aliases included. */
export interface TypedNames {
  resource: string;
  action: string;
}

export function telemetryFor(
  client: Client,
  collection: Collection,
  typed: TypedNames
): PageIntegrityTelemetryClient {
  const telemetry = new PageIntegrityTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliSubcommandResource(collection, typed.resource);
  return telemetry;
}

export function pageIntegrityError(
  client: Client,
  json: boolean,
  error: Omit<AgentErrorPayload, 'status'>,
  exitCode: number
): number {
  if (json) {
    writeAgentError(client, { status: 'error', ...error });
  } else {
    printError(error);
  }
  return exitCode;
}

/**
 * Like `pageIntegrityError`, for a command that stopped before changing
 * anything and that the user can unblock by adding input or approving. cli-ux
 * reports those as action_required.
 *
 * `details` are lines a terminal shows under the headline, such as the values
 * to choose from. `--json` carries the same in `error.data`.
 */
export function pageIntegrityActionRequired(
  client: Client,
  json: boolean,
  error: Omit<AgentErrorPayload, 'status'>,
  exitCode: number,
  details?: string[]
): number {
  if (json) {
    writeTrackedActionRequired(client, { status: 'action_required', ...error });
  } else {
    printError(error, details);
  }
  return exitCode;
}

function printError(
  error: Omit<AgentErrorPayload, 'status'>,
  details: string[] = []
): void {
  output.fatal(error.message);
  for (const line of details) output.print(`  ${line}\n`);
  const apiMessage = error.data?.apiMessage;
  if (typeof apiMessage === 'string') output.print(`  ${apiMessage}\n`);
  if (error.hint) output.print(`  ${error.hint}\n`);
  if (error.next?.length) {
    const [next] = error.next;
    output.print(
      `\n  ${next.when ?? 'See command help'}:\n    ${next.command}\n`
    );
  }
}

/**
 * Parses `page-integrity <collection> <action> <resource>`, a command that
 * takes exactly one resource. Returns the resource as the user typed it,
 * trimmed, with the flags. Returns an exit code after printing the usage error
 * otherwise. `spec` is the flags specification of the command's options, and
 * `help` is its own help command.
 */
export function parseResourceArgument<T extends arg.Spec>(
  client: Client,
  json: boolean,
  collection: Collection,
  { spec, help }: { spec: T; help: string }
) {
  const usageError = (reason: string, message: string) =>
    pageIntegrityError(
      client,
      json,
      { reason, message, next: [{ command: help }] },
      2
    );
  let parsed;
  try {
    parsed = parseArguments(client.argv.slice(2), spec);
  } catch (error) {
    if (!isArgumentError(error)) throw error;
    return usageError(AGENT_REASON.INVALID_ARGUMENTS, error.message);
  }
  // The first three args are `page-integrity <collection> <action>`.
  const ids = parsed.args.slice(3);
  const argument =
    collection === 'headers' ? 'header name' : `${singular[collection]} URL`;
  // The API ignores a blank `q`, so a blank ID would page through the whole
  // inventory.
  if (ids.length === 0 || (ids.length === 1 && !ids[0].trim())) {
    return usageError(
      AGENT_REASON.MISSING_ARGUMENTS,
      `A ${argument} is required.`
    );
  }
  if (ids.length > 1) {
    return usageError(AGENT_REASON.INVALID_ARGUMENTS, `Pass one ${argument}.`);
  }
  return { id: ids[0].trim(), flags: parsed.flags };
}

/**
 * Reports a resource that isn't in the project's inventory. `id` is the
 * resource as the user typed it, safe to print. `next` defaults to the
 * collection's list command, which `command` builds from its template.
 * Without `command`, the list command repeats the selectors that were typed.
 */
export function pageIntegrityResourceNotFound(
  client: Client,
  json: boolean,
  {
    collection,
    id,
    displayName,
    data,
    next,
    command = template =>
      buildCommandWithGlobalFlags(client.argv, template, undefined, {
        preserveProject: true,
      }),
  }: {
    collection: Collection;
    id: string;
    displayName: string;
    data?: Record<string, unknown>;
    next?: { command: string; when: string };
    command?: (template: string) => string;
  }
): number {
  return pageIntegrityError(
    client,
    json,
    {
      reason: AGENT_REASON.NOT_FOUND,
      message: `Couldn't find ${singular[collection]} ${id} in ${displayName}.`,
      ...(data && { data }),
      next: [
        next ?? {
          command: command(`page-integrity ${collection} list`),
          when: `List ${collection}`,
        },
      ],
    },
    1
  );
}

// A project name or team slug as the API validates them. Any other value
// stays out of a suggested command, and the ID names the same thing.
const PLAIN_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * A suggested `vercel …` command that names the project and, for a team's
 * project, its team. It reaches the same project from any directory and
 * whichever team is selected. A command that only repeats the selectors that
 * were typed depends on both. `template` is the command without `vercel`.
 */
export function pinnedProjectCommand(
  client: Client,
  { project, org }: PageIntegrityProject,
  template: string
): string {
  const selectors = [
    `--project ${PLAIN_IDENTIFIER.test(project.name) ? project.name : project.id}`,
  ];
  if (org.type === 'team') {
    selectors.push(
      `--scope ${PLAIN_IDENTIFIER.test(org.slug) ? org.slug : org.id}`
    );
  }
  // The template carries the selectors, so the typed ones aren't added again.
  return buildCommandWithGlobalFlags(
    client.argv,
    `${template} ${selectors.join(' ')}`
  );
}

/**
 * Resolves the project, checks that Page Integrity is available for it, and
 * returns its config. Returns an exit code after printing the error when any
 * of that fails.
 *
 * `progress` starts a spinner once the project is found, before the config
 * request. The caller stops it before printing to stdout.
 */
export async function resolvePageIntegrityContext(
  client: Client,
  {
    json,
    project,
    helpCommand,
    failureMessage,
    progress,
  }: {
    json: boolean;
    project: string | undefined;
    helpCommand: string;
    failureMessage: string;
    progress?: string;
  }
): Promise<PageIntegrityContext | number> {
  const resolved = await resolvePageIntegrityProject(client, {
    json,
    project,
    helpCommand,
  });
  if (typeof resolved === 'number') return resolved;
  if (progress && !json) output.spinner(progress);
  let config: PageIntegrityConfigResult;
  try {
    config = await getPageIntegrityConfig(client, resolved.target);
  } catch (error) {
    return pageIntegrityApiError(client, json, failureMessage, error);
  }
  if (!config.available) {
    return pageIntegrityNotAvailable(client, json, config.apiMessage);
  }
  return { project: resolved, config: config.config };
}

/**
 * Resolves the linked or `--project` project and checks it belongs to the
 * selected team. Returns an exit code after printing the error otherwise.
 */
export async function resolvePageIntegrityProject(
  client: Client,
  {
    json,
    project,
    helpCommand,
  }: { json: boolean; project: string | undefined; helpCommand: string }
): Promise<PageIntegrityProject | number> {
  const context = await resolveProjectContext({
    client,
    projectNameOrId: project,
    projectNotFoundHandling: 'return',
    // Only the team's ID is used, which an app token without `read:team`
    // still has.
    allowOwnerLookupFallback: true,
  });
  if (context.status === 'error') return context.exitCode;
  if (context.status === 'not_linked') {
    return pageIntegrityError(
      client,
      json,
      {
        reason: project
          ? AGENT_REASON.PROJECT_NOT_FOUND
          : AGENT_REASON.MISSING_PROJECT,
        message: project
          ? 'Could not resolve the specified project in the selected team.'
          : 'A project is required. Pass --project or link this directory with vercel link.',
        next: [{ command: helpCommand }],
      },
      project ? 1 : 2
    );
  }
  const { org } = context;
  // A legacy personal `--scope` leaves currentTeam unset, so compare it
  // against the team, not the user ID of a personal project.
  if (
    project === undefined &&
    detectExplicitScope(client) &&
    (org.type === 'team' ? org.id : undefined) !== client.config.currentTeam
  ) {
    return pageIntegrityError(
      client,
      json,
      {
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message:
          'The linked project belongs to a different team. Pass --project to select a project in the specified team.',
      },
      2
    );
  }

  return {
    target: { projectId: context.project.id, teamId: org.id },
    org,
    project: { id: context.project.id, name: context.project.name },
    displayName: remoteText(
      org.slug ? `${org.slug}/${context.project.name}` : context.project.name
    ),
    flagEnabled: context.project.security?.pageIntegrityEnabled === true,
  };
}

/**
 * Reports a 404 from the config endpoint. `apiMessage` is the API's reason,
 * which tells a project it can't find apart from one Page Integrity isn't
 * available for.
 */
export function pageIntegrityNotAvailable(
  client: Client,
  json: boolean,
  apiMessage: string | undefined
): number {
  return pageIntegrityError(
    client,
    json,
    {
      reason: AGENT_REASON.PAGE_INTEGRITY_NOT_AVAILABLE,
      message: "Page Integrity isn't available for this project.",
      ...(apiMessage && { data: { apiMessage: remoteText(apiMessage) } }),
    },
    1
  );
}

/**
 * Whether the API refused because the project isn't Priority. Every gated
 * Page Integrity endpoint answers 402 for that, with a message that names
 * the Priority project. A 402 for any other reason stays an API error with
 * the API's own message. `priority_project_required` is the code the API
 * sent before it moved to 402.
 */
export function isPriorityProjectRefusal(error: unknown): boolean {
  if (!isAPIError(error)) return false;
  return (
    error.code === 'priority_project_required' ||
    (error.status === 402 &&
      mentionsPriorityProject(error.serverMessage || error.message))
  );
}

/**
 * Reports the API refusing a project that isn't Priority, with the command
 * that makes it one. The firewall commands' helper for this,
 * `failPriorityProjectGate`, exits the process in non-interactive runs, so
 * this builds the same recovery and returns like every other error here.
 */
export function pageIntegrityPriorityRequired(
  client: Client,
  json: boolean,
  project: PageIntegrityProject
): number {
  const fix = priorityProjectFix(
    projectScope(
      project.project,
      project.org.type === 'team' ? project.org.id : undefined,
      project.org.type === 'team' ? project.org.slug : undefined
    )
  );
  const required = `Page Integrity requires a Priority project. ${project.displayName} isn't one.`;
  // Without a command the hint is the only recovery, so it joins the message.
  const message = fix.command ? required : `${required} ${fix.hint}`;
  // `next[].when` is written for agents, so people get the hint instead.
  if (!json) {
    output.fatal(message);
    if (fix.command) output.print(`  ${fix.hint}\n`);
    return 1;
  }
  return pageIntegrityError(
    client,
    json,
    {
      reason: fix.reason,
      message,
      hint: fix.plainHint,
      userActionRequired: true,
      retryable: false,
      ...(fix.scope && { scope: fix.scope }),
      data: fix.data,
      ...(fix.command && {
        next: [
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              fix.command,
              undefined,
              {
                globalFlags: 'all',
                preserveProject: false,
                excludeFlags: fix.excludeFlags,
              }
            ),
            when: fix.when,
          },
        ],
      }),
    },
    1
  );
}

export function pageIntegrityApiError(
  client: Client,
  json: boolean,
  message: string,
  error: unknown
): number {
  if (!isAPIError(error)) throw error;
  const reason =
    error.status === 401
      ? AGENT_REASON.LOGIN_REQUIRED
      : error.status === 403
        ? AGENT_REASON.PERMISSION_DENIED
        : error.status === 429
          ? AGENT_REASON.RATE_LIMITED
          : AGENT_REASON.API_ERROR;
  const apiMessage = error.serverMessage || error.message;
  return pageIntegrityError(
    client,
    json,
    {
      ...getErrorRecovery(error, client),
      reason,
      message,
      ...(apiMessage && { data: { apiMessage: remoteText(apiMessage) } }),
    },
    1
  );
}

/** A `next` entry for `vercel page-integrity status`, keeping the project. */
export function statusNext(
  client: Client,
  when = 'Check Page Integrity status'
): { command: string; when: string } {
  return {
    command: buildCommandWithGlobalFlags(
      client.argv,
      'page-integrity status',
      undefined,
      { preserveProject: true, excludeFlags: ['--yes', '-y'] }
    ),
    when,
  };
}

/**
 * Maps a failed `PUT /config`. A 400 is the API rejecting the request, often a
 * path pattern, and a 409 means another write landed between the API's own
 * read and write. `action` names what was being done, such as `enabling`.
 * `fromArgs` says whether the user typed what was sent, which decides whether
 * a 400 is their mistake to fix.
 */
export function pageIntegrityConfigWriteError(
  client: Client,
  json: boolean,
  {
    failureMessage,
    action,
    fromArgs,
    error,
  }: {
    failureMessage: string;
    action: string;
    fromArgs: boolean;
    error: unknown;
  }
): number {
  // The API saves the config and the project's flag separately, so a server
  // error may come after part of the change landed.
  const unknown = pageIntegrityUnknownOutcome(client, json, {
    subject: `${action} page integrity monitoring`,
    next: statusNext(client, 'Check whether monitoring is on'),
    error,
  });
  if (unknown !== undefined) return unknown;
  if (!isAPIError(error)) throw error;
  if (error.status === 400) {
    const apiMessage = error.serverMessage || error.message;
    return pageIntegrityError(
      client,
      json,
      {
        reason: fromArgs
          ? AGENT_REASON.INVALID_ARGUMENTS
          : AGENT_REASON.API_ERROR,
        message: failureMessage,
        ...(apiMessage && { data: { apiMessage: remoteText(apiMessage) } }),
      },
      fromArgs ? 2 : 1
    );
  }
  if (error.status === 409) {
    return pageIntegrityError(
      client,
      json,
      {
        reason: AGENT_REASON.CONFLICT,
        message: `The Page Integrity settings changed while ${action}. Run the command again.`,
      },
      1
    );
  }
  return pageIntegrityApiError(client, json, failureMessage, error);
}

// How a request that was sent can end without a response, by the code `fetch`
// puts on the error's `cause` chain. Failures to connect at all aren't here.
// Those never reached the API, so they stay network errors.
const UNANSWERED_CAUSES: Record<string, string> = {
  ECONNRESET: 'The connection was reset.',
  EPIPE: 'The connection was reset.',
  UND_ERR_SOCKET: 'The connection was reset.',
  ETIMEDOUT: 'The connection timed out.',
  UND_ERR_HEADERS_TIMEOUT: 'The API took too long to respond.',
  UND_ERR_BODY_TIMEOUT: 'The API took too long to respond.',
};

/**
 * Reports a write that the API may have applied: a request that was sent and
 * got no answer, or a server error. Says the outcome is unknown and how to
 * check, rather than that it failed. `subject` names what was being done, such
 * as `enabling page integrity monitoring`, and `next` is the command that
 * checks. Returns undefined for any other error.
 */
export function pageIntegrityUnknownOutcome(
  client: Client,
  json: boolean,
  {
    subject,
    next,
    error,
  }: {
    subject: string;
    next: { command: string; when: string };
    error: unknown;
  }
): number | undefined {
  const cause =
    getUnansweredRequestCause(error) ??
    (isAPIError(error) && error.status >= 500
      ? `The API returned an error (${error.status}).`
      : undefined);
  if (!cause) return undefined;
  return pageIntegrityError(
    client,
    json,
    {
      reason: AGENT_REASON.UNKNOWN_OUTCOME,
      message: `Can't confirm whether ${subject} finished. ${cause}`,
      data: { remote: 'unknown' },
      retryable: false,
      next: [next],
    },
    1
  );
}

/**
 * Why a request that was sent got no response, or undefined when the error
 * isn't one of those. The API may still have applied a write that ends this
 * way.
 */
function getUnansweredRequestCause(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  if (error.name === 'AbortError' || error.name === 'TimeoutError') {
    return 'The request was canceled before the API responded.';
  }
  let current: unknown = error;
  for (
    let depth = 0;
    current && typeof current === 'object' && depth < 5;
    depth++
  ) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && Object.hasOwn(UNANSWERED_CAUSES, code)) {
      return UNANSWERED_CAUSES[code];
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Reports that the settings changed while a confirmation prompt was open. */
export function pageIntegrityChangedWhileWaiting(
  client: Client,
  json: boolean
): number {
  return pageIntegrityError(
    client,
    json,
    {
      reason: AGENT_REASON.CONFLICT,
      message:
        'The Page Integrity settings changed while waiting for confirmation. Run the command again.',
    },
    1
  );
}

// cli-ux: a mutation prints its target's identifier on stdout when piped or
// non-interactive, so `project=$(vercel page-integrity … )` works.
export function printStdoutIdentifier(
  client: Client,
  identifier: string
): void {
  if (!client.stdout.isTTY || client.nonInteractive) {
    client.stdout.write(`${identifier}\n`);
  }
}

export function printProjectIdentifier(
  client: Client,
  project: PageIntegrityProject
): void {
  printStdoutIdentifier(client, project.project.name);
}
