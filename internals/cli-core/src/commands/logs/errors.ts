import { z } from 'zod';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { printError } from '../../util/error';
import {
  getErrorRecovery,
  isInvalidTokenApiError,
} from '../../util/error-recovery';
import { isAPIError } from '../../util/errors-ts';
import { getCommandName, getCommandNamePlain } from '../../util/pkg-name';
import type Client from '../../util/client';
import { DEFAULT_WINDOW } from './command';
import type { LogsSourceName } from './sources';
import { sanitize } from './render';
import type { JsonErrorPayload } from './json-output';

const issuesSchema = z.array(
  z.object({ path: z.string(), message: z.string() })
);

const REQUESTS_ACCESS_MESSAGE =
  'CDN request logs require Observability Plus, a Priority project, or the Enterprise Agents & Apps entitlement.';

const ACCESS_MESSAGES: Record<LogsSourceName, string> = {
  runtime: "The selected team can't query runtime logs for this window.",
  requests: REQUESTS_ACCESS_MESSAGE,
  'function-invocations': 'Function invocations require Observability Plus.',
};

// The API also refuses for reasons other than the window, so only the free
// window refusal names it.
const FUNCTION_INVOCATIONS_FREE_WINDOW_MESSAGE =
  'Function invocations in this window require Observability Plus.';

/** What a source returns, for messages such as "Couldn't retrieve …". */
const RECORDS_NOUNS: Record<LogsSourceName, string> = {
  runtime: 'runtime logs',
  requests: 'requests logs',
  'function-invocations': 'function invocations',
};

/**
 * A logs failure described once for both output modes. `human` is the stderr
 * text; `json` is the error document, without progress data.
 */
export interface LogsFailure {
  readonly human: string;
  readonly json: JsonErrorPayload;
  readonly exitCode: number;
  /**
   * The query's window now starts before the window that the API serves
   * without Observability Plus, so its cursor can't continue it.
   */
  readonly outsideFreeWindow?: boolean;
}

/** The query that failed, when known. */
export interface LogsQueryContext {
  /** The query continues a `--next` cursor. */
  readonly continuation: boolean;
  /** The query spans all projects in the team (`--all`). */
  readonly all?: boolean;
}

const CONTINUATION_FREE_WINDOW_HINT =
  "This cursor's window now starts too long ago to search without Observability Plus. Run the query again without --next, and use a larger --limit to get more invocations in one run.";

/**
 * Describes an observability API failure. The API owns filter validation,
 * product access, and retention, so its messages are preserved and only
 * paired with a CLI hint for the relevant option.
 */
