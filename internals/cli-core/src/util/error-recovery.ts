import type Client from './client';
import { InvalidToken, UserUnavailable } from './errors-ts';
import {
  currentTeamPlan,
  observabilityPlusDenialReason,
  observabilityPlanRecovery,
} from './metrics/plan-gate';
import { getCommandNamePlain } from './pkg-name';
import { teamCache } from './teams/get-team-by-id-or-slug';

export interface ErrorRecovery {
  hint?: string;
  /** Whether repeating the same request can succeed without changing its prerequisites. */
  retryable?: boolean;
  retryAfterMs?: number;
  userActionRequired?: boolean;
  scope?: string;
  action?: string;
  resource?: string;
}

export function errorContext(client?: Client): string | undefined {
  // Use the resolved identity, not a flag-like string inside a command value.
  const teamId = client?.config?.currentTeam;
  if (teamId) {
    // Error reporting must not make another request that could also fail.
    // An unresolved team must not be mislabeled as the personal account.
    return (
      client?.teams?.find(team => team.id === teamId || team.slug === teamId)
        ?.slug ?? teamCache.get(teamId)?.slug
    );
  }
  return client?.user?.username || client?.user?.email;
}

export const TOKENS_URL = 'https://vercel.com/account/tokens';

/** The API rejected the credentials themselves (flagged by the API, not any 401/403). */
export function isInvalidTokenApiError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { status, invalidToken, missingToken } = error as {
    status?: unknown;
    invalidToken?: unknown;
    missingToken?: unknown;
  };
  return (
    (status === 401 || status === 403) &&
    (invalidToken === true || missingToken === true)
  );
}

/** Rejected credentials. A token refused only the user (`UserUnavailable`) isn't one. */
export function isInvalidTokenError(error: unknown): boolean {
  return (
    (error instanceof InvalidToken && !(error instanceof UserUnavailable)) ||
    isInvalidTokenApiError(error)
  );
}

export function getInvalidTokenRecovery(client?: Client): ErrorRecovery {
  const source = client?.authConfig?.tokenSource;
  const create = `Create a token at ${TOKENS_URL}.`;
  const hint =
    source === 'env'
      ? `Replace the token in VERCEL_TOKEN with a valid one, or unset it to use the saved login, then retry. ${create}`
      : source === 'flag'
        ? `Pass a valid token with --token, or set VERCEL_TOKEN, then retry. ${create}`
        : // `login` does not need a TTY. It prints a URL and a code for a person to approve.
          `Run \`${getCommandNamePlain('login')}\`. It prints a URL and a code. A person opens the URL to approve the login. Or set VERCEL_TOKEN or pass --token with a valid token, then retry. ${create}`;
  return { hint, retryable: false, userActionRequired: true };
}

/** CLI copy for a flag change that the Flags API rejects because an experiment uses the flag. */
export interface FlagExperimentConflict {
  /** Conflict headline written by the CLI. */
  message: string;
  /** The API's own message, as remote text for a detail row. */
  remoteMessage: string;
  /** The command that shows the experiment, without `vercel` and global options. */
  commandTemplate: string;
}

/**
 * `updateFlag` adds the failed action and the experiment ID to an
 * `experiment_owned_flag` error. Without them (for example `flags rm`), the
 * error keeps the API message as its headline.
 */
export function getFlagExperimentConflict(error: {
  code?: string;
  serverMessage?: string;
  failedAction?: string;
  experimentId?: string;
}): FlagExperimentConflict | undefined {
  if (error.code !== 'experiment_owned_flag' || !error.failedAction) {
    return undefined;
  }
  const experiment = error.experimentId
    ? `Experiment ${error.experimentId}`
    : 'An experiment';
  return {
    message: `Can't ${error.failedAction}. ${experiment} uses it.`,
    remoteMessage: (error.serverMessage ?? '')
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
      .trim(),
    commandTemplate: `experiments inspect ${error.experimentId ?? '<experiment>'}`,
  };
}

function experimentInspectCommand(experimentId?: string): string {
  return getCommandNamePlain(
    `experiments inspect ${experimentId ?? '<experiment>'}`
  );
}

/** Recovery is selected by the failure, never by an unrelated command-family default. */
export function getErrorRecovery(
  error: {
    status?: number | string;
    code?: string;
    experimentId?: string;
    reason?: string;
    message?: string;
    serverMessage?: string;
    retryAfterMs?: number | 'never';
    action?: string;
    resource?: string;
  },
  client?: Client
): ErrorRecovery {
  const reason = error.reason?.toLowerCase();
  const scope = errorContext(client);
  if (isInvalidTokenApiError(error)) {
    return getInvalidTokenRecovery(client);
  }
  if (
    error.status === 403 ||
    ['forbidden', 'permission_denied', 'scope_not_accessible'].includes(
      reason ?? ''
    )
  ) {
    return {
      hint: `Check that the selected team is correct${scope ? ` (${scope})` : ''}. If it is, ask a team owner to grant the required access. Retry only after the team or access changes.`,
      retryable: false,
      userActionRequired: true,
      ...(scope && { scope }),
      ...(error.action && { action: error.action }),
      ...(error.resource && { resource: error.resource }),
    };
  }
  if (error.status === 401 || reason === 'not_authorized') {
    return {
      hint: 'Provide valid credentials for the intended account and team, then retry.',
      retryable: false,
      userActionRequired: true,
    };
  }
  if (
    error.status === 402 ||
    ['payment_required', 'plan_upgrade_required'].includes(reason ?? '')
  ) {
    const message = error.serverMessage ?? error.message ?? '';
    return {
      hint:
        observabilityPlanRecovery(
          message,
          observabilityPlusDenialReason(error),
          currentTeamPlan(client)
        )?.hint ??
        (/(?:disabled|switched off|re-enable)/i.test(message)
          ? 'Enable the feature for the selected team or project, then retry.'
          : /(?:overdue|payment method|unpaid|balance)/i.test(message)
            ? 'Ask a team owner to resolve the billing issue, then retry.'
            : /(?:plan|subscription)/i.test(message)
              ? 'Ask a team owner to confirm the required plan or subscription before changing billing. Retry after access is enabled.'
              : 'Check the billing or feature requirement reported above with a team owner. Retry after that requirement is resolved.'),
      retryable: false,
      userActionRequired: true,
      ...(scope && { scope }),
    };
  }
  if (error.code === 'experiment_owned_flag') {
    // The Flags API protects what a linked experiment depends on, also when
    // `flags rm` deletes the flag. Its message names the flag and the
    // experiment. The same request fails again until the experiment changes.
    return {
      hint: `An experiment uses this flag. To see the experiment, run \`${experimentInspectCommand(error.experimentId)}\`.`,
      retryable: false,
      userActionRequired: true,
    };
  }
  if (error.status === 429 || reason === 'rate_limited') {
    const wait = error.retryAfterMs;
    return {
      hint:
        typeof wait === 'number' && Number.isFinite(wait) && wait > 0
          ? `Wait at least ${Math.ceil(wait / 1000)} seconds before trying again.`
          : wait === 'never'
            ? 'This request cannot be retried with the current limit. Ask a team owner to review the limit.'
            : 'The request limit was reached. Wait before trying again; no retry time was provided.',
      retryable: wait !== 'never',
      ...(typeof wait === 'number' &&
        Number.isFinite(wait) &&
        wait > 0 && { retryAfterMs: wait }),
    };
  }
  return {};
}
