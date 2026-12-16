import chalk from 'chalk';
import ms from 'ms';
import plural from 'pluralize';
import type Client from '../../../util/client';
import { parseArguments } from '../../../util/get-args';
import { getFlagsSpecification } from '../../../util/get-flags-specification';
import { printError } from '../../../util/error';
import { getCommandNamePlain } from '../../../util/pkg-name';
import { printAlignedLabel } from '../../../util/output/print-aligned-label';
import { ciDisplayText } from '../../../util/ci/output';
import { AGENT_STATUS } from '../../../util/agent-output-constants';
import { listCiEnvVars, type CiEnvVar } from '../../../util/ci/api';
import { CiEnvListTelemetryClient } from '../../../util/telemetry/commands/ci/env';
import output from '../../../output-manager';
import { envListSubcommand } from '../command';
import { invalidCiArguments } from '../errors';
import { formatCiTable } from '../render';
import {
  ciEnvCommand,
  formatCiEnvType,
  handleCiEnvApiError,
  resolveCiEnvTarget,
} from './shared';

const ACTION = 'list Vercel CI environment variables';
const HEADERS = ['Name', 'Type', 'Updated'];

export default async function list(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetry = new CiEnvListTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      argv,
      getFlagsSpecification(envListSubcommand.options)
    );
  } catch (error) {
    printError(error, client);
    return 2;
  }
  const { args, flags } = parsedArgs;

  telemetry.trackCliOptionRemote(flags['--remote']);
  telemetry.trackCliFlagJson(flags['--json']);

  if (args.length > 0) {
    return invalidCiArguments(
      client,
      `\`${getCommandNamePlain('ci env list')}\` doesn't take arguments. Run it inside the repository to list its variables.`
    );
  }

  const asJson = Boolean(flags['--json']) || client.nonInteractive;

  const target = await resolveCiEnvTarget(client, {
    remote: flags['--remote'],
    asJson,
    action: ACTION,
  });
  if (typeof target === 'number') {
    return target;
  }

  if (!asJson) {
    output.spinner('Fetching Vercel CI environment variables…');
  }
  let variables: CiEnvVar[];
  try {
    variables = await listCiEnvVars(client, target.repo, target.accountId);
  } catch (err) {
    output.stopSpinner();
    return handleCiEnvApiError(client, err, {
      action: ACTION,
      target,
      write: false,
    });
  }
  output.stopSpinner();
  variables.sort((a, b) => a.key.localeCompare(b.key));

  if (asJson) {
    const payload = { variables, pagination: { next: null } };
    const document = client.nonInteractive
      ? {
          status: AGENT_STATUS.OK,
          ...payload,
          message: variables.length
            ? `Found ${plural('Vercel CI environment variable', variables.length, true)}.`
            : 'No Vercel CI environment variables found.',
        }
      : payload;
    client.stdout.write(`${JSON.stringify(document, null, 2)}\n`);
    return 0;
  }

  if (variables.length === 0) {
    output.print(
      `  No Vercel CI environment variables for ${target.repoName}.\n\n  Add one:\n    ${ciEnvCommand(client, ['add', '<NAME>', ...target.remoteArgs])}\n`
    );
    // A script reading stdout still gets the header of an empty table.
    if (!client.stdout.isTTY) {
      client.stdout.write(`${HEADERS.join('\t')}\n`);
    }
    return 0;
  }

  printAlignedLabel('Repository', target.repoName);
  output.print('\n');
  client.stdout.write(`${formatVariables(variables, client.stdout.isTTY)}\n`);
  return 0;
}

/** Aligned with relative times on a terminal; tab-separated with ISO times otherwise. */
function formatVariables(variables: CiEnvVar[], isTTY: boolean): string {
  if (!isTTY) {
    return [
      HEADERS,
      ...variables.map(variable => [
        ciDisplayText(variable.key),
        formatCiEnvType(variable.visibility),
        new Date(variable.updatedAt).toISOString(),
      ]),
    ]
      .map(row => row.join('\t'))
      .join('\n');
  }
  const now = Date.now();
  return formatCiTable(
    HEADERS,
    variables.map(variable => [
      ciDisplayText(variable.key),
      formatCiEnvType(variable.visibility),
      chalk.gray(ms(Math.max(now - variable.updatedAt, 0))),
    ])
  );
}
