import plural from 'pluralize';
import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { runWithJsonOutput, writeJsonResult } from '../../util/json-output';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import {
  isValidPrivateSlug,
  listPrivateModels,
  listPrivateProviders,
  withGatewayModelId,
  type PrivateModel,
  type PrivateProvider,
} from '../../util/ai-gateway/private-inference';
import {
  bySlug,
  formatStatus,
  formatTable,
  parseLeafArguments,
  printSteps,
  privateInferenceStep,
  readForbidden,
  reportApiError,
  reportFailure,
  reportUsageError,
  teamName,
} from '../../util/ai-gateway/private-inference-output';
import { AiGatewayPrivateInferenceModelsListTelemetryClient } from '../../util/telemetry/commands/ai-gateway/private-inference-models-list';
import { privateInferenceModelsListSubcommand } from './command';

const HEADERS = ['Model ID', 'Provider', 'API Model', 'Type', 'Status'];

export default function list(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => listModels(client, argv, true))
    : listModels(client, argv, false);
}

async function listModels(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewayPrivateInferenceModelsListTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });
  const parsed = parseLeafArguments(
    client,
    json,
    argv,
    privateInferenceModelsListSubcommand.options
  );
  if (typeof parsed === 'number') {
    return parsed;
  }
  const provider = parsed.flags['--provider'] as string | undefined;
  telemetry.trackCliOptionProvider(provider);
  telemetry.trackCliFlagJson(parsed.flags['--json']);

  if (parsed.args.length > 0) {
    return reportUsageError(client, json, ['models', 'list'], {
      message:
        'vercel ai-gateway private-inference models list takes no arguments.',
    });
  }
  if (provider !== undefined && !isValidPrivateSlug(provider)) {
    return reportUsageError(client, json, ['models', 'list'], {
      message: "Can't list private models. The --provider value is invalid.",
      issues: [
        {
          field: 'provider',
          message:
            'Use a provider slug: up to 64 letters, numbers, periods, underscores, or hyphens.',
        },
      ],
    });
  }
  if (!(await ensureTeam(client))) {
    return 1;
  }
  const team = await teamName(client);

  if (!client.nonInteractive) {
    output.spinner('Fetching private models…');
  }
  let models: PrivateModel[];
  let providers: PrivateProvider[] | undefined;
  try {
    [models, providers] = await Promise.all([
      listPrivateModels(client),
      provider === undefined ? undefined : listPrivateProviders(client),
    ]);
  } catch (err) {
    return reportApiError(client, json, err, {
      action: 'list private models',
      forbidden: readForbidden(team),
    });
  }
  output.stopSpinner();

  // A provider without models appears in no model's join, so only the
  // providers list tells an unknown slug from an unused one.
  const providerKey = provider?.toLowerCase();
  if (
    providers &&
    !providers.some(p => p.providerSlug.toLowerCase() === providerKey)
  ) {
    return reportFailure(client, json, {
      reason: AGENT_REASON.NOT_FOUND,
      message: `Couldn't find private provider ${provider} in ${team}.`,
      next: [
        privateInferenceStep(
          client,
          ['providers', 'list'],
          'List private providers'
        ),
      ],
    });
  }

  const shown = models
    .filter(
      model =>
        !providerKey || model.privateProviderSlug.toLowerCase() === providerKey
    )
    .sort((a, b) => bySlug(a.privateModelSlug, b.privateModelSlug))
    .map(withGatewayModelId);

  if (json) {
    return writeJsonResult(client, { privateModels: shown });
  }
  if (shown.length === 0) {
    output.print(
      provider
        ? '  No private models match this filter. Remove --provider to see all private models.\n'
        : `  No private models in ${team}.\n`
    );
    const create = ['models', 'create', '--provider', provider ?? '<PROVIDER>'];
    printSteps(client, [
      privateInferenceStep(
        client,
        [...create, '--api-model', '<MODEL>'],
        provider ? `Create one for ${provider}` : 'Create one'
      ),
    ]);
  } else if (client.stdout.isTTY) {
    const scope = provider ? `from ${provider}` : `in ${team}`;
    output.print(
      `  ${plural('private model', shown.length, true)} ${scope}\n\n`
    );
  }
  if (shown.length > 0 || !client.stdout.isTTY) {
    client.stdout.write(
      formatTable(
        client,
        HEADERS,
        shown.map(model => [
          model.gatewayModelId,
          model.privateProviderSlug,
          model.apiModelId,
          model.type ?? '',
          modelStatus(model),
        ])
      )
    );
  }
  return 0;
}

function modelStatus({ status, provider }: PrivateModel): string {
  const label = formatStatus(status);
  if (status !== 'active' || provider === undefined) {
    return label;
  }
  if (provider === null || provider.deleted) {
    return `${label} (no provider)`;
  }
  return provider.status === 'inactive' ? `${label} (provider off)` : label;
}
