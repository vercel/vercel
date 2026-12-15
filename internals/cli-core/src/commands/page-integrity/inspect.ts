import type Client from '../../util/client';
import { buildCommandWithGlobalFlags } from '../../util/agent-output';
import output from '../../output-manager';
import { remoteText } from '../../util/output/remote-text';
import { findPageIntegrityResource } from '../../util/page-integrity/api';
import {
  formatConnectionDetail,
  formatHeaderDetail,
  formatScriptDetail,
  getReviewerIds,
  row,
} from '../../util/page-integrity/detail';
import { getReviewerLabels } from '../../util/page-integrity/reviewers';
import type { PageIntegrityResource } from '../../util/page-integrity/types';
import type { PageIntegrityResource as Collection } from '../../util/telemetry/commands/page-integrity';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { quoteShellArg } from '../../util/pagination';
import { collectionSubcommand } from './command';
import {
  kinds,
  pageIntegrityApiError,
  pageIntegrityResourceNotFound,
  parseResourceArgument,
  resolvePageIntegrityContext,
  singular,
  telemetryFor,
  type TypedNames,
} from './shared';

interface InspectFlags {
  '--project'?: string;
  '--json'?: boolean;
}

export default async function inspect(
  client: Client,
  json: boolean,
  collection: Collection,
  typed: TypedNames
): Promise<number> {
  const parsed = parseResourceArgument(client, json, collection, {
    spec: getFlagsSpecification(
      collectionSubcommand(collection, 'inspect').options
    ),
    help: `vercel page-integrity ${collection} inspect --help`,
  });
  if (typeof parsed === 'number') return parsed;
  const { id, flags } = parsed;
  const telemetry = telemetryFor(client, collection, typed);
  telemetry.trackCliSubcommandInspect(typed.action);
  telemetry.trackCliFlagJson(flags['--json']);
  telemetry.trackCliOptionProject(flags['--project']);
  return showResource(client, collection, id, flags);
}

async function showResource(
  client: Client,
  collection: Collection,
  id: string,
  flags: InspectFlags
): Promise<number> {
  const json = Boolean(flags['--json']);
  const noun = singular[collection];
  const failureMessage = `Couldn't inspect Page Integrity ${noun} ${remoteText(id)}.`;
  const context = await resolvePageIntegrityContext(client, {
    json,
    project: flags['--project'],
    helpCommand: `vercel page-integrity ${collection} inspect --help`,
    failureMessage,
    progress: `Finding ${noun} ${remoteText(id)}…`,
  });
  if (typeof context === 'number') return context;
  const {
    project: { target, displayName, org },
  } = context;

  let resource: PageIntegrityResource | null;
  try {
    resource = await findPageIntegrityResource(client, {
      ...target,
      kind: kinds[collection],
      id,
    });
  } catch (error) {
    return pageIntegrityApiError(client, json, failureMessage, error);
  }
  if (!resource) {
    return pageIntegrityResourceNotFound(client, json, {
      collection,
      id: remoteText(id),
      displayName,
    });
  }

  if (json) {
    client.stdout.write(`${JSON.stringify({ [noun]: resource })}\n`);
    return 0;
  }
  const reviewerLabel = await getReviewerLabels(
    client,
    org,
    getReviewerIds(resource)
  );
  const jsonCommand = buildCommandWithGlobalFlags(
    client.argv,
    `page-integrity ${collection} inspect ${quoteShellArg(id)} --json`,
    undefined,
    { preserveProject: true }
  );
  const lines =
    resource.kind === 'script'
      ? formatScriptDetail(client, resource, reviewerLabel, jsonCommand)
      : resource.kind === 'connectSrc'
        ? formatConnectionDetail(client, resource, reviewerLabel, jsonCommand)
        : formatHeaderDetail(client, resource, reviewerLabel);
  output.stopSpinner();
  output.print(`${row('Project', displayName)}\n`);
  client.stdout.write(`\n${lines.join('\n')}\n`);
  return 0;
}
