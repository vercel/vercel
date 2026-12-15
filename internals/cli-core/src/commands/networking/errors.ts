import { isPromptCanceledError } from '../../util/input/prompt-cancellation';
import type Client from '../../util/client';
import { isArgumentError } from '../../util/get-args';
import { InvalidToken, isAPIError } from '../../util/errors-ts';
import { remoteText } from '../../util/output/remote-text';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import {
  jsonNextStep,
  writeJsonFailure,
  type JsonNextStep,
} from '../../util/json-output';
import { isInvalidTokenApiError } from '../../util/error-recovery';
import {
  buildInvalidTokenAgentError,
  shouldEmitNonInteractiveCommandError,
  writeAgentError,
  writeTrackedActionRequired,
} from '../../util/agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import output from '../../output-manager';
import { nextCommand, safeSelector } from './next-steps';
import type { Target } from './target';
import {
  PrivateLinkError,
  printNextSteps,
  reasonForHttpStatus,
  type Operation,
} from './shared';

export interface ErrorContext {
  operation: Operation;
  endpointId?: string;
  target?: Target;
}

export function reportError(
  client: Client,
  error: unknown,
  asJson: boolean,
  context?: ErrorContext
): number {
  if (
    isPromptCanceledError(error) ||
    (error instanceof Error &&
      ['ExitPromptError', 'AbortPromptError'].includes(error.name))
  ) {
    error = new PrivateLinkError('Canceled. Nothing was changed.', {
      reason: AGENT_REASON.CANCELED,
      exitCode: 130,
      data: { remote: 'none' },
    });
  }

  const known = error instanceof PrivateLinkError ? error : undefined;
  const api = isAPIError(error) ? error : undefined;
  const usage = isArgumentError(error);
  const origin = known?.origin ?? error;
  const invalidToken =
    origin instanceof InvalidToken || isInvalidTokenApiError(origin);
  const exitCode = known?.exitCode ?? (usage ? 2 : 1);
  let reason: string = AGENT_REASON.API_ERROR;
  let message = "Couldn't complete the PrivateLink command.";
  let hint: string | undefined;
  let next: JsonNextStep[] = [];

  if (invalidToken) {
    const shared = buildInvalidTokenAgentError(client);

    reason = shared.reason;
    message = shared.message;
    hint = shared.hint;
    next = [
      ...(shared.next ?? []).map(step =>
        jsonNextStep(client, ['login'], step.when)
      ),
      ...(known?.next ?? []).map(step => ({
        ...step,
        when: 'After signing in, check the endpoint',
      })),
    ];
  } else if (known) {
    reason = known.reason;
    message = known.message;
    next = known.next;
  } else if (usage) {
    reason = AGENT_REASON.INVALID_ARGUMENTS;
    message = remoteText(
      error instanceof Error ? error.message : 'Invalid arguments.'
    );
  } else if (api) {
    reason = reasonForHttpStatus(api.status);
  }

  const target = context?.target;
  const data: Record<string, unknown> = {
    ...(context ? { operation: context.operation } : {}),
    ...(target
      ? { teamId: target.teamId, [`${target.scope}Id`]: target.id }
      : {}),
    ...(context?.endpointId ? { endpointId: context.endpointId } : {}),
    ...known?.data,
  };

  if (api) {
    data.httpStatus = api.status;
    data.remoteMessage = remoteText(api.serverMessage);
    data.retryAfterMs = api.retryAfterMs;
  }

  const httpStatus = data.httpStatus;
  const knownRetryAfterMs =
    typeof data.retryAfterMs === 'number' &&
    Number.isFinite(data.retryAfterMs) &&
    data.retryAfterMs > 0
      ? data.retryAfterMs
      : undefined;
  const retryAfter =
    knownRetryAfterMs === undefined
      ? undefined
      : Math.ceil(knownRetryAfterMs / 1000);

  delete data.retryAfterMs;
  const observing = data.phase === 'observation';
  const endpoint =
    data.endpoint && typeof data.endpoint === 'object' ? data.endpoint : {};
  const endpointId =
    'endpointId' in endpoint ? endpoint.endpointId : data.endpointId;

  if (httpStatus === 401 && reason === AGENT_REASON.API_ERROR) {
    reason = AGENT_REASON.NOT_AUTHORIZED;
  }

  if (httpStatus === 429 && reason !== AGENT_REASON.UNKNOWN_OUTCOME) {
    reason = AGENT_REASON.RATE_LIMITED;
    message = 'Too many requests to the Vercel API.';

    if (retryAfter !== undefined) {
      message += ` Wait ${retryAfter} second${retryAfter === 1 ? '' : 's'} before the next request.`;
    } else {
      message += ' Wait before the next request; no retry time was provided.';
    }
  }

  if (
    target &&
    context &&
    (httpStatus === 403 || httpStatus === 404) &&
    (!known ||
      observing ||
      known.reason === AGENT_REASON.PERMISSION_DENIED ||
      known.reason === AGENT_REASON.NOT_FOUND)
  ) {
    const parent = `${target.scope} ${safeSelector(target.id, target.scope === 'project' ? '<PROJECT>' : '<NETWORK>')}`;
    let action = context.operation === 'context' ? 'read' : context.operation;

    if (observing) {
      action = 'continue observing';
    }

    let subject = `PrivateLink endpoints in ${parent}`;

    if (typeof endpointId === 'string') {
      subject = `PrivateLink endpoint ${safeSelector(endpointId, '<ENDPOINT>')} in ${parent}`;
    } else if (context.operation === 'context') {
      subject = `PrivateLink prerequisites for ${parent}`;
    }

    if (httpStatus === 403) {
      reason = AGENT_REASON.PERMISSION_DENIED;
      message = `Can't ${action} ${subject}. Access was denied.`;
      next = [
        nextCommand(
          target,
          'context',
          [],
          'After a team owner confirms your access and networking eligibility, check prerequisites'
        ),
      ];
    } else {
      reason = AGENT_REASON.NOT_FOUND;
      message = `Couldn't ${action} ${subject}. The selected endpoint or parent was not found in this team.`;
      next = [
        nextCommand(
          target,
          typeof endpointId === 'string' ? 'list' : 'context',
          [],
          'Verify the parent selector and team, then check the selected context'
        ),
      ];
    }
  }

  const failure =
    context && !observing && !invalidToken
      ? describeMutationFailure(context, origin, known)
      : undefined;

  if (failure) {
    reason = failure.reason;
    message = failure.message;
    next = failure.next ?? next;
    data.remote = 'none';
  }

  if (observing) {
    if (invalidToken || reason === AGENT_REASON.RATE_LIMITED) {
      message = `Couldn't continue observing the endpoint. ${message}`;
    }

    if (context?.operation === 'create') {
      message += ' Creation was accepted.';
    } else if (context?.operation === 'delete') {
      message +=
        ' Deletion was accepted; Vercel record removal is unconfirmed.';
    }

    message += ' Remote work may continue.';
  }

  const actionRequired =
    (data.remote === undefined || data.remote === 'none') &&
    (exitCode === 2 ||
      reason === AGENT_REASON.LOGIN_REQUIRED ||
      known?.reason === AGENT_REASON.SCOPE_NOT_ACCESSIBLE);

  if (asJson || shouldEmitNonInteractiveCommandError(client)) {
    const payload = {
      reason,
      message,
      ...(hint ? { hint } : {}),
      data,
      next,
      ...(knownRetryAfterMs !== undefined
        ? { retryAfterMs: knownRetryAfterMs }
        : {}),
      ...(failure?.retryable ? { retryable: true } : {}),
      ...(reason === AGENT_REASON.UNKNOWN_OUTCOME ||
      reason === AGENT_REASON.TIMEOUT ||
      (data.remote !== undefined && data.remote !== 'none')
        ? { retryable: false }
        : {}),
      ...(reason === AGENT_REASON.CONFIRMATION_REQUIRED ||
      reason === AGENT_REASON.LOGIN_REQUIRED
        ? { userActionRequired: true }
        : {}),
    };

    if (asJson) {
      return writeJsonFailure(
        client,
        {
          status: actionRequired
            ? AGENT_STATUS.ACTION_REQUIRED
            : AGENT_STATUS.ERROR,
          ...payload,
        },
        exitCode
      );
    }

    if (actionRequired) {
      writeTrackedActionRequired(client, {
        status: AGENT_STATUS.ACTION_REQUIRED,
        ...payload,
      });
    } else {
      writeAgentError(client, { status: AGENT_STATUS.ERROR, ...payload });
    }

    return exitCode;
  }

  if (exitCode === 130) {
    output.print(`${message}\n`);
  } else {
    output.fatal(message);
  }

  if (hint) {
    output.print(`  ${hint}\n`);
  }

  if (data.remoteMessage) {
    printAlignedLabel('API detail', String(data.remoteMessage));
  }

  if (retryAfter !== undefined && reason !== AGENT_REASON.RATE_LIMITED) {
    printAlignedLabel('Retry after', `${retryAfter} seconds`);
  }

  for (const [field, label] of [
    ['teamId', 'Team ID'],
    ['projectId', 'Project ID'],
    ['networkId', 'Network ID'],
  ]) {
    if (typeof data[field] === 'string') {
      printAlignedLabel(label, remoteText(data[field]));
    }
  }

  if (typeof endpointId === 'string') {
    printAlignedLabel('Endpoint ID', remoteText(endpointId));
  }

  if ('status' in endpoint && typeof endpoint.status === 'string') {
    printAlignedLabel('Status', remoteText(endpoint.status));
  }

  printNextSteps(next, 'Next step');

  return exitCode;
}

