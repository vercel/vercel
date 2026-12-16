import sleep from 'sleep-promise';
import { DeploymentError } from './errors';
import {
  formatNetworkError,
  isRetryableNetworkError,
} from './utils/network-error';
import { fetchApi, getApiDeploymentsUrl } from './utils';
import { getPollingDelay } from './utils/get-polling-delay';
import {
  isDone,
  isReady,
  isFailed,
  isBlocked,
  isAliasAssigned,
  isAliasError,
} from './utils/ready-state';
import { createDebug } from './utils';
import {
  Deployment,
  DeploymentAliasAssignedEvent,
  VercelClientOptions,
  DeploymentBuild,
  DeploymentEventType,
} from './types';

type DeploymentStatus =
  | {
      type: 'error';
      payload: any;
    }
  | {
      type: Exclude<DeploymentEventType, 'error'>;
      payload: Deployment | DeploymentBuild[];
    };

// If an error occurs, how should our retries behave?
const RETRY_COUNT = 5;
// Maximum value to cap `Retry-After` to in order to avoid hanging if we get a
// `Retry-After` value in the far future. This limit is applied before
// `RETRY_DELAY_SKEW_MS`, so the total duration can exceed this.
const RETRY_DELAY_MAX_MS = 60_000;
const RETRY_DELAY_MIN_MS = 5_000;
// We add between 0 and RETRY_DELAY_SKEW_MS of skew to the retry duration.
const RETRY_DELAY_SKEW_MS = 30_000;
const RETRY_DELAY_DEFAULT_MS = 5_000;

function getAliasAssignedEvent(
  signal: AbortSignal | undefined,
  deploymentId: string
): DeploymentAliasAssignedEvent | undefined {
  if (!signal?.aborted) return;

  const event = signal.reason;
  if (
    event?.type === 'alias-assigned' &&
    event.deploymentId === deploymentId &&
    typeof event.date === 'number' &&
    Array.isArray(event.alias) &&
    'aliasError' in event &&
    'aliasWarning' in event
  ) {
    return event;
  }

  return undefined;
}

