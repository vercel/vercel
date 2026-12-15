import { writeJsonResult, type JsonNextStep } from '../../util/json-output';
import { readEndpoint } from './endpoints';
import { formatEndpoint } from './format';
import { deploymentNext, hasReadyPrivateDns } from './mutations';
import { printNextSteps, type Action } from './shared';
import { waitForEndpoint } from './wait';

export default async function inspect(
  { client, target, flags, mode, settings }: Action,
  endpointId: string
): Promise<number> {
  const endpoint = flags['--wait']
    ? await waitForEndpoint(client, target, {
        initial: endpointId,
        until: 'available',
        timeout: settings.timeout,
        json: mode.json,
      })
    : await readEndpoint(client, target, endpointId);
  const next: JsonNextStep[] =
    flags['--wait'] && hasReadyPrivateDns(target, endpoint)
      ? [deploymentNext(target)]
      : [];

  if (mode.json) {
    return writeJsonResult(client, {
      endpoint,
      ...(next.length ? { next } : {}),
    });
  }

  client.stdout.write(`${formatEndpoint(endpoint)}\n`);
  printNextSteps(next, 'Next step');

  return 0;
}
