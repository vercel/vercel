import { writeJsonResult } from '../../util/json-output';
import output from '../../output-manager';
import { isGuidanceEnabled } from '../../util/guidance/is-enabled';
import { createCommand, nextCommand } from './next-steps';
import { describeParent } from './target';
import { endpointPath, privateLinkFetch, type Endpoint } from './endpoints';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { printNextPageCommand } from '../../util/pagination';
import { PrivateLinkError, printNextSteps, type Action } from './shared';
import { encodeCursor } from './cursor';
import { formatEndpointList } from './format';

export default async function list({
  client,
  target,
  flags,
  settings,
  mode,
}: Action) {
  const scope = JSON.stringify([
    'privatelink:list:v1',
    target.teamId,
    target.scope,
    target.id,
    'createdAt:desc',
    'endpointId:asc',
  ]);

  if (settings.cursor && settings.cursor.scope !== scope) {
    throw new PrivateLinkError(
      '--next belongs to a different command, team, parent, or ordering.'
    );
  }

  const endpoints = (
    await privateLinkFetch<Endpoint[]>(client, endpointPath(target))
  ).sort((a, b) => {
    if (a.createdAt !== b.createdAt) {
      return b.createdAt - a.createdAt;
    }

    if (a.endpointId < b.endpointId) {
      return -1;
    }

    if (a.endpointId > b.endpointId) {
      return 1;
    }

    return 0;
  });
  const cursor = settings.cursor;
  let remaining = endpoints;

  if (cursor) {
    remaining = endpoints.filter(
      endpoint =>
        endpoint.createdAt < cursor.createdAt ||
        (endpoint.createdAt === cursor.createdAt &&
          endpoint.endpointId > cursor.endpointId)
    );
  }

  const page = remaining.slice(0, settings.limit);
  let next: string | null = null;

  if (remaining.length > page.length) {
    const last = page[page.length - 1];

    next = encodeCursor({
      scope,
      createdAt: last.createdAt,
      endpointId: last.endpointId,
    });
  }

  const warnings = [];

  if (flags['--limit'] !== undefined && flags['--limit'] > settings.limit) {
    warnings.push({
      reason: AGENT_REASON.LIMIT_CLAMPED,
      message: `Requested --limit of ${flags['--limit']} exceeds the maximum of ${settings.limit}. Returning at most ${settings.limit} endpoints.`,
    });
  }

  if (mode.json) {
    return writeJsonResult(client, {
      endpoints: page,
      pagination: { next },
      ...(warnings.length ? { warnings } : {}),
    });
  }

  if (page.length || !mode.stdoutIsTTY) {
    client.stdout.write(`${formatEndpointList(page, mode)}\n`);
  }

  for (const warning of warnings) {
    output.warning(warning.message);
  }

  if (!page.length) {
    output.print(
      `No PrivateLink endpoints ${target.scope === 'project' ? 'in' : 'on'} ${await describeParent(client, target)}.\n`
    );

    if (!settings.cursor && isGuidanceEnabled(client, undefined, true)) {
      printNextSteps([createCommand(target)], 'Create the first endpoint');
    }
  }

  if (next) {
    output.print('\n');
    printNextPageCommand(
      nextCommand(target, 'list', [
        '--limit',
        String(settings.limit),
        '--next',
        next,
      ]).command
    );
  }

  return 0;
}
