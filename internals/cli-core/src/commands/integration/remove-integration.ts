import chalk from 'chalk';
import output from '../../output-manager';
import type Client from '../../util/client';
import { isAPIError } from '../../util/errors-ts';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import getScope from '../../util/get-scope';
import { printError } from '../../util/error';
import { validateJsonOutput } from '../../util/output-format';
import { getFirstConfiguration } from '../../util/integration/fetch-marketplace-integrations';
import type { Resource } from '../../util/integration-resource/types';
import { packageName } from '../../util/pkg-name';
import { removeIntegration } from '../../util/integration/remove-integration';
import { removeSubcommand } from './command';
import { IntegrationRemoveTelemetryClient } from '../../util/telemetry/commands/integration/remove';
import {
  buildCommandWithGlobalFlags,
  outputAgentError,
  shouldEmitNonInteractiveCommandError,
} from '../../util/agent-output';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { quoteArg } from '../../util/flags/quote-arg';
import { requireApproval } from '../../util/approval';
import type { ApprovalFlags } from '../../util/approval/types';
import { withWarnings } from '../../util/renamed-option';
import { isLiteralSelector } from '../../util/integration/format-help-selector';

export async function remove(client: Client, argv: string[]) {
  const telemetry = new IntegrationRemoveTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArguments = null;
  const flagsSpecification = getFlagsSpecification(removeSubcommand.options);

  try {
    parsedArguments = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }

  const formatResult = validateJsonOutput(parsedArguments.flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  const flags: ApprovalFlags = parsedArguments.flags;

  telemetry.trackCliOptionConfirmName(parsedArguments.flags['--confirm-name']);
  telemetry.trackCliFlagYes(flags['--yes']);
  telemetry.trackCliOptionFormat(parsedArguments.flags['--format']);

  // A `--json` run never prompts. Agents get `confirmation_required` below.
  if (
    asJson &&
    !flags['--yes'] &&
    !flags['--confirm-name'] &&
    !client.isAgent
  ) {
    output.error('--json requires --confirm-name to skip confirmation prompts');
    return 2;
  }

  // A run that stops for approval reaches the lookups below too, so finding a
  // repository link in an untrusted checkout must not start a `git` process
  // from it (on Windows, a checkout's git.exe).
  client.filesystemOnlyRepoDiscovery = true;
  const { team } = await getScope(client);
  if (!team) {
    output.error('Team not found.');
    return 1;
  }
  client.config.currentTeam = team.id;

  const isMissingIntegrationSlug = parsedArguments.args.length < 1;
  if (isMissingIntegrationSlug) {
    const message =
      'You must specify an integration. See `--help` for details.';
    outputAgentError(
      client,
      {
        status: 'error',
        reason: AGENT_REASON.MISSING_ARGUMENTS,
        message,
        hint: `Put global options (\`--cwd\`, \`--non-interactive\`, etc.) first, then \`integration remove <slug>\`. Replace \`<slug>\` with your integration.`,
        next: [
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              'integration installations',
              packageName,
              { prependGlobalFlags: true }
            ),
            when: 'List integration slugs for this team',
          },
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              'integration remove <slug>',
              packageName,
              { prependGlobalFlags: true }
            ),
            when: 'Substitute your integration slug for <slug> (angle brackets are not part of the command)',
          },
        ],
      },
      2
    );
    output.error(message);
    return 2;
  }

  const hasTooManyArguments = parsedArguments.args.length > 1;
  if (hasTooManyArguments) {
    const message = 'Cannot specify more than one integration at a time.';
    outputAgentError(
      client,
      {
        status: 'error',
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message,
        hint: `Use one slug only: \`${packageName} [global options] integration remove <slug>\`. Global options belong before \`integration\`.`,
        next: [
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              'integration remove <slug>',
              packageName,
              { prependGlobalFlags: true }
            ),
            when: 'Single slug in place of <slug>; keep one integration remove invocation',
          },
        ],
      },
      2
    );
    output.error(message);
    return 2;
  }

  const integrationName = parsedArguments.args[0];

  output.spinner('Retrieving integration…', 500);
  const integrationConfiguration = await getFirstConfiguration(
    client,
    integrationName
  );
  output.stopSpinner();

  if (!integrationConfiguration) {
    output.error(`No integration ${chalk.bold(integrationName)} found.`);
    telemetry.trackCliArgumentIntegration(integrationName, false);
    return 1;
  }
  telemetry.trackCliArgumentIntegration(integrationName, true);

  const { slug } = integrationConfiguration;
  const approval = await requireApproval(
    client,
    removeSubcommand.consequence,
    {
      kind: 'remove',
      noun: 'integration',
      identifier: 'slug',
      target: slug,
      team: team.slug,
      effects: [
        `Removes integration ${slug} from team ${team.slug}.`,
        'Its access to the team ends.',
      ],
    },
    flags,
    {
      // What people and scripts got before: an error with exit 1 and no JSON
      // without a terminal, and exit 0 when they answer no.
      legacy: { stopExitCode: 1, stopStatus: false, declineExitCode: 0 },
    }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  try {
    output.spinner('Removing integration…', 1000);
    await removeIntegration(client, integrationConfiguration);
  } catch (error) {
    if (
      isAPIError(error) &&
      error.status === 403 &&
      error.serverMessage.includes('resources')
    ) {
      let resources: Resource[] = [];
      try {
        const searchParams = new URLSearchParams();
        searchParams.set('teamId', team.id);
        searchParams.set(
          'integrationConfigurationId',
          integrationConfiguration.id
        );
        searchParams.set('skip-metadata', 'true');
        const { stores } = await client.fetch<{ stores: Resource[] }>(
          `/v1/storage/stores?${searchParams}`,
          { json: true }
        );
        resources = stores;
      } catch {
        // Ignore errors fetching resources; the actionable guidance below is still useful.
      }

      const emitStructuredHasResources =
        asJson || shouldEmitNonInteractiveCommandError(client);

      const resourceNames = resources.map(resource => resource.name);
      if (emitStructuredHasResources) {
        output.stopSpinner();
        const approvalHint =
          'Delete each resource with --disconnect-all. Each delete needs its own approval. Get user approval before deleting resources.';
        const resourceTail = asJson
          ? '--disconnect-all --json'
          : '--disconnect-all';
        const integrationRemoveTail = asJson ? ' --json' : '';
        /** The approval is named by each command's own confirmation. */
        const suggestNextOpts = {
          prependGlobalFlags: true as const,
          excludeFlags: ['--yes', '-y', '--confirm-name'],
        };
        const payload = {
          status: 'error' as const,
          reason: AGENT_REASON.HAS_RESOURCES,
          integration: integrationName,
          removed: false,
          error: 'has_resources',
          message: `Cannot remove ${integrationName} because it still has resources.`,
          resources: resourceNames,
          hint: client.isAgent
            ? `${approvalHint} Agents must obtain explicit user approval before running integration resource delete.`
            : approvalHint,
          userActionRequired: client.isAgent ? true : undefined,
          next: resources.map(resource => {
            // `ir delete` looks a name up across the whole team, so the
            // command names this integration's resource by its ID. The
            // `when` repeats a name only when it is one literal word.
            const label = isLiteralSelector(resource.name)
              ? resource.name
              : resource.id;
            return {
              command: buildCommandWithGlobalFlags(
                client.argv,
                `integration resource delete ${quoteArg(resource.id)} ${resourceTail}`,
                packageName,
                suggestNextOpts
              ),
              when: `Disconnect and delete resource ${label}`,
            };
          }),
          retry: buildCommandWithGlobalFlags(
            client.argv,
            `integration remove ${slug}${integrationRemoveTail}`,
            packageName,
            suggestNextOpts
          ),
        };
        client.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
        return 1;
      }

      output.error(
        `Cannot remove ${chalk.bold(integrationName)} because it still has resources.`
      );

      if (resourceNames.length > 0) {
        output.log('');
        output.log('Resources that must be removed first:');
        for (const name of resourceNames) {
          output.log(`  ${chalk.gray('-')} ${name}`);
        }
        output.log('');
      }

      if (client.isAgent) {
        output.log(
          'AGENT: You must get user approval before running any resource removal commands.'
        );
      }
      output.log(
        `Delete and disconnect all resources first with: ${chalk.cyan(`${packageName} integration resource delete <resource-name> --disconnect-all`)}`
      );
      output.log(
        `Then retry: ${chalk.cyan(`${packageName} integration remove ${integrationName}`)}`
      );
      return 1;
    }

    output.error(
      chalk.red(
        `Failed to remove ${chalk.bold(integrationName)}: ${(error as Error).message}`
      )
    );
    return 1;
  }

  if (asJson) {
    output.stopSpinner();
    client.stdout.write(
      `${JSON.stringify(withWarnings({ integration: integrationName, removed: true }, approval.warnings), null, 2)}\n`
    );
    return 0;
  }

  output.success(`${chalk.bold(integrationName)} successfully removed.`);
  return 0;
}