const MUTATIONS: ReadonlySet<Operation> = new Set([
  'create',
  'update',
  'delete',
]);

/**
 * CLI copy for the PrivateLink API's error codes, per the guidelines' error
 * classes. The API's own message stays in the `API detail` row, because one
 * code (`bad_request`) covers several causes.
 */
function conflictCause(code: string, target?: Target): string | undefined {
  switch (code) {
    case 'endpoint_already_exists':
      return target?.scope === 'network'
        ? 'An endpoint for this AWS service already exists on this network'
        : 'An endpoint for this AWS service already exists in this region';
    case 'private_dns_conflict':
      return 'Its private DNS names conflict with another endpoint or hosted zone on this network';
    case 'invalid_endpoint_state':
      return "The endpoint's current status doesn't allow this change";
    case 'invalid_network_state':
      return "The Secure Compute network isn't ready for endpoint changes";
    case 'conflict':
      return 'The Secure Compute network changed while the request ran';
    default:
      return undefined;
  }
}

interface MutationFailure {
  reason: string;
  message: string;
  next?: JsonNextStep[];
  retryable?: boolean;
}

function describeMutationFailure(
  context: ErrorContext,
  origin: unknown,
  known: PrivateLinkError | undefined
): MutationFailure | undefined {
  if (
    !MUTATIONS.has(context.operation) ||
    !isAPIError(origin) ||
    known?.reason === AGENT_REASON.UNKNOWN_OUTCOME
  ) {
    return undefined;
  }

  const { target, endpointId } = context;
  const object =
    endpointId !== undefined
      ? `PrivateLink endpoint ${safeSelector(endpointId, '<ENDPOINT>')}`
      : 'a PrivateLink endpoint';
  const verb = `${context.operation} ${object}`;
  const recovery = target
    ? [
        endpointId !== undefined
          ? nextCommand(target, 'inspect', [endpointId], 'Check the endpoint')
          : nextCommand(target, 'list', [], 'List the existing endpoints'),
      ]
    : undefined;
  const code = typeof origin.code === 'string' ? origin.code : '';

  if (origin.status === 409) {
    const cause = conflictCause(code, target);

    return cause
      ? {
          reason: AGENT_REASON.CONFLICT,
          message: `Can't ${verb}. ${cause}.`,
          next: recovery,
        }
      : undefined;
  }

  if (origin.status === 400) {
    return {
      reason: AGENT_REASON.API_ERROR,
      message:
        code === 'incompatible_availability_zones'
          ? `Can't ${verb}. The AWS service isn't available in the network's availability zones.`
          : `Couldn't ${verb}. The API rejected the request.`,
    };
  }

  if (origin.status === 503 && code === 'service_unavailable') {
    return {
      reason: AGENT_REASON.API_ERROR,
      message: `Couldn't ${verb}. Other PrivateLink endpoint changes for this ${target?.scope ?? 'parent'} are in progress. Nothing was changed; try again in a few moments.`,
      retryable: true,
    };
  }

  return undefined;
}
