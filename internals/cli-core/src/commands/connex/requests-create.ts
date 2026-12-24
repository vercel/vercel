import chalk from 'chalk';
import output from '../../output-manager';
import type Client from '../../util/client';
import { normalizeRepeatableStringFilters } from '../../util/command-validation';
import { sanitizeForTerminal } from '../../util/connex/sanitize';
import { printError } from '../../util/error';
import { ProjectNotFound } from '../../util/errors-ts';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { parseArguments } from '../../util/get-args';
import { validateJsonOutput } from '../../util/output-format';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { packageName } from '../../util/pkg-name';
import getProjectByNameOrId from '../../util/projects/get-project-by-id-or-name';
import { RequestsCreateTelemetryClient } from '../../util/telemetry/commands/connex/requests';
import { resolveRequestedEnvironments } from './attach';
import { requestsCreateSubcommand } from './command';
import { resolveDataFlag, SECRET_KEY_PATTERN } from './create';
import {
  CONNECTOR_REQUESTS_PATH,
  type ConnectorRequestMutationResponse,
  formatStatus,
  formatTarget,
  inspectCommand,
  printRequestError,
  writeJson,
  readDirectoryLink,
  SAFE_LINK_ID,
  selectRequestTeam,
} from './requests-shared';

const MAX_NAME_LENGTH = 100;
const MAX_REASON_LENGTH = 500;

const USAGE = `${packageName} connect requests create --name <NAME> --data <JSON|@FILE|@-> [--project <NAME_OR_ID> | --no-project]`;

