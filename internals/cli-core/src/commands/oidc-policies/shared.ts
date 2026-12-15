import type arg from 'arg';
import type Client from '../../util/client';
import output from '../../output-manager';
import {
  AGENT_REASON,
  AGENT_STATUS,
  getExitCodeForReason,
} from '../../util/agent-output-constants';
import { isAPIError } from '../../util/errors-ts';
import { getContextName } from '../../util/get-scope';
import { printError } from '../../util/error';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { jsonNextStep, type JsonNextStep } from '../../util/json-output';
import { writeJsonError } from '../../util/observability/jsonl';
import cmd from '../../util/output/cmd';
import { remoteText } from '../../util/output/remote-text';
import { OidcPoliciesTelemetryClient } from '../../util/telemetry/commands/oidc-policies';
import type { CommandOption } from '../help';

const POLICY_ID_PATTERN = /^pol_[a-zA-Z0-9_-]{1,252}$/;

export interface Failure {
  reason: string;
  message: string;
  next?: JsonNextStep[];
  /** An attributed detail row, such as the API's own message. */
  detail?: string;
  data?: Record<string, unknown>;
}

/** A `vercel oidc-policies …` step that keeps the run's global flags. */
export function step(
  client: Client,
  args: string[],
  when: string
): JsonNextStep {
  return jsonNextStep(client, ['oidc-policies', ...args], when);
}

/**
 * Errors are JSON on stderr with `--json` or in a non-interactive run, so
 * agents and scripts can branch on `reason`.
 */
function reportsJsonErrors(client: Client, json: boolean): boolean {
  return json || client.nonInteractive;
}

/** Reports a failure and returns its exit code. */
export function fail(
  client: Client,
  json: boolean,
  failure: Failure,
  exitCode = getExitCodeForReason(failure.reason)
): number {
  output.stopSpinner();
  if (reportsJsonErrors(client, json)) {
    return writeJsonError(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason: failure.reason,
        message: failure.message,
        ...(failure.next?.length ? { next: failure.next } : {}),
        ...(failure.data ? { data: failure.data } : {}),
      },
      exitCode
    );
  }
  output.fatal(failure.message);
  if (failure.detail) {
    output.print(`  ${failure.detail}\n`);
  }
  for (const next of failure.next ?? []) {
    output.print(`\n  ${next.when}:\n    ${cmd(next.command)}\n`);
  }
  return exitCode;
}

/** Reports invalid input before any request. Exits 2. */
export function usageError(
  client: Client,
  json: boolean,
  message: string,
  subcommand: string
): number {
  return fail(client, json, {
    reason: AGENT_REASON.INVALID_ARGUMENTS,
    message,
    next: [step(client, [subcommand, '--help'], 'See all options')],
  });
}

/**
 * Parses a subcommand's argv strictly and records which options were used.
 * Returns the exit code when the input can't be parsed.
 */
export function parseSubcommand<T extends ReadonlyArray<CommandOption>>(
  client: Client,
  argv: string[],
  options: T,
  subcommand: string
) {
  const json = argv.includes('--json');
  let parsed;
  try {
    const spec = getFlagsSpecification(options);
    parsed = parseArguments(argv, spec as typeof spec & arg.Spec);
  } catch (err) {
    return usageError(
      client,
      json,
      err instanceof Error ? err.message : String(err),
      subcommand
    );
  }
  new OidcPoliciesTelemetryClient({
    opts: { store: client.telemetryEventStore },
  }).trackOptions(parsed.flags);
  return {
    args: parsed.args,
    flags: parsed.flags,
    json: Boolean((parsed.flags as { '--json'?: boolean })['--json']),
  };
}

