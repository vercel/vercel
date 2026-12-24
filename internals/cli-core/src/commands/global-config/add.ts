import chalk from 'chalk';
import type { JSONObject } from '@vercel-internals/types';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { validateJsonOutput } from '../../util/output-format';
import {
  buildCommandWithGlobalFlags,
  exitWithNonInteractiveError,
  outputAgentError,
} from '../../util/agent-output';
import { getCommandName } from '../../util/pkg-name';
import output from '../../output-manager';
import { GlobalConfigAddTelemetryClient } from '../../util/telemetry/commands/global-config/add';
import { addSubcommand } from './command';
import { trackCreatedId } from '../../util/telemetry/created-id';

export default async function addCmd(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetry = new GlobalConfigAddTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      argv,
      getFlagsSpecification(addSubcommand.options)
    );
  } catch (error) {
    if (client.nonInteractive) {
      exitWithNonInteractiveError(client, error, 2, {
        variant: 'global-config',
      });
    }
    printError(error);
    return 2;
  }

  const { args, flags } = parsedArgs;
  const [slug] = args;

  telemetry.trackCliArgumentSlug(slug);
  telemetry.trackCliOptionItems(flags['--items']);
  telemetry.trackCliOptionFormat(flags['--format']);

  if (!slug) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: 'error',
          reason: 'missing_arguments',
          message:
            'Slug is required. Usage: `vercel global-config create <slug>`',
          next: [
            {
              command: buildCommandWithGlobalFlags(
                client.argv,
                'global-config create <slug>'
              ),
            },
          ],
        },
        2
      );
    }
    output.error(
      `Missing slug. Usage: ${chalk.cyan(getCommandName('global-config create <slug>'))}`
    );
    return 2;
  }

  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  let items: Record<string, unknown> | undefined;
  if (flags['--items']) {
    try {
      const parsed = JSON.parse(String(flags['--items'])) as unknown;
      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        output.error('`--items` must be a JSON object of key → value pairs.');
        return 2;
      }
      items = parsed as Record<string, unknown>;
    } catch {
      output.error('`--items` must be valid JSON.');
      return 1;
    }
  }

  let created: unknown;
  try {
    created = await client.fetch('/v1/global-config', {
      method: 'POST',
      body: (items ? { slug, items } : { slug }) as JSONObject,
    });
    trackCreatedId(
      client,
      'global-config',
      (created as { id?: string } | null)?.id
    );
  } catch (err: unknown) {
    exitWithNonInteractiveError(client, err, 1, { variant: 'global-config' });
    printError(err);
    return 1;
  }

  if (asJson) {
    client.stdout.write(`${JSON.stringify(created, null, 2)}\n`);
    return 0;
  }

  output.success(`Global Config ${chalk.bold(slug)} created.`);
  return 0;
}
