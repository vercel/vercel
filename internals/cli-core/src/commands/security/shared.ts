import chalk from 'chalk';
import type Client from '../../util/client';
import output from '../../output-manager';
import getScope from '../../util/get-scope';
import cmd from '../../util/output/cmd';
import { remoteText } from '../../util/output/remote-text';
import { isAPIError } from '../../util/errors-ts';
import { withGlobalFlags } from '../../util/agent-output';
import {
  AGENT_REASON,
  AGENT_STATUS,
  getExitCodeForReason,
} from '../../util/agent-output-constants';
import { writeJsonError } from '../../util/observability/jsonl';
import { jsonNextStep } from '../../util/json-output';

/** A Git repository: `<owner>/<repo>`. */
export const REPOSITORY_PATTERN = /^[\w.-]+\/[\w.-]+$/;

/** A scan ID: a deep scan's is a ULID, and a diff scan's uses the same characters. */
export const SCAN_PATTERN = /^[\w.:-]{1,255}$/;

export interface Context {
  team: { id: string; slug: string };
  contextName: string;
  json: boolean;
  /**
   * The team's slug, when the team isn't the one the command runs in: a
   * command printed for the user to run next has to name it with `--scope`.
   */
  scope?: string;
}

export interface NextStep {
  command: string;
  when: string;
  argv?: string[];
}

export interface Failure {
  reason: string;
  message: string;
  /** What the API or Security Review said, shown as an attributed detail row and never in `message`. */
  remoteMessage?: string;
  /** More about the failure than the headline holds. */
  detail?: string;
  /** A dashboard page where a person takes a step the CLI can't. */
  url?: { href: string; when: string };
  /** A command to run next, or two with the likeliest first. `argv` is the same command for a caller that runs it. */
  next?: NextStep | NextStep[];
  /** Further problems with the input, after the one `message` names. */
  issues?: string[];
  actionRequired?: boolean;
  /** A person must take a step, such as enabling billing, before the command can succeed. */
  userActionRequired?: boolean;
  retryable?: boolean;
  /** Facts a caller needs to act on the failure, such as the scan ID. */
  data?: Record<string, unknown>;
}

/**
 * How a command reports a failure. A failure is a JSON error document only
 * with `--json`. `security vulnerabilities` also writes one in any
 * non-interactive run, which its callers may read, so it sets
 * `jsonWhenNonInteractive`.
 */
export interface Reporting {
  jsonWhenNonInteractive?: boolean;
}

/** The API that serves Security Review: its vulnerabilities and its scans. */
export function getSecurityReviewApiUrl() {
  return (
    process.env.__VERCEL_SECURITY_REVIEW_API_URL ||
    'https://vercel.com/api/omniagent'
  );
}

/** The team the command runs in. Security Review data belongs to a team, never to a personal account. */
export async function getContext(
  client: Client,
  json: boolean,
  nouns: string,
  reporting?: Reporting
): Promise<Context | number> {
  const { team, contextName } = await getScope(client);
  if (!team) {
    return fail(
      client,
      json,
      {
        reason: AGENT_REASON.MISSING_SCOPE,
        message: `Security Review ${nouns} belong to a team.`,
        next: {
          command: withGlobalFlags(client, 'teams switch'),
          when: 'Select a team',
        },
      },
      reporting
    );
  }
  return { team, contextName, json };
}

export function printJson(client: Client, document: unknown) {
  client.stdout.write(
    `${JSON.stringify(document, null, client.stdout.isTTY ? 2 : undefined)}\n`
  );
  return 0;
}

export function suggest(client: Client, command: string) {
  return cmd(withGlobalFlags(client, command));
}

export function printNextStep(next: { command: string; when: string }) {
  output.print(`\n  ${next.when}:\n    ${chalk.cyan(next.command)}\n`);
}

/** Runs a command's option parsing, reporting a parse error like any other usage error. */
export function parseCommand<T>(
  client: Client,
  argv: string[],
  parse: () => T,
  options?: Reporting & { command?: string }
) {
  try {
    return parse();
  } catch (error) {
    return usageError(
      client,
      argv.includes('--json'),
      error instanceof Error ? error.message : String(error),
      options
    );
  }
}

/**
 * Reports input the command can't run with: every problem at once, and the
 * help of `command` (such as `security scans start`) when it is given.
 */
