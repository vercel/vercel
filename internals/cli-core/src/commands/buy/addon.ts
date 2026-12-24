import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { addonSubcommand, SUPPORTED_ADDON_NAMES } from './command';
import output from '../../output-manager';
import { getCommandName } from '../../util/pkg-name';
import { isCustomEnvironmentAddonAlias } from '../../util/buy/custom-environment-addon';
import {
  purchaseCustomEnvironmentCapacity,
  validateCustomEnvironmentPacks,
} from '../../util/buy/purchase-custom-environment-capacity';
import { validateJsonOutput } from '../../util/output-format';
import { isObservabilityPlusAddonAlias } from '../../util/buy/observability-plus-addon';
import { purchaseObservabilityPlus } from '../../util/buy/purchase-observability-plus';
import { BuyAddonTelemetryClient } from '../../util/telemetry/commands/buy/addon';
import { recordCliError } from '../../util/telemetry/cli-error';
import { AGENT_REASON } from '../../util/agent-output-constants';

export default async function addon(client: Client, argv: string[]) {
  const flagsSpecification = getFlagsSpecification(addonSubcommand.options);
  let parsedArgs;
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }

  const { args, flags } = parsedArgs;
  const [addonName, quantityStr] = args;

  const telemetry = new BuyAddonTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });
  telemetry.trackCliArgumentAddonName(addonName);
  telemetry.trackCliArgumentQuantity(quantityStr);
  telemetry.trackCliFlagYes(flags['--yes']);
  telemetry.trackCliFlagJson(flags['--json']);
  telemetry.trackCliOptionProject(flags['--project']);

  if (addonName && isCustomEnvironmentAddonAlias(addonName)) {
    const packsResult = validateCustomEnvironmentPacks(quantityStr);
    if ('error' in packsResult) {
      recordCliError({ code: AGENT_REASON.INVALID_ARGUMENTS });
      output.error(packsResult.error);
      if (packsResult.usage) {
        output.log(packsResult.usage);
      }
      return 1;
    }

    const project = flags['--project'];
    return purchaseCustomEnvironmentCapacity(client, {
      packs: packsResult.packs,
      yes: Boolean(flags['--yes']),
      projectName: typeof project === 'string' ? project : undefined,
      commandName: 'buy',
      telemetry,
    });
  }

  if (addonName && isObservabilityPlusAddonAlias(addonName)) {
    if (flags['--project'] !== undefined) {
      recordCliError({ code: AGENT_REASON.INVALID_ARGUMENTS });
      output.error(
        "--project isn't supported for Observability Plus because it is enabled for a team. Use --scope <team> to select the team."
      );
      return 1;
    }

    if (quantityStr !== undefined) {
      recordCliError({ code: AGENT_REASON.INVALID_ARGUMENTS });
      output.error(
        `Observability Plus does not accept a quantity. Run ${getCommandName('buy addon observability-plus')} without one.`
      );
      return 1;
    }

    const formatResult = validateJsonOutput(parsedArgs.flags);
    if (!formatResult.valid) {
      recordCliError({ code: AGENT_REASON.INVALID_ARGUMENTS });
      output.error(formatResult.error);
      return 2;
    }

    return purchaseObservabilityPlus(client, {
      yes: Boolean(flags['--yes']),
      asJson: formatResult.jsonOutput,
      telemetry,
    });
  }

  if (!addonName) {
    recordCliError({ code: AGENT_REASON.MISSING_ARGUMENTS });
    output.error(
      `Missing addon name. Supported addons: ${SUPPORTED_ADDON_NAMES.join(', ')}`
    );
    output.log(`Run ${getCommandName('buy addon --help')} for usage.`);
    return 2;
  }

  recordCliError({ code: AGENT_REASON.INVALID_ARGUMENTS });
  output.error(
    `Invalid addon "${addonName}". Supported addons: ${SUPPORTED_ADDON_NAMES.join(', ')}.`
  );
  return 1;
}
