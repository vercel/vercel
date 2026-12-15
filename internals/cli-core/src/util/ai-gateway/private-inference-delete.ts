import type Client from '../client';
import output from '../../output-manager';
import { AGENT_REASON } from '../agent-output-constants';
import { isAPIError } from '../errors-ts';
import { printAlignedLabel } from '../output/print-aligned-label';
import {
  type Failure,
  type NextStep,
  printSteps,
  privateInferenceStep,
  readForbidden,
  reportApiError,
  reportFailure,
} from './private-inference-output';

export type Noun = 'private provider' | 'private model';

const groupOf = (noun: Noun) =>
  noun === 'private model' ? 'models' : 'providers';

const deleteForbidden = (noun: Noun, team: string) => ({
  message: `Your role on ${team} can't delete ${noun}s.`,
  recovery: 'Ask a team owner for a role that can, such as Member.',
});

/** What a failed delete request means, in CLI copy. */
export function deleteFailure(
  client: Client,
  err: unknown,
  noun: Noun,
  slug: string,
  team: string
): Failure {
  const status = isAPIError(err) ? err.status : undefined;
  if (status === 404) {
    return {
      reason: AGENT_REASON.NOT_FOUND,
      message: `Couldn't find ${noun} ${slug} in ${team}.`,
      next: [
        privateInferenceStep(client, [groupOf(noun), 'list'], `List ${noun}s`),
      ],
    };
  }
  if (status === 403 || (isAPIError(err) && err.code === 'forbidden')) {
    return {
      reason: AGENT_REASON.PERMISSION_DENIED,
      ...deleteForbidden(noun, team),
    };
  }
  if (status !== undefined && status < 500) {
    return {
      reason: AGENT_REASON.API_ERROR,
      message: `Failed to delete ${noun} ${slug}.`,
      detail: [['Vercel API', String(status)]],
      data: { httpStatus: status },
    };
  }
  // The request may have reached the API, so the delete may have happened.
  return {
    reason: AGENT_REASON.UNKNOWN_OUTCOME,
    message: `Can't confirm whether ${noun} ${slug} was deleted.`,
    retryable: false,
    data: { remote: 'unknown' },
    next: [
      privateInferenceStep(
        client,
        [groupOf(noun), 'inspect', slug],
        'Check whether it still exists'
      ),
    ],
  };
}

/** Reports a failed delete. 4xx errors but 404 go through reportApiError. */
export function reportDeleteFailure(
  client: Client,
  json: boolean,
  err: unknown,
  noun: Noun,
  slug: string,
  team: string
): number {
  if (!isAPIError(err) || err.status === 404 || err.status >= 500) {
    return reportFailure(
      client,
      json,
      deleteFailure(client, err, noun, slug, team)
    );
  }
  return reportApiError(client, json, err, {
    action: `delete ${noun} ${slug}`,
    forbidden: deleteForbidden(noun, team),
  });
}

/** Reports a failed read of the target: a missing one, or an API error. */
export function reportReadFailure(
  client: Client,
  json: boolean,
  err: unknown,
  noun: Noun,
  slug: string,
  team: string
): number {
  return isAPIError(err) && err.status === 404
    ? reportFailure(client, json, deleteFailure(client, err, noun, slug, team))
    : reportApiError(client, json, err, {
        action: `read ${noun} ${slug}`,
        forbidden: readForbidden(team),
      });
}

/** The receipt and the list command, plus the slug on stdout for scripts. */
export function printDeleted(
  client: Client,
  slug: string,
  rows: Array<[string, string]>,
  list: NextStep
): void {
  output.stopSpinner();
  printAlignedLabel('Deleted', slug, { gutter: '✓' });
  for (const [label, value] of rows) {
    printAlignedLabel(label, value);
  }
  printSteps(client, [list]);
  if (!client.stdout.isTTY || client.nonInteractive) {
    client.stdout.write(`${slug}\n`);
  }
}