export async function requestsCreate(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetry = new RequestsCreateTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  let parsed;
  try {
    parsed = parseArguments(
      argv,
      getFlagsSpecification(requestsCreateSubcommand.options)
    );
  } catch (err) {
    printError(err);
    return 2;
  }
  const { args, flags } = parsed;
  telemetry.trackCliOptionName(flags['--name']);
  telemetry.trackCliOptionData(flags['--data']);
  telemetry.trackCliFlagNoProject(flags['--no-project']);
  telemetry.trackCliOptionReason(flags['--reason']);
  telemetry.trackCliOptionProject(flags['--project']);
  telemetry.trackCliOptionEnvironment(flags['--environment']);
  telemetry.trackCliOptionGitBranch(flags['--git-branch']);
  telemetry.trackCliFlagJson(flags['--json']);

  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }

  if (args.length > 0) {
    output.error(
      `Unexpected argument ${chalk.bold(sanitizeForTerminal(args[0]))}. Pass the name with --name. Usage: ${USAGE}`
    );
    return 2;
  }

  const name = flags['--name']?.trim();
  if (!name) {
    output.error(`Missing connector name. Usage: ${USAGE}`);
    return 2;
  }
  if (name.length > MAX_NAME_LENGTH) {
    output.error(
      `The name is too long. Use at most ${MAX_NAME_LENGTH} characters.`
    );
    return 2;
  }

  const reason = flags['--reason']?.trim() || undefined;
  if (reason && reason.length > MAX_REASON_LENGTH) {
    output.error(
      `The reason is too long. Use at most ${MAX_REASON_LENGTH} characters.`
    );
    return 2;
  }

  const dataFlag = flags['--data'];
  if (dataFlag === undefined || dataFlag.trim() === '') {
    output.error(
      `Missing manifest. Pass it with --data as JSON, \`@<path>\` for a file, or \`@-\` for stdin. Usage: ${USAGE}`
    );
    return 2;
  }

  const projectFlag = flags['--project'];
  const noProject = flags['--no-project'] === true;
  if (projectFlag !== undefined && projectFlag.trim() === '') {
    output.error(
      'Missing project name or ID for --project. Pass --no-project for a team-level request.'
    );
    return 2;
  }
  if (projectFlag && noProject) {
    output.error('--project and --no-project cannot be combined.');
    return 2;
  }
  const environments = normalizeRepeatableStringFilters(flags['--environment']);
  const branch = flags['--git-branch']?.trim() || undefined;
  if (noProject && (environments.length > 0 || branch)) {
    output.error(
      `${branch ? '--git-branch' : '--environment'} cannot be combined with --no-project. Team-level requests have no environments.`
    );
    return 2;
  }
  if (
    branch &&
    environments.length > 0 &&
    !(environments.length === 1 && environments[0] === 'preview')
  ) {
    output.error(
      '--git-branch only applies to preview. Pass --environment preview, or leave --environment out.'
    );
    return 2;
  }

  let manifestText: string;
  try {
    manifestText = await resolveDataFlag(dataFlag, client);
  } catch (err) {
    output.error((err as Error).message);
    return 1;
  }
  let manifest: unknown;
  try {
    manifest = JSON.parse(manifestText);
  } catch {
    output.error(
      'Invalid JSON for --data. Expected a Connect manifest object.'
    );
    return 2;
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    output.error('The --data value must be a JSON object.');
    return 2;
  }
  if (!dataFlag.startsWith('@')) {
    warnInlineCredential(manifest);
  }

  // Resolve the target before the team, so the linked project's team is used.
  let target: { id: string; name: string } | undefined;
  if (projectFlag) {
    try {
      await selectRequestTeam(
        client,
        'Select the team to request a connector in'
      );
    } catch (err) {
      printError(err, client);
      return 1;
    }
    output.spinner('Looking up project…');
    let found;
    try {
      found = await getProjectByNameOrId(
        client,
        projectFlag,
        client.config.currentTeam
      );
    } catch (err) {
      printRequestError(err, client);
      return 1;
    }
    output.stopSpinner();
    if (found instanceof ProjectNotFound) {
      output.error(
        `Project ${chalk.bold(sanitizeForTerminal(projectFlag))} was not found. Check the name or ID and try again.`
      );
      return 1;
    }
    target = { id: found.id, name: found.name };
  } else if (!noProject) {
    // Read this directory's link file only. `getLinkedProject` detects
    // services, which can load builders from the checkout.
    let link;
    try {
      link = await readDirectoryLink(client);
    } catch (err) {
      printError(err, client);
      return 1;
    }
    if (!link) {
      output.error(
        'No project is linked in this directory. Pass --project <NAME_OR_ID> to request a connector for a project, or --no-project for a team-level request.'
      );
      return 2;
    }
    if (!SAFE_LINK_ID.test(link.orgId) || !SAFE_LINK_ID.test(link.projectId)) {
      output.error(
        'The project link in .vercel is not valid. Run `vercel link` again, or pass --project <NAME_OR_ID>.'
      );
      return 1;
    }
    if (!link.orgId.startsWith('team_')) {
      output.error('Connect requires a team. Link a project owned by a team.');
      return 1;
    }
    // Choose the team the same way every request command does, so an
    // explicit scope wins; then refuse a link from another team instead of
    // following it there.
    try {
      await selectRequestTeam(
        client,
        'Select the team to request a connector in'
      );
    } catch (err) {
      printError(err, client);
      return 1;
    }
    if (client.config.currentTeam !== link.orgId) {
      output.error(
        'The linked project belongs to a different team than the one selected. Pass --project <NAME_OR_ID>, or run the command in a directory linked to a project in that team.'
      );
      return 1;
    }
    output.spinner('Looking up project…');
    let found;
    try {
      found = await getProjectByNameOrId(client, link.projectId, link.orgId);
    } catch (err) {
      printRequestError(err, client);
      return 1;
    }
    output.stopSpinner();
    if (found instanceof ProjectNotFound) {
      output.error(
        'The linked project was not found. Run `vercel link` again, or pass --project <NAME_OR_ID>.'
      );
      return 1;
    }
    target = { id: found.id, name: found.name };
  } else {
    try {
      await selectRequestTeam(
        client,
        'Select the team to request a connector in'
      );
    } catch (err) {
      printError(err, client);
      return 1;
    }
  }

  let project:
    | { id: string; environments: string[]; branch?: string }
    | undefined;
  const projectName = target?.name;
  if (target) {
    let resolved: string[] | undefined;
    if (branch && environments.length === 0) {
      resolved = ['preview'];
    } else {
      try {
        resolved = await resolveRequestedEnvironments(
          client,
          target.id,
          sanitizeForTerminal(target.name),
          environments
        );
      } catch (err) {
        printRequestError(err, client);
        return 1;
      }
    }
    if (!resolved) return 2;
    project = {
      id: target.id,
      environments: resolved,
      ...(branch && { branch }),
    };
  }

  output.spinner('Submitting connector request…');
  let response: ConnectorRequestMutationResponse;
  try {
    response = await client.fetch<ConnectorRequestMutationResponse>(
      CONNECTOR_REQUESTS_PATH,
      {
        method: 'POST',
        // Never repeat a submit that may have landed: it would create a
        // second request.
        retry: { retries: 0 },
        body: {
          name,
          configuration: JSON.stringify(manifest),
          ...(reason && { reason }),
          ...(project && { project }),
        },
      }
    );
  } catch (err) {
    printRequestError(err, client);
    return 1;
  }
  output.stopSpinner();

  const request = response.draft;
  if (formatResult.jsonOutput) {
    writeJson(client, {
      connectorRequest: { ...request, project: request.project ?? null },
      outcome: 'created',
      next: [
        {
          command: inspectCommand(request.id),
          argv: [packageName, 'connect', 'requests', 'inspect', request.id],
        },
      ],
    });
    return 0;
  }

  output.success(
    `Requested connector ${chalk.bold(sanitizeForTerminal(request.name))}`
  );
  printAlignedLabel('ID', request.id);
  printAlignedLabel('Status', formatStatus(request.status));
  printAlignedLabel(
    'Target',
    formatTarget(request.project && { ...request.project, name: projectName })
  );
  output.print('\n');
  output.log('A reviewer on your team can approve it.');
  output.print(`  Next step:\n    ${chalk.cyan(inspectCommand(request.id))}\n`);
  return 0;
}

/**
 * Warns when an inline manifest holds a credential-looking value, since
 * option values leak into shell history and process listings. Secrets sit
 * deep in a create request (`create.body.data.clientSecret`), so this looks
 * at every level.
 */
function warnInlineCredential(value: unknown): void {
  const key = findCredentialKey(value);
  if (key) {
    output.warning(
      `--data was passed inline and appears to contain a credential ("${sanitizeForTerminal(key)}"). Inline option values leak into shell history and process listings. Pass \`--data @<path>\` to read it from a file or \`--data @-\` to read it from stdin.`
    );
  }
}

function findCredentialKey(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  for (const [key, child] of Object.entries(value)) {
    if (
      SECRET_KEY_PATTERN.test(key) &&
      typeof child === 'string' &&
      child.length > 0
    ) {
      return key;
    }
    const nested = findCredentialKey(child);
    if (nested) return nested;
  }
  return undefined;
}