async function sleepUntilAliasAssigned(
  duration: number,
  signal: AbortSignal | undefined,
  deploymentId: string
): Promise<void> {
  if (getAliasAssignedEvent(signal, deploymentId)) return;

  if (!signal || signal.aborted) {
    await sleep(duration);
    return;
  }

  await new Promise<void>(resolve => {
    const timeout = setTimeout(finish, duration);

    function finish() {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }

    function onAbort() {
      if (getAliasAssignedEvent(signal, deploymentId)) finish();
    }

    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function parseRetryAfterMs(response: any): number | null {
  // HTTP 429 (Too Many Requests) or 503 (Service Unavailable)
  if (response.status === 429 || response.status === 503) {
    let header: string | null = response.headers.get('Retry-After');
    if (header == null) {
      return RETRY_DELAY_DEFAULT_MS;
    }

    let retryAfterMs = Number(header) * 1000;
    if (Number.isNaN(retryAfterMs)) {
      let retryAfterDateMs = Date.parse(header);
      if (Number.isNaN(retryAfterDateMs)) {
        retryAfterMs = RETRY_DELAY_DEFAULT_MS;
      } else {
        retryAfterMs = retryAfterDateMs - Date.now();
      }
    }

    return Math.min(
      RETRY_DELAY_MAX_MS,
      Math.max(RETRY_DELAY_MIN_MS, retryAfterMs)
    );
  } else if (response.status >= 500 && response.status <= 599) {
    // HTTP 5xx: Server error, assume it's safe to retry
    return RETRY_DELAY_DEFAULT_MS;
  } else {
    return null;
  }
}

export async function* checkDeploymentStatus(
  deployment: Deployment,
  clientOptions: VercelClientOptions
): AsyncIterableIterator<DeploymentStatus> {
  const { token, teamId, apiUrl, userAgent } = clientOptions;
  const debug = createDebug(clientOptions.debug);

  let deploymentState = deployment;
  const deploymentId = deployment.id || deployment.deploymentId!;
  let aliasAssignedSignal = clientOptions.aliasAssignedSignal;

  const apiDeployments = getApiDeploymentsUrl();

  // If the deployment is ready, we don't want any of this to run
  if (isDone(deploymentState) && isAliasAssigned(deploymentState)) {
    debug(
      `Deployment is already READY and aliases are assigned. Not running status checks`
    );
    return;
  }

  // Build polling
  debug('Waiting for builds and the deployment to complete...');
  const finishedEvents = new Set();
  const startTime = Date.now();

  // Deployment polling
  polling: while (true) {
    const aliasAssignedEvent = getAliasAssignedEvent(
      aliasAssignedSignal,
      deploymentId
    );
    if (aliasAssignedEvent) {
      deploymentState = {
        ...deploymentState,
        readyState: 'READY',
        aliasAssigned: aliasAssignedEvent.date,
        alias: aliasAssignedEvent.alias,
        aliasError: aliasAssignedEvent.aliasError,
        aliasWarning: aliasAssignedEvent.aliasWarning,
      };

      if (!finishedEvents.has('ready')) {
        debug('Deployment state changed to READY');
        finishedEvents.add('ready');
        yield { type: 'ready', payload: deploymentState };
      }

      debug('Deployment alias assigned from event stream');
      return yield { type: 'alias-assigned', payload: deploymentState };
    }

    let deploymentResponse: any;
    let deploymentUpdate: any;
    let retriesLeft = RETRY_COUNT;
    let isRateLimitOrRetryAfter = false;
    while (true) {
      isRateLimitOrRetryAfter = false;
      try {
        deploymentResponse = await fetchApi(
          `${apiDeployments}/${deploymentId}${
            teamId ? `?teamId=${teamId}` : ''
          }`,
          token,
          {
            apiUrl,
            userAgent,
            dispatcher: clientOptions.dispatcher,
            getAuthHeaders: clientOptions.getAuthHeaders,
            signal: aliasAssignedSignal,
          },
          clientOptions.debug
        );
        isRateLimitOrRetryAfter =
          deploymentResponse.status === 429 ||
          (deploymentResponse.status === 503 &&
            deploymentResponse.headers.get('Retry-After') != null);
        const failFastOnRateLimit =
          Boolean(clientOptions.noRetry) && isRateLimitOrRetryAfter;
        if (
          failFastOnRateLimit ||
          parseRetryAfterMs(deploymentResponse) == null ||
          retriesLeft === 1
        ) {
          try {
            deploymentUpdate = await deploymentResponse.json();
          } catch (jsonError) {
            if (deploymentResponse.status >= 400) {
              deploymentUpdate = undefined;
            } else {
              throw jsonError;
            }
          }
        }
        if (failFastOnRateLimit) {
          break;
        }
      } catch (error) {
        if (getAliasAssignedEvent(aliasAssignedSignal, deploymentId)) {
          continue polling;
        }
        // An invalid abort reason is not a deployment failure. Disable the
        // enhancement and continue with polling alone.
        if (aliasAssignedSignal?.aborted) {
          aliasAssignedSignal = undefined;
          continue polling;
        }
        if (!isRetryableNetworkError(error)) throw error;
        retriesLeft--;
        debug(
          `Deployment status request failed (${retriesLeft} attempts remaining): ${formatNetworkError(error)}`
        );
        if (retriesLeft === 0) {
          throw Object.assign(
            new DeploymentError({
              code: 'deployment_status_unavailable',
              deploymentId,
              message: `Could not confirm the status of deployment ${deploymentId}. The deployment may still complete. Run 'vercel inspect ${deploymentId}' to check its status.`,
            }),
            { cause: error }
          );
        }
        await sleepUntilAliasAssigned(
          RETRY_DELAY_DEFAULT_MS,
          aliasAssignedSignal,
          deploymentId
        );
        if (getAliasAssignedEvent(aliasAssignedSignal, deploymentId))
          continue polling;
        continue;
      }
      if (getAliasAssignedEvent(aliasAssignedSignal, deploymentId)) {
        continue polling;
      }

      retriesLeft--;
      if (retriesLeft == 0) {
        break;
      }

      const retryAfterMs = parseRetryAfterMs(deploymentResponse);
      if (retryAfterMs != null) {
        // The `Retry-After` header from the api tells us when the next rate
        // limit token is available. There may only be a single rate limit token
        // available at that time. Add a random skew to prevent creating a
        // thundering herd.
        const randomSkewMs = Math.floor(RETRY_DELAY_SKEW_MS * Math.random());
        const waitMs = retryAfterMs + randomSkewMs;
        debug(
          'Received a transient error or rate limit ' +
            `(HTTP ${deploymentResponse.status}) while querying deployment ` +
            `status, retrying after ${waitMs}ms ` +
            `(${retryAfterMs} + ${randomSkewMs}ms of random skew)`
        );
        if (isRateLimitOrRetryAfter) {
          clientOptions.onRetryAfterWait?.({
            status: deploymentResponse.status,
            waitMs,
            retryAfterMs,
            attempt: RETRY_COUNT - retriesLeft,
            maxRetries: RETRY_COUNT - 1,
          });
        }
        await sleepUntilAliasAssigned(
          waitMs,
          aliasAssignedSignal,
          deploymentId
        );
        if (getAliasAssignedEvent(aliasAssignedSignal, deploymentId)) {
          continue polling;
        }
        continue;
      }

      break;
    }
    if (getAliasAssignedEvent(aliasAssignedSignal, deploymentId)) continue;

    if (isRateLimitOrRetryAfter) {
      debug(
        `Deployment status check was rate-limited or deferred (HTTP ${deploymentResponse.status})`
      );
      return yield {
        type: 'error',
        payload: new DeploymentError({
          code: 'deployment_status_unavailable',
          deploymentId,
          message:
            deploymentResponse.status === 429
              ? `Could not confirm the status of deployment ${deploymentId} because the Vercel API rate-limited the request. The deployment may still complete. Run 'vercel inspect ${deploymentId}' to check its status.`
              : `Could not confirm the status of deployment ${deploymentId} (HTTP ${deploymentResponse.status}). The deployment may still complete. Run 'vercel inspect ${deploymentId}' to check its status.`,
        }),
      };
    }

    if (deploymentUpdate?.error) {
      debug('Deployment status check has errorred');
      return yield { type: 'error', payload: deploymentUpdate.error };
    }

    if (deploymentResponse.status >= 400) {
      debug(
        `Deployment status check failed with HTTP ${deploymentResponse.status}`
      );
      return yield {
        type: 'error',
        payload: new DeploymentError({
          code: 'deployment_status_unavailable',
          deploymentId,
          message: `Could not confirm the status of deployment ${deploymentId} (HTTP ${deploymentResponse.status}). The deployment may still complete. Run 'vercel inspect ${deploymentId}' to check its status.`,
        }),
      };
    }

    deploymentState = deploymentUpdate;

    if (
      deploymentUpdate.readyState === 'BUILDING' &&
      !finishedEvents.has('building')
    ) {
      debug('Deployment state changed to BUILDING');
      finishedEvents.add('building');
      yield { type: 'building', payload: deploymentUpdate };
    }

    if (
      deploymentUpdate.readyState === 'CANCELED' &&
      !finishedEvents.has('canceled')
    ) {
      debug('Deployment state changed to CANCELED');
      finishedEvents.add('canceled');
      yield { type: 'canceled', payload: deploymentUpdate };
    }

    // A blocked deployment never builds, so stop polling.
    if (isBlocked(deploymentUpdate)) {
      debug('Deployment state changed to BLOCKED');
      return yield { type: 'blocked', payload: deploymentUpdate };
    }

    if (isReady(deploymentUpdate) && !finishedEvents.has('ready')) {
      debug('Deployment state changed to READY');
      finishedEvents.add('ready');
      yield { type: 'ready', payload: deploymentUpdate };
    }

    if (deploymentUpdate.checksState !== undefined) {
      if (
        deploymentUpdate.checksState === 'completed' &&
        !finishedEvents.has('checks-completed')
      ) {
        finishedEvents.add('checks-completed');

        if (deploymentUpdate.checksConclusion === 'succeeded') {
          yield {
            type: 'checks-conclusion-succeeded',
            payload: deploymentUpdate,
          };
        } else if (deploymentUpdate.checksConclusion === 'failed') {
          yield { type: 'checks-conclusion-failed', payload: deploymentUpdate };
        } else if (deploymentUpdate.checksConclusion === 'skipped') {
          yield {
            type: 'checks-conclusion-skipped',
            payload: deploymentUpdate,
          };
        } else if (deploymentUpdate.checksConclusion === 'canceled') {
          yield {
            type: 'checks-conclusion-canceled',
            payload: deploymentUpdate,
          };
        }
      }

      if (
        deploymentUpdate.checksState === 'registered' &&
        !finishedEvents.has('checks-registered')
      ) {
        finishedEvents.add('checks-registered');
        yield { type: 'checks-registered', payload: deploymentUpdate };
      }

      if (
        deploymentUpdate.checksState === 'running' &&
        !finishedEvents.has('checks-running')
      ) {
        finishedEvents.add('checks-running');
        yield { type: 'checks-running', payload: deploymentUpdate };
      }
    }

    // v2 checks: if deployment-alias check has failed, exit immediately
    if (
      deploymentUpdate.checks?.['deployment-alias']?.state === 'failed' &&
      !finishedEvents.has('checks-v2-failed')
    ) {
      debug('v2 deployment-alias check failed');
      finishedEvents.add('checks-v2-failed');
      return yield {
        type: 'checks-v2-failed',
        payload: deploymentUpdate,
      };
    }

    if (isAliasAssigned(deploymentUpdate)) {
      debug('Deployment alias assigned');
      return yield { type: 'alias-assigned', payload: deploymentUpdate };
    }

    if (isAliasError(deploymentUpdate)) {
      return yield { type: 'error', payload: deploymentUpdate.aliasError };
    }

    if (
      deploymentUpdate.readyState === 'ERROR' &&
      deploymentUpdate.errorCode === 'BUILD_FAILED'
    ) {
      return yield { type: 'error', payload: deploymentUpdate };
    }

    if (isFailed(deploymentUpdate)) {
      return yield {
        type: 'error',
        payload: deploymentUpdate.error || deploymentUpdate,
      };
    }

    const elapsed = Date.now() - startTime;
    const duration = getPollingDelay(elapsed);
    await sleepUntilAliasAssigned(duration, aliasAssignedSignal, deploymentId);
  }
}
