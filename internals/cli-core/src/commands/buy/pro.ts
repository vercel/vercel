import chalk from 'chalk';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { proSubcommand } from './command';
import output from '../../output-manager';
import getScope from '../../util/get-scope';
import stamp from '../../util/output/stamp';
import { createPurchase } from '../../util/buy/create-purchase';
import { handlePurchaseError } from '../../util/buy/handle-purchase-error';
import { validateJsonOutput } from '../../util/output-format';
import { trackCreatedId } from '../../util/telemetry/created-id';
import { trackApprovalOutcome } from '../../util/approval';
import { recordCliError } from '../../util/telemetry/cli-error';
import { AGENT_REASON } from '../../util/agent-output-constants';

export default async function pro(client: Client, argv: string[]) {
  const flagsSpecification = getFlagsSpecification(proSubcommand.options);
  let parsedArgs;
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }

  const formatResult = validateJsonOutput(parsedArgs.flags);
  if (!formatResult.valid) {
    recordCliError({ code: AGENT_REASON.INVALID_ARGUMENTS });
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  // Ensure we have a team scope
  const { team, contextName } = await getScope(client);

  if (!team) {
    recordCliError({ code: AGENT_REASON.MISSING_SCOPE });
    output.error(
      'This command must be run with a team scope. Use --scope to specify a team.'
    );
    return 1;
  }

  const yes = parsedArgs.flags['--yes'];

  // Confirm purchase
  // `requireApproval` approves a purchase with its price (`--amount`), and
  // the CLI doesn't know the Pro price before buying, so this keeps its own
  // prompt and records the same approval outcomes as `buy credits`.
  if (!yes) {
    if (!client.stdin.isTTY) {
      trackApprovalOutcome(client, 'purchase', 'stopped');
      recordCliError({ code: AGENT_REASON.CONFIRMATION_REQUIRED });
      output.error(
        'Confirmation required. Use --yes to skip the confirmation prompt in non-interactive mode.'
      );
      return 1;
    }
    if (
      !(await client.input.confirm(
        `Upgrade team ${chalk.bold(contextName)} to Vercel Pro?`,
        false
      ))
    ) {
      trackApprovalOutcome(client, 'purchase', 'declined');
      return 0;
    }
  }

  const purchaseStamp = stamp();
  output.spinner('Processing purchase');

  try {
    const result = await createPurchase(client, {
      type: 'subscription',
      planSlug: 'pro',
    });
    // The API answers a plan subscription with a purchase intent.
    trackCreatedId(client, 'purchase-intent', result.purchaseIntent?.id);

    output.stopSpinner();

    if (asJson) {
      client.stdout.write(
        `${JSON.stringify(
          {
            team: contextName,
            purchaseIntent: result.purchaseIntent,
          },
          null,
          2
        )}\n`
      );
    } else {
      output.success(
        `Upgraded ${chalk.bold(contextName)} to Vercel Pro ${purchaseStamp()}`
      );
      if (result.purchaseIntent) {
        output.debug(`Purchase intent: ${result.purchaseIntent.id}`);
      }
    }

    return 0;
  } catch (err: unknown) {
    output.stopSpinner();
    return handlePurchaseError(err, contextName, {
      openBrowser: !!client.stdout.isTTY,
    });
  }
}
