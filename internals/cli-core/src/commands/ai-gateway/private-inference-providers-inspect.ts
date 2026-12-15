import plural from 'pluralize';
import type Client from '../../util/client';
import output from '../../output-manager';
import { remoteText } from '../../util/output/remote-text';
import { writeJsonResult } from '../../util/json-output';
import {
  gatewayModelId,
  getPrivateProvider,
  listPrivateModels,
  maskedApiKey,
} from '../../util/ai-gateway/private-inference';
import {
  bySlug,
  formatStatus,
  formatTable,
  printSteps,
  privateInferenceStep,
} from '../../util/ai-gateway/private-inference-output';
import {
  formatConnectionType,
  formatDetailRows,
  formatTime,
  reportSlugLeafError,
  runSlugLeaf,
} from '../../util/ai-gateway/private-inference-inspect';
import { AiGatewayPrivateInferenceProvidersInspectTelemetryClient } from '../../util/telemetry/commands/ai-gateway/private-inference-providers-inspect';
import { privateInferenceProvidersInspectSubcommand } from './command';

const LEAF = {
  command: privateInferenceProvidersInspectSubcommand,
  path: ['providers', 'inspect'],
  noun: 'private provider',
  action: 'inspect private provider',
};
const LISTED_MODELS = 5;

export default function inspect(client: Client, argv: string[]) {
  const telemetry =
    new AiGatewayPrivateInferenceProvidersInspectTelemetryClient({
      opts: { store: client.telemetryEventStore },
    });
  const track = (slug: string | undefined, flags: Record<string, unknown>) => {
    telemetry.trackCliArgumentSlug(slug);
    telemetry.trackCliFlagJson(flags['--json'] as boolean | undefined);
  };
  return runSlugLeaf(client, argv, LEAF, track, async (slug, _, json) => {
    if (!client.nonInteractive) {
      output.spinner(`Fetching private provider ${slug}…`);
    }
    let provider;
    let models;
    try {
      // The JSON result is the provider alone, so only people see its models.
      [provider, models] = await Promise.all([
        getPrivateProvider(client, slug),
        json ? [] : listPrivateModels(client),
      ]);
    } catch (err) {
      return reportSlugLeafError(client, json, err, LEAF, slug);
    }
    output.stopSpinner();
    if (json) {
      return writeJsonResult(client, { privateProvider: provider });
    }

    const details = formatDetailRows([
      ['Slug', provider.providerSlug],
      ['Name', remoteText(provider.displayName)],
      ['Connection Type', formatConnectionType(provider.compat)],
      ['Base URL', remoteText(provider.baseUrl)],
      ['API Key', maskedApiKey(provider.lastFourChars)],
      ['Zero Data Retention', provider.zeroDataRetention ? 'Yes' : 'No'],
      ['Status', formatStatus(provider.status)],
      ['Created', formatTime(client, provider.createdAt)],
      ['Updated', formatTime(client, provider.updatedAt)],
    ]);
    client.stdout.write(`${details}\n`);

    const wanted = slug.toLowerCase();
    const own = models
      .filter(model => model.privateProviderSlug.toLowerCase() === wanted)
      .sort((a, b) => bySlug(a.privateModelSlug, b.privateModelSlug));
    if (own.length === 0) {
      output.print('\n  No private models use this provider.\n');
      const discover = ['providers', 'discover', slug];
      const when = 'See the models it serves';
      printSteps(client, [privateInferenceStep(client, discover, when)]);
      return 0;
    }
    if (client.stdout.isTTY) {
      output.print(`\n  ${plural('private model', own.length, true)}\n`);
    }
    const rows = own
      .slice(0, LISTED_MODELS)
      .map(model => [
        gatewayModelId(model.privateModelSlug),
        model.apiModelId,
        formatStatus(model.status),
      ]);
    const headers = ['Model ID', 'API Model', 'Status'];
    client.stdout.write(`\n${formatTable(client, headers, rows)}`);
    if (own.length > LISTED_MODELS) {
      output.print(`  and ${own.length - LISTED_MODELS} more\n`);
      const list = ['models', 'list', '--provider', slug];
      const when = 'List all of them';
      printSteps(client, [privateInferenceStep(client, list, when)]);
    }
    return 0;
  });
}
