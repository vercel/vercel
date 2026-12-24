import chalk from 'chalk';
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
import { effectsDigest, requireApproval } from '../../util/approval';
import { getCommandName } from '../../util/pkg-name';
import { withWarnings } from '../../util/renamed-option';
import output from '../../output-manager';
import { GlobalConfigRemoveTelemetryClient } from '../../util/telemetry/commands/global-config/remove';
import { removeSubcommand } from './command';
import {
  argvNamingGlobalConfigId,
  findGlobalConfig,
  type GlobalConfigListEntry,
  globalConfigApprovalTarget,
  previewTeamName,
} from './resolve-global-config-id';

export default async function removeCmd(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetry = new GlobalConfigRemoveTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      argv,
      getFlagsSpecification(removeSubcommand.options)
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
  const [idOrSlug] = args;

  telemetry.trackCliArgumentIdOrSlug(idOrSlug);
  telemetry.trackCliOptionConfirmName(flags['--confirm-name']);
  telemetry.trackCliOptionEffectsDigest(flags['--effects-digest']);
  telemetry.trackCliFlagYes(flags['--yes']);
  telemetry.trackCliOptionFormat(flags['--format']);

  if (!idOrSlug) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: 'error',
          reason: 'missing_arguments',
          message:
            'Global Config id or slug is required. Usage: `vercel global-config delete <id-or-slug>`',
          next: [
            {
              command: buildCommandWithGlobalFlags(
                client.argv,
                'global-config list'
              ),
            },
          ],
        },
        2
      );
    }
    output.error(
      `Missing id or slug. Usage: ${chalk.cyan(getCommandName('global-config delete <id-or-slug>'))}`
    );
    return 2;
  }

  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  // Find the store first, so the preview names it and a store that doesn't
  // exist fails before anyone is asked.
  let config: GlobalConfigListEntry | null;
  try {
    config = await findGlobalConfig(client, idOrSlug);
  } catch (err: unknown) {
    exitWithNonInteractiveError(client, err, 1, { variant: 'global-config' });
    printError(err);
    return 1;
  }

  if (!config) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: 'error',
          reason: 'not_found',
          message: `No Global Config matches "${idOrSlug}" in the current team.`,
          next: [
            {
              command: buildCommandWithGlobalFlags(
                client.argv,
                'global-config list'
              ),
            },
          ],
        },
        1
      );
    }
    output.error(`No Global Config matches "${idOrSlug}" in the current team.`);
    return 1;
  }

  const { id } = config;
  const { target, identifier } = globalConfigApprovalTarget(config);
  const nextArgv = argvNamingGlobalConfigId(
    client.argv,
    removeSubcommand,
    idOrSlug,
    config
  );

  const approval = await requireApproval(
    client,
    removeSubcommand.consequence,
    {
      kind: 'delete',
      noun: 'Global Config',
      identifier,
      target,
      team: () => previewTeamName(client),
      // An agent's continuation must carry this, so it can't delete another
      // store created under the same slug since the preview.
      digest: effectsDigest({ id }),
      effects: [`Deletes Global Config ${id} and all its items.`],
    },
    flags,
    {
      // What people and scripts got before: an `error` with exit 1 in
      // non-interactive mode, exit 0 when they answer no, and a piped answer.
      legacy: {
        stopExitCode: 1,
        stopStatus: 'error',
        declineExitCode: 0,
        pipedAnswer: true,
        // People answered this y/N question before this command was severe.
        question: `Delete Global Config ${chalk.bold(id)} (${chalk.bold(idOrSlug)})?`,
      },
      // A store typed as other than one plain word is named by its ID.
      ...(nextArgv && { argv: nextArgv }),
    }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  try {
    await client.fetch(`/v1/global-config/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  } catch (err: unknown) {
    exitWithNonInteractiveError(client, err, 1, { variant: 'global-config' });
    printError(err);
    return 1;
  }

  if (asJson) {
    client.stdout.write(
      `${JSON.stringify(
        withWarnings(
          {
            status: 'ok',
            id,
            message: `Global Config ${id} deleted.`,
          },
          approval.warnings
        ),
        null,
        2
      )}\n`
    );
    return 0;
  }

  output.success(`Global Config ${chalk.bold(id)} deleted.`);
  return 0;
}
