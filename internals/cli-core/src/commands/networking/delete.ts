import { mutate } from './endpoints';
import { nextCommand } from './next-steps';
import {
  approveDeletion,
  mutationResult,
  readMutableEndpoint,
} from './mutations';
import type { Action } from './shared';
import { waitForEndpoint } from './wait';

export default async function deleteEndpoint(
  action: Action,
  endpointId: string
): Promise<number> {
  const { client, target, flags, mode, settings } = action;
  const endpoint = await readMutableEndpoint(action, endpointId);
  const approval = await approveDeletion(action, endpoint);

  if (typeof approval === 'number') {
    return approval;
  }

  await mutate(client, target, 'DELETE', undefined, endpoint);

  if (flags['--no-wait']) {
    return mutationResult(action, {
      operation: 'delete',
      outcome: 'accepted',
      endpoint,
      next: [nextCommand(target, 'inspect', [endpointId])],
      warnings: approval.warnings,
    });
  }

  await waitForEndpoint(client, target, {
    initial: endpoint,
    until: 'removed',
    timeout: settings.timeout,
    json: mode.json,
  });

  return mutationResult(action, {
    operation: 'delete',
    outcome: 'deleted',
    endpoint: { endpointId: endpoint.endpointId },
    next: [nextCommand(target, 'list', [], 'List the remaining endpoints')],
    warnings: approval.warnings,
  });
}
