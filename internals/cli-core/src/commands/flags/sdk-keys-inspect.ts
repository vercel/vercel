import chalk from 'chalk';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { isAPIError } from '../../util/errors-ts';
import { printError } from '../../util/error';
import { getCommandName } from '../../util/pkg-name';
import { countFlagEvaluations } from '../../util/flags/flag-evaluations';
import formatDate from '../../util/format-date';
import { resolveTimeRange } from '../../util/time-utils';
import output from '../../output-manager';
import { FlagsSdkKeysInspectTelemetryClient } from '../../util/telemetry/commands/flags/sdk-keys';
import { formatProject } from '../../util/projects/format-project';
import { outputError } from '../../util/command-validation';
import {
  FORBIDDEN_MESSAGE,
  handleCommandError,
  PERSONAL_ACCOUNT_MESSAGE,
  sanitizeGroupValue,
} from './evaluations';
import { sdkKeysInspectSubcommand } from './command';
import { resolveSdkKeyHash, sdkKeyNotFoundMessage } from './sdk-keys-common';
import { getLinkedFlagsProject, getProjectNameFromFlags } from './project';

const DEFAULT_SINCE = '3d';
// Longer than the revoke check, because this is the only thing the command does.
const EVALUATIONS_TIMEOUT_MS = 30_000;
const REPORTING_NOTE =
  'SDKs older than @vercel/flags-core 1.6.0 do not report evaluations, and evaluations authenticated with OIDC have no key, so zero does not prove the key is unused.';

function describeFailure(error: unknown): string {
  const prefix = 'Could not count evaluations for this key.';
  if (isAPIError(error) && error.status === 403) {
    return `${prefix} ${FORBIDDEN_MESSAGE}`;
  }
  if (
    error instanceof Error &&
    (error.name === 'TimeoutError' || error.name === 'AbortError')
  ) {
    return `${prefix} The metrics query timed out. Try again, or use a shorter --since.`;
  }
  return `${prefix} Try again to check whether it is still in use.`;
}

export default async function sdkKeysInspect(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetryClient = new FlagsSdkKeysInspectTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(
    sdkKeysInspectSubcommand.options
  );
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const { args, flags } = parsedArgs;
  const jsonOutput = flags['--json'] ?? false;
  const since = flags['--since'] ?? DEFAULT_SINCE;
  const until = flags['--until'];
  const projectName = getProjectNameFromFlags(flags);

  telemetryClient.trackCliArgumentKey(args[0]);
  telemetryClient.trackCliOptionProject(projectName);
  telemetryClient.trackCliOptionSince(flags['--since']);
  telemetryClient.trackCliOptionUntil(until);
  telemetryClient.trackCliFlagJson(jsonOutput);

  let startTime: Date;
  let endTime: Date;
  try {
    ({ startTime, endTime } = resolveTimeRange(since, until));
    if (startTime.getTime() >= endTime.getTime()) {
      throw new Error('The start time must be before the end time.');
    }
  } catch (err) {
    return outputError(
      client,
      jsonOutput,
      'INVALID_TIME',
      err instanceof Error ? err.message : String(err)
    );
  }

  let link: Awaited<ReturnType<typeof getLinkedFlagsProject>>;
  try {
    link = await getLinkedFlagsProject(client, projectName, {
      projectNotFoundHandling: jsonOutput ? 'return' : 'report',
    });
  } catch (err) {
    return handleCommandError(client, err, jsonOutput);
  }
  if (link.status === 'error') {
    return jsonOutput
      ? outputError(
          client,
          true,
          'PROJECT_RESOLUTION_FAILED',
          'Unable to resolve the requested Vercel project.'
        )
      : link.exitCode;
  }
  if (link.status === 'not_linked') {
    return outputError(
      client,
      jsonOutput,
      projectName ? 'PROJECT_NOT_FOUND' : 'NOT_LINKED',
      projectName
        ? `Project "${projectName}" was not found in the current scope.`
        : `Your codebase isn't linked to a project on Vercel. Pass --project <name>, or run ${getCommandName('link')} to link it.`
    );
  }
  // `/metrics/v1` requires a `teamId`, which personal accounts do not have.
  if (link.org.type !== 'team') {
    return outputError(
      client,
      jsonOutput,
      'MISSING_SCOPE',
      PERSONAL_ACCOUNT_MESSAGE
    );
  }

  client.config.currentTeam = link.org.id;

  const { project, org } = link;

  try {
    const resolved = await resolveSdkKeyHash(client, project.id, args[0], {
      subcommand: 'inspect',
      action: 'inspect',
    });
    if ('exitCode' in resolved) {
      return resolved.exitCode;
    }
    const key = resolved.keys.find(
      candidate => candidate.hashKey === resolved.hashKey
    );
    if (!key) {
      return outputError(
        client,
        jsonOutput,
        'SDK_KEY_NOT_FOUND',
        sdkKeyNotFoundMessage(resolved.hashKey)
      );
    }

    output.spinner('Counting evaluations...');
    let failure: unknown;
    const evaluations = await countFlagEvaluations(client, {
      ownerId: org.id,
      projectId: project.id,
      sdkKeyId: key.hashKey,
      startTime,
      endTime,
      timeoutMs: EVALUATIONS_TIMEOUT_MS,
      onError: error => {
        failure = error;
      },
    });
    output.stopSpinner();

    if (jsonOutput) {
      client.stdout.write(
        `${JSON.stringify(
          {
            sdkKey: {
              hashKey: key.hashKey,
              type: key.type,
              environment: key.environment,
              label: key.label ?? null,
              partialKeyValue: key.partialKeyValue ?? null,
              createdAt: key.createdAt,
              updatedAt: key.updatedAt,
            },
            evaluations: {
              // `null` means the query failed, which is not the same as zero.
              total: evaluations,
              since: startTime.toISOString(),
              until: endTime.toISOString(),
              note: evaluations === null ? null : REPORTING_NOTE,
            },
          },
          null,
          2
        )}\n`
      );
      return 0;
    }

    const dim = (label: string) => chalk.dim(`${label}:`.padEnd(15));
    output.print('\n');
    output.log(
      `SDK key ${chalk.bold(key.hashKey)} for ${formatProject(org.slug, project.name)}\n`
    );
    output.print(`  ${dim('Type')}${key.type}\n`);
    output.print(`  ${dim('Environment')}${key.environment}\n`);
    if (key.label) {
      output.print(`  ${dim('Label')}${sanitizeGroupValue(key.label)}\n`);
    }
    if (key.partialKeyValue) {
      output.print(`  ${dim('Key')}${key.partialKeyValue}\n`);
    }
    output.print(`  ${dim('Created')}${formatDate(key.createdAt)}\n`);

    const period = `from ${formatDate(startTime.getTime())} to ${formatDate(endTime.getTime())}`;
    if (evaluations === null) {
      output.print('\n');
      output.warning(describeFailure(failure));
    } else {
      output.print(
        `  ${dim('Evaluations')}${chalk.bold(evaluations.toLocaleString())} ${period}\n`
      );
      output.print('\n');
      output.log(REPORTING_NOTE);
    }
  } catch (err) {
    output.stopSpinner();
    return handleCommandError(client, err, jsonOutput);
  }

  return 0;
}