/** Reads the one OIDC policy ID a subcommand takes. */
export function readPolicyId(
  client: Client,
  json: boolean,
  args: string[],
  subcommand: string
): string | number {
  if (args.length === 0) {
    return fail(client, json, {
      reason: AGENT_REASON.MISSING_ARGUMENTS,
      message: `Can't ${subcommand} an OIDC policy without its ID.`,
      next: [
        step(client, ['list'], 'Find the OIDC policy ID'),
        step(
          client,
          [subcommand, '<OIDC_POLICY>'],
          'Then pass it, replacing <OIDC_POLICY>'
        ),
      ],
    });
  }
  if (args.length > 1) {
    return usageError(
      client,
      json,
      `vercel oidc-policies ${subcommand} takes one OIDC policy ID. Got ${args.length} arguments.`,
      subcommand
    );
  }
  if (!POLICY_ID_PATTERN.test(args[0])) {
    return usageError(
      client,
      json,
      'An OIDC policy ID starts with pol_, like pol_a1b2c3d4.',
      subcommand
    );
  }
  return args[0];
}

export function printJson(client: Client, document: unknown): number {
  output.stopSpinner();
  client.stdout.write(`${JSON.stringify(document, null, 2)}\n`);
  return 0;
}

/**
 * Writes a mutated policy's ID to stdout so `id=$(vercel oidc-policies
 * create …)` works. An interactive terminal already shows it in the receipt.
 */
export function printStdoutIdentifier(client: Client, id: string): void {
  if (client.stdout.isTTY && !client.nonInteractive) return;
  client.stdout.write(`${id}\n`);
}

/**
 * Resolves the team the requests go to, and its name. With an app token and no
 * `--scope`, this applies the token's own team. A token that can act in its
 * team but not read it (no `read:team`) still gets a name for the team.
 */
export function resolveTeamName(client: Client): Promise<string> {
  return getContextName(client, { allowOwnerLookupFallback: true });
}

/** Starts a spinner in interactive human mode only. */
export function progress(client: Client, json: boolean, message: string): void {
  if (!json && !client.nonInteractive) output.spinner(message);
}

export interface FailedAction {
  /** The verb and object, such as `update OIDC policy pol_123`. */
  action: string;
  /** The policy the request named, for the not-found error. */
  policyId?: string;
}

/**
 * Translates an OIDC policies API failure into CLI copy. The API's own message
 * is remote text, so it only appears in an attributed detail row and in
 * `data.remoteMessage`.
 */
export function handleApiError(
  client: Client,
  json: boolean,
  err: unknown,
  failed: FailedAction
): number {
  if (!isAPIError(err)) throw err;

  const remote = err.serverMessage ? remoteText(err.serverMessage) : '';
  const withRemote = (failure: Failure): Failure =>
    remote
      ? {
          ...failure,
          detail: `Vercel API: ${remote}`,
          data: { ...failure.data, remoteMessage: remote },
        }
      : failure;

  if (err.status === 404 && failed.policyId) {
    return fail(client, json, {
      reason: AGENT_REASON.NOT_FOUND,
      message: `Couldn't find OIDC policy ${failed.policyId}.`,
      next: [step(client, ['list'], 'List your OIDC policies')],
    });
  }
  if (err.status === 403) {
    return fail(
      client,
      json,
      withRemote({
        reason: AGENT_REASON.PERMISSION_DENIED,
        message: `You can't ${failed.action}. Your role may not allow it, or OIDC policies for this app may not be available to your team yet.`,
      })
    );
  }
  if (err.status === 429) {
    return fail(client, json, {
      reason: AGENT_REASON.RATE_LIMITED,
      message: 'Too many requests to the Vercel API. Try again later.',
    });
  }
  if (err.status === 400) {
    return fail(
      client,
      json,
      withRemote({
        reason: AGENT_REASON.API_ERROR,
        message: `Couldn't ${failed.action}. The API rejected the request.`,
      })
    );
  }
  return fail(
    client,
    json,
    withRemote({
      reason: AGENT_REASON.API_ERROR,
      message: `Failed to ${failed.action}.`,
      data: { httpStatus: err.status },
    })
  );
}

/**
 * Reports an error that isn't an API response. With `--json` or in a
 * non-interactive run it's still one JSON error document, so the error
 * contract holds.
 */
export function handleUnexpectedError(
  client: Client,
  json: boolean,
  err: unknown
): number {
  output.stopSpinner();
  if (reportsJsonErrors(client, json)) {
    return writeJsonError(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.INTERNAL_ERROR,
        message:
          'Unexpected error in vercel oidc-policies. This is a bug in Vercel CLI.',
      },
      1
    );
  }
  printError(err, client);
  return 1;
}
