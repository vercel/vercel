import chalk from 'chalk';
import output from '../../output-manager';
import type Client from '../../util/client';
import { sanitizeForTerminal } from '../../util/connex/sanitize';
import { printError } from '../../util/error';
import { ProjectNotFound } from '../../util/errors-ts';
import formatDate from '../../util/format-date';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { parseArguments } from '../../util/get-args';
import { validateJsonOutput } from '../../util/output-format';
import table from '../../util/output/table';
import {
  getNextPageCommand,
  printNextPageCommand,
} from '../../util/pagination';
import { packageName } from '../../util/pkg-name';
import getProjectByNameOrId from '../../util/projects/get-project-by-id-or-name';
import { RequestsListTelemetryClient } from '../../util/telemetry/commands/connex/requests';
import { requestsListSubcommand } from './command';
import {
  CONNECTOR_REQUEST_STATUSES,
  CONNECTOR_REQUESTS_PATH,
  type ConnectorRequestCapabilities,
  type ConnectorRequestSummary,
  formatStatus,
  formatTarget,
  printRequestError,
  writeJson,
  selectRequestTeam,
} from './requests-shared';

interface ListConnectorRequestsResponse {
  drafts: ConnectorRequestSummary[];
  pagination?: { next?: string | null };
  capabilities?: ConnectorRequestCapabilities;
}

export async function requestsList(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetry = new RequestsListTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  let parsed;
  try {
    parsed = parseArguments(
      argv,
      getFlagsSpecification(requestsListSubcommand.options)
    );
  } catch (err) {
    printError(err);
    return 2;
  }
  const { args, flags } = parsed;
  telemetry.trackCliOptionStatus(flags['--status']);
  telemetry.trackCliFlagMine(flags['--mine']);
  telemetry.trackCliOptionProject(flags['--project']);
  telemetry.trackCliOptionNext(flags['--next']);
  telemetry.trackCliFlagJson(flags['--json']);

  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  if (args.length > 0) {
    output.error(
      `Unexpected argument ${chalk.bold(sanitizeForTerminal(args[0]))}. Usage: ${packageName} connect requests list [--status <STATUS>] [--mine] [--project <NAME_OR_ID>]`
    );
    return 2;
  }

  const status = flags['--status'];
  if (
    status !== undefined &&
    !(CONNECTOR_REQUEST_STATUSES as readonly string[]).includes(status)
  ) {
    output.error(
      `Invalid status ${chalk.bold(sanitizeForTerminal(status))}. Use one of: ${CONNECTOR_REQUEST_STATUSES.join(', ')}.`
    );
    return 2;
  }

  const projectFlag = flags['--project'];
  if (projectFlag !== undefined && projectFlag.trim() === '') {
    output.error(
      'Missing project name or ID for --project. Leave --project out to list every request.'
    );
    return 2;
  }

  try {
    await selectRequestTeam(
      client,
      'Select the team whose connector requests you want to list'
    );
  } catch (err) {
    printError(err, client);
    return 1;
  }

  const params = new URLSearchParams();
  if (projectFlag) {
    output.spinner('Looking up project…');
    let project;
    try {
      project = await getProjectByNameOrId(
        client,
        projectFlag,
        client.config.currentTeam
      );
    } catch (err) {
      printRequestError(err, client);
      return 1;
    }
    output.stopSpinner();
    if (project instanceof ProjectNotFound) {
      output.error(
        `Project ${chalk.bold(sanitizeForTerminal(projectFlag))} was not found. Check the name or ID and try again.`
      );
      return 1;
    }
    params.set('projectId', project.id);
  }
  if (status) params.set('status', status);
  if (flags['--mine']) params.set('mine', 'true');
  if (flags['--next']) params.set('cursor', flags['--next']);

  const query = params.toString();
  output.spinner('Fetching connector requests…');
  let response: ListConnectorRequestsResponse;
  try {
    response = await client.fetch<ListConnectorRequestsResponse>(
      `${CONNECTOR_REQUESTS_PATH}${query ? `?${query}` : ''}`
    );
  } catch (err) {
    printRequestError(err, client);
    return 1;
  }
  output.stopSpinner();

  const requests = response.drafts ?? [];
  const next = response.pagination?.next ?? null;

  if (asJson) {
    writeJson(client, {
      connectorRequests: requests.map(request => ({
        ...request,
        project: request.project ?? null,
      })),
      pagination: { next },
      capabilities: response.capabilities ?? null,
    });
    return 0;
  }

  if (requests.length === 0) {
    // A page can come back empty while later pages still have rows the
    // caller can read, so an empty page with a cursor isn't the end.
    if (next) {
      output.log('No connector requests you can read on this page.');
    } else if (status || flags['--mine'] || projectFlag) {
      output.log('No connector requests match the filters.');
    } else {
      output.log(
        `No connector requests found. Request one with \`${packageName} connect requests create\`.`
      );
    }
  } else {
    const headers = ['ID', 'Name', 'Status', 'Target', 'Created'];
    const rows = requests.map(request => [
      request.id,
      sanitizeForTerminal(request.name) || chalk.gray('–'),
      formatStatus(request.status),
      formatTarget(request.project),
      formatDate(request.createdAt),
    ]);
    output.print(
      `${table([headers.map(h => chalk.bold(chalk.cyan(h))), ...rows], {
        hsep: 4,
      })}\n`
    );
  }

  if (next) {
    output.print('\n');
    printNextPageCommand(getNextPageCommand(client.argv, next));
  }
  return 0;
}