export function usageError(
  client: Client,
  json: boolean,
  problems: string | string[],
  { command, ...reporting }: Reporting & { command?: string } = {}
) {
  const [message, ...issues] =
    typeof problems === 'string' ? [problems] : problems;
  return fail(
    client,
    json,
    {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message,
      ...(issues.length > 0 ? { issues } : {}),
      ...(command
        ? {
            next: {
              ...jsonNextStep(client, [...command.split(' '), '--help']),
              when: 'See all options',
            },
          }
        : {}),
    },
    reporting
  );
}

/** Reports a failure: a JSON error document with `--json`, otherwise a human error. */
export function fail(
  client: Client,
  json: boolean,
  {
    reason,
    message,
    remoteMessage,
    detail,
    url,
    next,
    issues,
    actionRequired,
    userActionRequired,
    retryable,
    data,
  }: Failure,
  { jsonWhenNonInteractive = false }: Reporting = {}
): number {
  output.stopSpinner();
  const exitCode = getExitCodeForReason(reason);
  const steps = next ? [next].flat() : [];
  if (json || (jsonWhenNonInteractive && client.nonInteractive)) {
    const details = {
      ...data,
      ...(issues ? { issues: [message, ...issues] } : {}),
      ...(url ? { url: url.href } : {}),
      ...(remoteMessage ? { remoteMessage: remoteText(remoteMessage) } : {}),
    };
    return writeJsonError(
      client,
      {
        status: (actionRequired
          ? AGENT_STATUS.ACTION_REQUIRED
          : AGENT_STATUS.ERROR) as typeof AGENT_STATUS.ERROR,
        reason,
        message: detail ? `${message} ${detail}` : message,
        ...(steps.length > 0 ? { next: steps } : {}),
        ...(userActionRequired ? { userActionRequired } : {}),
        ...(retryable === undefined ? {} : { retryable }),
        ...(Object.keys(details).length > 0 ? { data: details } : {}),
      },
      exitCode
    );
  }
  output.fatal(message);
  for (const issue of issues ?? []) output.print(`  ${issue}\n`);
  if (detail) output.print(`  ${detail}\n`);
  if (remoteMessage) {
    output.print(`  Security Review: ${remoteText(remoteMessage)}\n`);
  }
  if (url) output.print(`\n  ${url.when}:\n    ${url.href}\n`);
  for (const step of steps) printNextStep(step);
  return exitCode;
}

/**
 * Reports a failed Security Review request by its status. A `conflict` is the
 * cause of a 409, and `requiredRoles` names who may make the request when it
 * is denied (403). A 401 is the login being refused, whatever the user's role.
 */
export function failRequest(
  client: Client,
  ctx: Context,
  error: unknown,
  action: string,
  {
    requiredRoles,
    conflict,
    ...reporting
  }: { requiredRoles?: string; conflict?: string } & Reporting = {}
) {
  output.debug(error);
  const status = isAPIError(error) ? error.status : undefined;
  if (status === 404) {
    return fail(
      client,
      ctx.json,
      {
        reason: AGENT_REASON.NOT_FOUND,
        message: `Couldn't ${action}. Security Review isn't enabled for ${ctx.contextName}.`,
      },
      reporting
    );
  }
  if (status === 401) {
    return fail(
      client,
      ctx.json,
      {
        reason: AGENT_REASON.NOT_AUTHORIZED,
        message: `Couldn't ${action}. Vercel didn't accept your credentials.`,
        // A token from --token or VERCEL_TOKEN isn't replaced by logging in.
        ...(client.authConfig.tokenSource
          ? {}
          : {
              next: {
                command: withGlobalFlags(client, 'login'),
                when: 'Log in again',
              },
            }),
      },
      reporting
    );
  }
  if (status === 403) {
    return fail(
      client,
      ctx.json,
      {
        reason: AGENT_REASON.PERMISSION_DENIED,
        message: [`You can't ${action} in ${ctx.contextName}.`, requiredRoles]
          .filter(Boolean)
          .join(' '),
      },
      reporting
    );
  }
  if (status === 409 && conflict) {
    return fail(
      client,
      ctx.json,
      {
        reason: AGENT_REASON.CONFLICT,
        message: `Can't ${action}. ${conflict}`,
      },
      reporting
    );
  }
  if (status === 429) {
    return fail(
      client,
      ctx.json,
      {
        reason: AGENT_REASON.RATE_LIMITED,
        message: 'Too many requests to the Vercel API. Try again later.',
      },
      reporting
    );
  }
  return fail(
    client,
    ctx.json,
    {
      reason: AGENT_REASON.API_ERROR,
      message: `Failed to ${action}.`,
    },
    reporting
  );
}
