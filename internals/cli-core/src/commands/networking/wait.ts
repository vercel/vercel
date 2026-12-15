import { setTimeout as delay } from 'node:timers/promises';
import type Client from '../../util/client';
import output from '../../output-manager';
import { remoteText } from '../../util/output/remote-text';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { isAPIError } from '../../util/errors-ts';
import { AGENT_REASON } from '../../util/agent-output-constants';
import {
  awaitsAcceptance,
  endpointEvidence,
  isInterfaceEndpoint,
  wasRejected,
  privateLinkFetch,
  readEndpoint,
  type Endpoint,
} from './endpoints';
import { nextCommand } from './next-steps';
import type { Target } from './target';
import { PrivateLinkError } from './shared';

interface WaitOptions {
  initial: Endpoint | string;
  timeout: number;
  json?: boolean;
}

interface AvailabilityOptions extends WaitOptions {
  until: 'available';
  requestedDns?: boolean;
  settleOnAcceptance?: boolean;
}

interface RemovalOptions extends WaitOptions {
  until: 'removed';
}

export function waitForEndpoint(
  client: Client,
  target: Target,
  options: AvailabilityOptions
): Promise<Endpoint>;

export function waitForEndpoint(
  client: Client,
  target: Target,
  options: RemovalOptions
): Promise<void>;

