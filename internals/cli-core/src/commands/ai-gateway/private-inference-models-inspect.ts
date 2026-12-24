import type Client from '../../util/client';
import output from '../../output-manager';
import { remoteText } from '../../util/output/remote-text';
import { writeJsonResult } from '../../util/json-output';
import {
  getPrivateModel,
  PRIVATE_MODEL_PREFIX,
  withGatewayModelId,
} from '../../util/ai-gateway/private-inference';
import {
  formatStatus,
  printSteps,
  privateInferenceStep,
} from '../../util/ai-gateway/private-inference-output';
import {
  formatDetailRows,
  formatTime,
  reportSlugLeafError,
  runSlugLeaf,
} from '../../util/ai-gateway/private-inference-inspect';
import { AiGatewayPrivateInferenceModelsInspectTelemetryClient } from '../../util/telemetry/commands/ai-gateway/private-inference-models-inspect';
import { privateInferenceModelsInspectSubcommand } from './command';

const LEAF = {
  command: privateInferenceModelsInspectSubcommand,
  path: ['models', 'inspect'],
  noun: 'private model',
  action: 'inspect private model',
  idPrefix: PRIVATE_MODEL_PREFIX,
};

export default function inspect(client: Client, argv: string[]) {
  const telemetry = new AiGatewayPrivateInferenceModelsInspectTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const track = (slug: string | undefined, flags: Record<string, unknown>) => {
    telemetry.trackCliArgumentSlug(slug);
    telemetry.trackCliFlagJson(flags['--json'] as boolean | undefined);
  };
  return runSlugLeaf(client, argv, LEAF, track, async (slug, _, json) => {
    if (!client.nonInteractive) {
      output.spinner(`Fetching private model ${slug}…`);
    }
    let model;
    try {
      model = withGatewayModelId(await getPrivateModel(client, slug));
    } catch (err) {
      return reportSlugLeafError(client, json, err, LEAF, slug);
    }
    output.stopSpinner();

    // A model can't serve requests while its provider is gone or inactive.
    const { provider, privateProviderSlug: providerSlug } = model;
    const gone = provider === null || provider?.deleted === true;
    const next = gone
      ? [
          privateInferenceStep(
            client,
            ['models', 'update', slug, '--provider', '<PROVIDER>'],
            'Move it to an existing provider so it can serve requests'
          ),
        ]
      : provider?.status === 'inactive'
        ? [
            privateInferenceStep(
              client,
              ['providers', 'update', providerSlug, '--enable'],
              'Enable its provider so it can serve requests'
            ),
          ]
        : [];
    if (json) {
      const result = { privateModel: model };
      return writeJsonResult(
        client,
        next.length ? { ...result, next } : result
      );
    }

    const state = gone
      ? 'Not found'
      : provider && formatStatus(provider.status);
    const tokens = (count?: number) =>
      count ? `${count.toLocaleString('en-US')} tokens` : undefined;
    const type = remoteText(model.type || 'language');
    const details = formatDetailRows([
      ['Model ID', model.gatewayModelId],
      ['Name', remoteText(model.displayName)],
      ['Provider', state ? `${providerSlug} (${state})` : providerSlug],
      ['API Model', remoteText(model.apiModelId)],
      ['Type', type.charAt(0).toUpperCase() + type.slice(1)],
      ['Context Window', tokens(model.contextWindow)],
      ['Max Tokens', tokens(model.maxTokens)],
      ['Capabilities', model.capabilities?.map(remoteText).join(', ')],
      ['Labels', model.tags?.map(remoteText).join(', ')],
      ['Status', formatStatus(model.status)],
      ['Created', formatTime(client, model.createdAt)],
      ['Updated', formatTime(client, model.updatedAt)],
    ]);
    client.stdout.write(`${details}\n`);
    printSteps(client, next);
    return 0;
  });
}