export function describeLogsApiError(
  client: Client,
  err: unknown,
  source: LogsSourceName,
  query?: LogsQueryContext
): LogsFailure | undefined {
  if (!isAPIError(err)) {
    return undefined;
  }

  const serverMessage = sanitize(err.serverMessage || err.message);
  const recovery = getErrorRecovery(err, client);
  const base = {
    status: 'error' as const,
    ...recovery,
    data: {
      httpStatus: err.status,
      serverMessage,
      ...(typeof err.code === 'string' ? { code: err.code } : {}),
    },
  };

  if (err.status === 402) {
    // The API message names the free window, so a fresh query shows it as
    // is. A cursor keeps its window and can't take `--since`, so a
    // continuation outside the free window says to run a new query.
    const outsideFreeWindow =
      source === 'function-invocations' && isFreeWindowRefusal(err);
    const message = outsideFreeWindow
      ? FUNCTION_INVOCATIONS_FREE_WINDOW_MESSAGE
      : ACCESS_MESSAGES[source];
    const continuationHint =
      outsideFreeWindow && query?.continuation
        ? CONTINUATION_FREE_WINDOW_HINT
        : undefined;
    // Runtime and function invocation refusals show the API message, which
    // names what's missing (for function invocations, the window).
    let human: string;
    if (source === 'requests') {
      human = `${message}\n${serverMessage}`;
    } else if (continuationHint) {
      human = `${serverMessage}\n${continuationHint}`;
    } else {
      human = serverMessage;
    }
    // JSON keeps the shared plan-upgrade recovery after the rerun step, so
    // agents still see both ways out.
    const hint = continuationHint
      ? [continuationHint, recovery.hint].filter(Boolean).join(' ')
      : undefined;
    return {
      human,
      json: {
        ...base,
        reason: AGENT_REASON.PLAN_UPGRADE_REQUIRED,
        message,
        ...(hint ? { hint } : {}),
      },
      exitCode: 1,
      ...(outsideFreeWindow ? { outsideFreeWindow: true } : {}),
    };
  }

  const issues = issuesSchema.safeParse(err.issues);
  if (err.status === 400 && issues.success && issues.data.length > 0) {
    const messages = issues.data.map(issue => sanitize(issue.message));
    const timeIssue = issues.data.some(issue =>
      issue.path.startsWith('timeRange')
    );
    const hint = timeIssue
      ? 'Adjust --since or --until.'
      : `See ${getCommandNamePlain(`logs ${source} --help`)} for supported filter forms.`;
    const humanHint = timeIssue
      ? hint
      : `See ${getCommandName(`logs ${source} --help`)} for supported filter forms.`;
    return {
      human: `${source}: ${messages.join('; ')}\n${humanHint}`,
      json: {
        ...base,
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message: `The ${source} query was rejected.`,
        hint,
        data: {
          ...base.data,
          issues: issues.data.map(issue => ({
            field: issue.path,
            reason: 'invalid',
            message: sanitize(issue.message),
          })),
        },
      },
      exitCode: 2,
    };
  }

  if (err.status === 400 && /time range|retain/i.test(serverMessage)) {
    const hint = `Use a later --since, or omit it to search the last ${DEFAULT_WINDOW}.`;
    return {
      human: `${serverMessage}\n${hint}`,
      json: {
        ...base,
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message: 'The requested time range is outside the available retention.',
        hint,
      },
      exitCode: 2,
    };
  }

  const isGenericForbidden = !err.code || err.code === 'forbidden';
  if (
    err.status === 403 &&
    query?.all &&
    !isInvalidTokenApiError(err) &&
    isGenericForbidden
  ) {
    // The API's message is only "Forbidden". It refuses a team-wide read for
    // a team that can't use team-level logs, or a caller who can't read any
    // of its projects.
    const message = `Team-wide ${RECORDS_NOUNS[source]} aren't available for this team, or you don't have access to them.`;
    const hint = 'Query one project with --scope <team> --project <name>.';
    return {
      human: `${message}\n${hint}`,
      json: {
        ...base,
        reason: AGENT_REASON.PERMISSION_DENIED,
        message,
        hint,
      },
      exitCode: 1,
    };
  }

  if (err.status === 403) {
    const useServerMessage =
      !isInvalidTokenApiError(err) &&
      !isGenericForbidden &&
      Boolean(serverMessage);
    return {
      human: serverMessage,
      json: {
        ...base,
        reason: AGENT_REASON.PERMISSION_DENIED,
        message: useServerMessage
          ? serverMessage
          : `You don't have access to ${RECORDS_NOUNS[source]} for this ${query?.all ? 'team' : 'project'}.`,
      },
      exitCode: 1,
    };
  }

  if (err.status === 400) {
    return {
      human: serverMessage,
      json: {
        ...base,
        reason: AGENT_REASON.API_ERROR,
        message: `The API rejected the ${source} query.`,
      },
      exitCode: 1,
    };
  }

  if (err.status === 504) {
    const retries = typeof err.retries === 'number' ? err.retries : 0;
    const message = `Couldn't retrieve ${RECORDS_NOUNS[source]}: the query timed out.`;
    const hint = 'Narrow --query, --since, or --until, then try again.';
    return {
      human: `${message}\nRetries: ${retries}\n${hint}`,
      json: {
        ...base,
        reason: AGENT_REASON.API_ERROR,
        message,
        hint,
        data: { ...base.data, retries },
      },
      exitCode: 1,
    };
  }

  if (err.status === 429) {
    return {
      human: serverMessage,
      json: {
        ...base,
        reason: AGENT_REASON.RATE_LIMITED,
        message: `Couldn't retrieve ${RECORDS_NOUNS[source]}: the request limit was reached.`,
      },
      exitCode: 1,
    };
  }

  return {
    human: serverMessage,
    json: {
      ...base,
      reason: AGENT_REASON.API_ERROR,
      message: `Couldn't retrieve ${RECORDS_NOUNS[source]}.`,
    },
    exitCode: 1,
  };
}

/**
 * A `402` that only a later start would avoid: the API refuses a window that
 * starts before the free window and returns that window's earliest start
 * (`availableFrom`). The API spreads error metadata into the error body, so
 * it is read from the error itself, then from `meta`.
 */
function isFreeWindowRefusal(err: Record<string, unknown>): boolean {
  const meta = err.meta;
  const value =
    err.availableFrom ??
    (meta && typeof meta === 'object'
      ? (meta as Record<string, unknown>).availableFrom
      : undefined);
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

/** Prints an observability API failure on stderr (human mode). */
export function printLogsApiError(
  client: Client,
  err: unknown,
  source: LogsSourceName,
  query?: LogsQueryContext
): void {
  const failure = describeLogsApiError(client, err, source, query);
  if (!failure) {
    printError(err);
    return;
  }
  // Unexpected API failures keep the shared formatter, which includes the
  // status code.
  const status = isAPIError(err) ? err.status : undefined;
  if (
    (failure.json.reason === AGENT_REASON.API_ERROR &&
      status !== 400 &&
      status !== 504) ||
    failure.json.reason === AGENT_REASON.RATE_LIMITED
  ) {
    printError(err);
    return;
  }
  output.error(failure.human);
}