export async function waitForEndpoint(
  client: Client,
  target: Target,
  options: AvailabilityOptions | RemovalOptions
): Promise<Endpoint | void> {
  const { initial, timeout, json = false } = options;
  const deleting = options.until === 'removed';
  const requestedDns =
    options.until === 'available' && options.requestedDns === true;
  const settleOnAcceptance =
    options.until === 'available' && options.settleOnAcceptance === true;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  let signalExitCode: number | undefined;
  const interrupt = (code: number) => () => {
    signalExitCode = code;
    controller.abort();
  };

  const handlers = {
    SIGINT: interrupt(130),
    SIGTERM: interrupt(143),
    SIGHUP: interrupt(129),
  };

  for (const [signal, handler] of Object.entries(handlers)) {
    process.on(signal, handler);
  }

  let endpoint = typeof initial === 'string' ? undefined : initial;
  const endpointId = typeof initial === 'string' ? initial : initial.endpointId;
  const next = [
    nextCommand(
      target,
      'inspect',
      [endpointId],
      deleting
        ? 'Check whether the deletion finished'
        : 'Check whether the endpoint is available'
    ),
  ];
  const evidence = () => {
    const terminal =
      !deleting &&
      endpoint &&
      (endpoint.status === 'available' ||
        endpoint.status === 'failed' ||
        wasRejected(endpoint));

    return {
      endpoint: endpointEvidence(endpoint ?? { endpointId }),
      remote: terminal ? 'finished' : 'may_continue',
    };
  };

  let lastStatus: string | undefined;

  const progress = () => {
    if (json || !endpoint || endpoint.status === lastStatus) {
      return;
    }

    lastStatus = endpoint.status;
    printAlignedLabel('Status', remoteText(endpoint.status));

    if (awaitsAcceptance(endpoint)) {
      output.print('  The AWS service owner must accept the connection.\n');
    }
  };

  if (!json) {
    output.print(
      `Waiting for PrivateLink endpoint ${deleting ? 'Vercel record removal' : 'availability'}…\n`
    );
    printAlignedLabel('Endpoint', remoteText(endpointId));
  }

  try {
    progress();

    if (!deleting && endpoint) {
      const terminal = checkSettled(
        endpoint,
        requestedDns,
        settleOnAcceptance,
        evidence(),
        next
      );

      if (terminal) {
        return endpoint;
      }
    }

    while (!controller.signal.aborted) {
      const requestController = new AbortController();
      const requestTimer = setTimeout(() => requestController.abort(), 30_000);
      const cancelRequest = () => requestController.abort();

      controller.signal.addEventListener('abort', cancelRequest, {
        once: true,
      });

      const requestSignal = requestController.signal;

      try {
        endpoint = await readEndpoint(
          client,
          target,
          endpointId,
          requestSignal
        );
      } catch (error) {
        if (!deleting || !isAPIError(error) || error.status !== 404) {
          throw error;
        }

        const parentPath =
          target.scope === 'project'
            ? `/v9/projects/${encodeURIComponent(target.id)}`
            : `/v1/connect/networks/${encodeURIComponent(target.id)}`;
        const parent = await privateLinkFetch<{
          id: string;
          accountId?: string;
          teamId?: string;
        }>(client, parentPath, {
          signal: requestSignal,
          retry: { retries: 0 },
          bailOn429: true,
        });
        const parentTeam = parent.teamId ?? parent.accountId;

        if (
          parent.id !== target.id ||
          (parentTeam && parentTeam !== target.teamId)
        ) {
          throw new PrivateLinkError(
            'Parent access could not be verified; endpoint cleanup is unconfirmed.',
            { reason: AGENT_REASON.UNKNOWN_OUTCOME, data: evidence(), next }
          );
        }

        controller.signal.throwIfAborted();

        return undefined;
      } finally {
        clearTimeout(requestTimer);
        controller.signal.removeEventListener('abort', cancelRequest);
      }

      controller.signal.throwIfAborted();
      progress();

      if (deleting && endpoint.status === 'failed') {
        throw new PrivateLinkError(
          `Failed to delete PrivateLink endpoint ${endpointId}. Its status is failed.`,
          {
            reason: AGENT_REASON.API_ERROR,
            data: { endpoint: endpointEvidence(endpoint), remote: 'finished' },
            next,
          }
        );
      }

      if (
        !deleting &&
        checkSettled(
          endpoint,
          requestedDns,
          settleOnAcceptance,
          evidence(),
          next
        )
      ) {
        return endpoint;
      }

      await delay(5_000, undefined, { signal: controller.signal });
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      if (error instanceof PrivateLinkError) {
        throw error;
      }

      throw new PrivateLinkError("Couldn't continue observing the endpoint.", {
        reason: AGENT_REASON.API_ERROR,
        data: {
          ...evidence(),
          phase: 'observation',
          ...(isAPIError(error)
            ? {
                httpStatus: error.status,
                remoteMessage: remoteText(error.serverMessage),
                retryAfterMs: error.retryAfterMs,
              }
            : {}),
        },
        next,
        origin: error,
      });
    }
  } finally {
    clearTimeout(timer);

    for (const [signal, handler] of Object.entries(handlers)) {
      process.removeListener(signal, handler);
    }
  }

  if (signalExitCode) {
    throw new PrivateLinkError('Stopped waiting. Remote work may continue.', {
      reason: AGENT_REASON.CANCELED,
      exitCode: signalExitCode,
      data: evidence(),
      next,
    });
  }

  const approval =
    endpoint && awaitsAcceptance(endpoint)
      ? ' The AWS service owner must accept the connection.'
      : '';

  throw new PrivateLinkError(
    `Timed out waiting for PrivateLink endpoint ${deleting ? 'Vercel record removal' : 'availability'}.${approval} Remote work may continue.`,
    { reason: AGENT_REASON.TIMEOUT, data: evidence(), next }
  );
}

/**
 * True once the endpoint reached a state the wait ends on. Throws for
 * failed or rejected provisioning and for requested DNS that never arrived.
 */
function checkSettled(
  endpoint: Endpoint,
  requestedDns: boolean,
  settleOnAcceptance: boolean,
  data: Record<string, unknown>,
  next: ReturnType<typeof nextCommand>[]
) {
  if (endpoint.status === 'failed' || wasRejected(endpoint)) {
    throw new PrivateLinkError(
      wasRejected(endpoint)
        ? 'The AWS service owner rejected the connection.'
        : 'PrivateLink endpoint provisioning failed.',
      { reason: AGENT_REASON.PROVISIONING_FAILED, data, next }
    );
  }

  if (settleOnAcceptance && awaitsAcceptance(endpoint)) {
    return true;
  }

  if (endpoint.status !== 'available') {
    return false;
  }

  if (
    requestedDns &&
    isInterfaceEndpoint(endpoint) &&
    !endpoint.privateDnsNames?.length
  ) {
    throw new PrivateLinkError(
      'The endpoint is available, but requested private DNS is unavailable. The endpoint was preserved for inspection and repair.',
      { reason: AGENT_REASON.INCOMPLETE_OPERATION, data, next }
    );
  }

  return true;
}
