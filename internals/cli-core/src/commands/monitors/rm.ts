import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import output from '../../output-manager';
import { validateJsonOutput } from '../../util/output-format';
import { isAPIError } from '../../util/errors-ts';
import { requireApproval } from '../../util/approval';
import { getContextName } from '../../util/get-scope';
import { remoteText } from '../../util/output/remote-text';
import { packageName } from '../../util/pkg-name';
import {
  type DeprecatedOptionWarning,
  withWarnings,
} from '../../util/renamed-option';
import type { MonitorsTelemetryClient } from '../../util/telemetry/commands/monitors';
import { monitorsRmSubcommand } from './command';
import { formatPublicRuleScope, printRuleDeletionReceipt } from './format';
import { resolveRulesTeam } from './parse-scope';
import type { MonitorsApi } from './types';
import {
  emitRulesArgParseError,
  fetchRule,
  handleRulesApiError,
  outputRulesError,
  rulesItemPath,
} from './util';

export default async function rm(
  client: Client,
  argv: string[],
  api: MonitorsApi,
  telemetry: MonitorsTelemetryClient
): Promise<number> {
  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      argv,
      getFlagsSpecification(monitorsRmSubcommand.options)
    );
  } catch (error) {
    emitRulesArgParseError(client, error, 'monitors remove <monitor-id>');
    printError(error);
    return 2;
  }

  const format = validateJsonOutput(parsedArgs.flags);
  if (!format.valid) {
    return outputRulesError(client, false, 'INVALID_ARGUMENTS', format.error);
  }

  telemetry.trackCliOptionConfirmName(parsedArgs.flags['--confirm-name']);
  telemetry.trackCliFlagYes(parsedArgs.flags['--yes']);

  const ruleId = parsedArgs.args[0];
  if (!ruleId) {
    return outputRulesError(
      client,
      format.jsonOutput,
      'MISSING_ARGUMENTS',
      `Missing monitor ID. Example: ${packageName} monitors remove <monitor-id>`
    );
  }

  const scope = await resolveRulesTeam(client, format.jsonOutput);
  if (typeof scope === 'number') return scope;

  // Kept outside the `try`, so an API error after `--yes --json` still
  // carries the deprecation.
  let warnings: DeprecatedOptionWarning[] = [];
  try {
    // Resolve the monitor first, so a missing one gets its own error and the
    // approval names what is removed.
    output.spinner('Fetching monitor…');
    const rule = await fetchRule(client, api, scope, ruleId);
    output.stopSpinner();

    const approval = await requireApproval(
      client,
      monitorsRmSubcommand.consequence,
      {
        kind: 'remove',
        noun: 'monitor',
        identifier: 'ID',
        // The ID, not the name: a name is free-form text that anyone on the
        // team can set, and the target is repeated in the suggested command.
        target: rule.id,
        team: () => getContextName(client),
        effects: [
          `Removes monitor ${remoteText(rule.name)} (${[
            rule.type,
            // The older alert-rules API can return a rule without a scope.
            ...(rule.ruleScope ? [formatPublicRuleScope(rule)] : []),
          ]
            .map(part => remoteText(part))
            .join(', ')}).`,
          'It stops sending alerts.',
          'This cannot be undone.',
        ],
      },
      parsedArgs.flags,
      {
        // What people and scripts got before: an `error` with exit 1 in
        // non-interactive mode, exit 0 when they answer no, and a piped answer.
        legacy: {
          stopExitCode: 1,
          stopStatus: 'error',
          declineExitCode: 0,
          pipedAnswer: true,
        },
      }
    );
    if (!approval.approved) {
      return approval.exitCode;
    }
    warnings = approval.warnings;

    output.spinner('Removing monitor…');
    // Remove what was approved: the monitor the lookup returned.
    await client.fetch(rulesItemPath(api, scope.teamId, rule.id), {
      method: 'DELETE',
    });
    if (format.jsonOutput) {
      client.stdout.write(
        `${JSON.stringify(
          withWarnings(
            { ok: true, [api.idKey]: rule.id, deleted: true },
            warnings
          ),
          null,
          2
        )}\n`
      );
    } else {
      printRuleDeletionReceipt(rule.id);
    }
    return 0;
  } catch (error) {
    if (isAPIError(error)) {
      return handleRulesApiError(client, error, format.jsonOutput, warnings);
    }
    throw error;
  } finally {
    output.stopSpinner();
  }
}
