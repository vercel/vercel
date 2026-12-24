import chalk from 'chalk';
import output from '../../output-manager';
import type Client from '../../util/client';
import { sanitizeForTerminal } from '../../util/connex/sanitize';
import { printError } from '../../util/error';
import formatDate from '../../util/format-date';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { parseArguments } from '../../util/get-args';
import { validateJsonOutput } from '../../util/output-format';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { packageName } from '../../util/pkg-name';
import { RequestsInspectTelemetryClient } from '../../util/telemetry/commands/connex/requests';
import { requestsInspectSubcommand } from './command';
import {
  type ConnectorRequestDetailResponse,
  connectorRequestPath,
  describeManifest,
  formatStatus,
  formatTarget,
  isConnectorRequestId,
  normalizeRequestId,
  printInvalidRequestId,
  printRequestError,
  writeJson,
  selectRequestTeam,
} from './requests-shared';

export async function requestsInspect(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetry = new RequestsInspectTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  let parsed;
  try {
    parsed = parseArguments(
      argv,
      getFlagsSpecification(requestsInspectSubcommand.options)
    );
  } catch (err) {
    printError(err);
    return 2;
  }
  const { args, flags } = parsed;
  telemetry.trackCliArgumentRequest(args[0]);
  telemetry.trackCliFlagJson(flags['--json']);

  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }

  const id = args[0];
  if (!id || args.length > 1) {
    output.error(
      `${id ? 'Too many arguments' : 'Missing request ID'}. Usage: ${packageName} connect requests inspect <request>`
    );
    return 2;
  }
  if (!isConnectorRequestId(id)) {
    printInvalidRequestId(id);
    return 2;
  }
  const requestId = normalizeRequestId(id);

  try {
    await selectRequestTeam(client, 'Select the team that owns this request');
  } catch (err) {
    printError(err, client);
    return 1;
  }

  output.spinner('Fetching connector request…');
  let response: ConnectorRequestDetailResponse;
  try {
    response = await client.fetch<ConnectorRequestDetailResponse>(
      connectorRequestPath(requestId)
    );
  } catch (err) {
    printRequestError(err, client);
    return 1;
  }
  output.stopSpinner();

  const { draft: request, capabilities } = response;

  if (formatResult.jsonOutput) {
    writeJson(client, {
      connectorRequest: { ...request, project: request.project ?? null },
      capabilities,
    });
    return 0;
  }

  output.log(
    `Connector request ${chalk.bold(sanitizeForTerminal(request.name))}:`
  );
  output.print('\n');
  printAlignedLabel('ID', request.id);
  printAlignedLabel('Status', formatStatus(request.status));
  printAlignedLabel('Target', formatTarget(request.project));
  const manifest = describeManifest(request.configuration);
  if (manifest?.createPath) {
    printAlignedLabel('Creates with', sanitizeForTerminal(manifest.createPath));
  } else if (manifest?.type) {
    printAlignedLabel('Manifest', sanitizeForTerminal(manifest.type));
  }
  if (request.secretPaths && request.secretPaths.length > 0) {
    printAlignedLabel(
      'Secrets',
      `${request.secretPaths.length} stored ${chalk.gray('(write-only)')}`
    );
  }
  if (request.reason) {
    printAlignedLabel('Reason', sanitizeForTerminal(request.reason));
  }
  printAlignedLabel(
    'Requested',
    `${formatDate(request.createdAt)} ${chalk.gray(`by ${sanitizeForTerminal(request.createdBy)}`)}`
  );
  if (request.updatedAt && request.updatedBy) {
    printAlignedLabel(
      'Updated',
      `${formatDate(request.updatedAt)} ${chalk.gray(`by ${sanitizeForTerminal(request.updatedBy)}`)}`
    );
  }
  if (request.reviewedAt && request.reviewedBy) {
    printAlignedLabel(
      'Reviewed',
      `${formatDate(request.reviewedAt)} ${chalk.gray(`by ${sanitizeForTerminal(request.reviewedBy)}`)}`
    );
  }
  if (request.reviewReason) {
    printAlignedLabel('Review note', sanitizeForTerminal(request.reviewReason));
  }
  if (request.withdrawnAt) {
    printAlignedLabel('Withdrawn', formatDate(request.withdrawnAt));
  }
  if (request.connectorId) {
    printAlignedLabel('Connector', request.connectorId);
  }
  printAlignedLabel('Revision', chalk.gray(request.revision));

  const next: string[] = [];
  // Approval is only offered for pending requests; `review` also covers
  // revoking an approval, which is a rejection.
  if (capabilities.review && request.status === 'pending') {
    next.push(`${packageName} connect requests approve ${request.id}`);
  }
  if (capabilities.review) {
    next.push(`${packageName} connect requests reject ${request.id}`);
  }
  if (capabilities.withdraw) {
    next.push(`${packageName} connect requests withdraw ${request.id}`);
  }
  if (request.connectorId) {
    next.push(`${packageName} connect open ${request.connectorId}`);
  }
  if (next.length > 0) {
    output.print('\n');
    output.print(`  ${next.length === 1 ? 'Next step' : 'Next steps'}:\n`);
    for (const command of next) {
      output.print(`    ${chalk.cyan(command)}\n`);
    }
  }
  return 0;
}
