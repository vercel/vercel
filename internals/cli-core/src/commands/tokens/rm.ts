import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { removeSubcommand } from './command';
import { validateJsonOutput } from '../../util/output-format';
import output from '../../output-manager';
import { canPrompt } from '../../util/can-prompt';
import {
  buildCommandWithGlobalFlags,
  outputAgentError,
} from '../../util/agent-output';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { requireApproval, trackApprovalOutcome } from '../../util/approval';
import { TokensRevokeTelemetryClient } from '../../util/telemetry/commands/tokens/revoke';
import {
  withWarnings,
  type DeprecatedOptionWarning,
} from '../../util/renamed-option';

export default async function rm(
  client: Client,
  argv: string[]
): Promise<number> {
  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(removeSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }

  const id = parsedArgs.args[0];
  if (!id) {
    outputAgentError(
      client,
      {
        status: 'error',
        reason: 'missing_arguments',
        message:
          'Token id is required. Example: `vercel tokens revoke tok_abc123`',
        hint: 'Run `tokens ls` to list ids, then pass the id to `tokens revoke`.',
        next: [
          {
            command: buildCommandWithGlobalFlags(client.argv, 'tokens ls'),
            when: 'List personal access token ids for the current account',
          },
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              'tokens revoke <token_id>'
            ),
            when: 'Revoke a token after replacing <token_id> with an id from the list',
          },
        ],
      },
      2
    );
    output.error(
      'Token id is required. Example: `vercel tokens revoke tok_abc123`'
    );
    return 2;
  }
  if (parsedArgs.args.length > 1) {
    output.error('Too many arguments. Pass a single token id.');
    return 2;
  }

  const validation = validateJsonOutput(parsedArgs.flags);
  if (!validation.valid) {
    output.error(validation.error);
    return 1;
  }
  const asJson = validation.jsonOutput;

  const yes = parsedArgs.flags['--yes'];
  const confirmName = parsedArgs.flags['--confirm-name'];
  const telemetry = new TokensRevokeTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliArgumentId(id);
  telemetry.trackCliOptionFormat(parsedArgs.flags['--format']);
  telemetry.trackCliFlagJson(parsedArgs.flags['--json']);
  telemetry.trackCliOptionConfirmName(confirmName);
  telemetry.trackCliFlagYes(yes);
  // `--json` picks the output format only: it never prompts and never
  // approves.
  const terminal = !asJson && canPrompt(client);
  let warnings: DeprecatedOptionWarning[] = [];

  // Scripts have always revoked without a terminal (or with `--json`) and
  // without `--yes`. Keep that working until the next major, with a warning.
  // Agents never take this path: they need the approval below.
  const unconfirmedScript =
    !client.isAgent && !terminal && !yes && confirmName === undefined;

  if (unconfirmedScript) {
    trackApprovalOutcome(client, removeSubcommand.consequence, 'unconfirmed');
    const warning: DeprecatedOptionWarning = {
      reason: AGENT_REASON.DEPRECATED,
      message: `Revoking a token without approval will need --confirm-name in a future major version. Add --confirm-name ${id} to keep this working.`,
    };
    if (!asJson) {
      output.warning(warning.message);
    }
    warnings = [warning];
  } else {
    const approval = await requireApproval(
      client,
      removeSubcommand.consequence,
      {
        kind: 'revoke',
        noun: 'token',
        identifier: 'ID',
        target: id,
        effects: [
          `Revokes token ${id}. Anything that uses it stops working.`,
          'This cannot be undone.',
        ],
      },
      parsedArgs.flags,
      {
        // What people got before: the same question, and exit 130 when they
        // answer no.
        legacy: {
          stopExitCode: 1,
          stopStatus: 'error',
          declineExitCode: 130,
          question: `Revoke token ${id}? Anything that uses it will stop working.`,
        },
        canPrompt: terminal,
      }
    );
    if (!approval.approved) {
      return approval.exitCode;
    }
    warnings = approval.warnings;
  }

  await client.fetch(`/v3/user/tokens/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    useCurrentTeam: false,
  });

  if (asJson) {
    client.stdout.write(
      `${JSON.stringify(withWarnings({ ok: true, id }, warnings), null, 2)}\n`
    );
    return 0;
  }

  output.success(`Revoked token ${id}`);
  return 0;
}
