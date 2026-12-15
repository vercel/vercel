import { AGENT_REASON } from '../../util/agent-output-constants';
import type { DeprecatedOptionWarning } from '../../util/renamed-option';
import { endpointEvidence, isInterfaceEndpoint, mutate } from './endpoints';
import { nextCommand } from './next-steps';
import {
  approvePrivateDnsChange,
  deploymentNext,
  mutationResult,
  readMutableEndpoint,
} from './mutations';
import { PrivateLinkError, type Action } from './shared';

type UpdateBody = {
  name?: string;
  enablePrivateDns?: boolean;
};

export default async function update(
  action: Action,
  endpointId: string
): Promise<number> {
  const { client, target, flags } = action;
  const endpoint = await readMutableEndpoint(action, endpointId);
  let requestedDns = flags['--private-dns'];

  if (flags['--no-private-dns']) {
    requestedDns = false;
  }

  const body: UpdateBody = {};
  const name = flags['--name'];

  if (name !== undefined && name !== endpoint.name) {
    body.name = name;
  }

  if (
    requestedDns !== undefined &&
    (endpoint.status !== 'available' ||
      requestedDns !== Boolean(endpoint.privateDnsNames?.length))
  ) {
    body.enablePrivateDns = requestedDns;
  }

  if (body.name === undefined && body.enablePrivateDns === undefined) {
    return mutationResult(action, {
      operation: 'update',
      outcome: 'unchanged',
      endpoint,
      next: [nextCommand(target, 'inspect', [endpointId])],
    });
  }

  let warnings: DeprecatedOptionWarning[] = [];

  if (body.enablePrivateDns !== undefined) {
    const approval = await approvePrivateDnsChange(
      action,
      endpoint,
      body.enablePrivateDns
    );

    if (typeof approval === 'number') {
      return approval;
    }

    warnings = approval.warnings;
  }

  const result = await mutate(client, target, 'PATCH', body, endpoint);

  if (!result) {
    throw new PrivateLinkError(
      "Couldn't confirm the update result. Inspect before making another change.",
      {
        reason: AGENT_REASON.UNKNOWN_OUTCOME,
        data: { endpoint: endpointEvidence(endpoint), remote: 'unknown' },
        next: [nextCommand(target, 'inspect', [endpointId])],
      }
    );
  }

  const next = [nextCommand(target, 'inspect', [endpointId])];

  if (
    body.enablePrivateDns !== undefined &&
    target.scope === 'project' &&
    isInterfaceEndpoint(result)
  ) {
    const dnsReady =
      result.status === 'available' &&
      Boolean(result.privateDnsNames?.length) === body.enablePrivateDns;

    next.push(deploymentNext(target, { afterAvailability: !dnsReady }));
  }

  return mutationResult(action, {
    operation: 'update',
    outcome: 'updated',
    endpoint: result,
    next,
    warnings,
  });
}
