import { AGENT_REASON, type AgentReason } from './agent-output-constants';
import { isAPIError } from './errors-ts';

interface ApiErrorContext {
  action: string;
  target: string;
  notFoundTarget?: string;
  mutation?: boolean;
}

export function describeApiError(
  error: unknown,
  { action, target, notFoundTarget = target, mutation = false }: ApiErrorContext
) {
  const status = isAPIError(error) ? error.status : undefined;
  const unknownOutcome = mutation && (status === undefined || status >= 500);
  let reason: AgentReason;
  let message: string;
  switch (status) {
    case 400:
      reason = AGENT_REASON.INVALID_REQUEST;
      message = `Couldn't ${action} ${target}. The Vercel API rejected the request.`;
      break;
    case 402:
      reason = AGENT_REASON.PAYMENT_REQUIRED;
      message = `Can't ${action} ${target}. The team's plan or billing blocks the request.`;
      break;
    case 401:
      reason = AGENT_REASON.LOGIN_REQUIRED;
      message = `Couldn't ${action} ${target}. Authentication failed.`;
      break;
    case 403:
      reason = AGENT_REASON.PERMISSION_DENIED;
      message = `You don't have permission to ${action} ${target}.`;
      break;
    case 404:
      reason = AGENT_REASON.NOT_FOUND;
      message = `Couldn't find ${notFoundTarget}.`;
      break;
    case 409:
      reason = AGENT_REASON.CONFLICT;
      message = `Can't ${action} ${target}. The request conflicts with its current state.`;
      break;
    case 429:
      reason = AGENT_REASON.RATE_LIMITED;
      message = `Couldn't ${action} ${target}. Too many requests to the Vercel API.`;
      break;
    default:
      if (unknownOutcome) {
        reason = AGENT_REASON.UNKNOWN_OUTCOME;
        message = `Can't confirm whether the request to ${action} ${target} finished.`;
      } else {
        reason = AGENT_REASON.API_ERROR;
        message = `Failed to ${action} ${target}.`;
      }
      break;
  }
  return {
    reason,
    message,
    retryable: false,
    data: {
      ...(status !== undefined && { httpStatus: status }),
      ...(unknownOutcome && { remote: 'unknown' }),
    },
  };
}
