import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { canPromptOnTerminal } from '../../util/can-prompt';
import type { APIError } from '../../util/errors-ts';
import { writeJsonResult } from '../../util/json-output';
import {
  gatewayModelId,
  listPrivateModels,
  listUpstreamModels,
  type UpstreamModel,
} from '../../util/ai-gateway/private-inference';
import {
  bySlug,
  type Failure,
  formatTable,
  type NextStep,
  printSteps,
  privateInferenceStep,
  reportUsageError,
} from '../../util/ai-gateway/private-inference-output';
import {
  reportSlugLeafError,
  runSlugLeaf,
} from '../../util/ai-gateway/private-inference-inspect';
import { AiGatewayPrivateInferenceProvidersDiscoverTelemetryClient } from '../../util/telemetry/commands/ai-gateway/private-inference-providers-discover';
import { privateInferenceProvidersDiscoverSubcommand } from './command';

const LEAF = {
  command: privateInferenceProvidersDiscoverSubcommand,
  path: ['providers', 'discover'],
  noun: 'private provider',
  action: 'discover models for private provider',
};
const HEADERS = ['API Model', 'Name', 'Context Window', 'Added As'];

type Discovered = UpstreamModel & { added: boolean; privateModelSlug?: string };

export default function discover(client: Client, argv: string[]) {
  const telemetry =
    new AiGatewayPrivateInferenceProvidersDiscoverTelemetryClient({
      opts: { store: client.telemetryEventStore },
    });
  const track = (slug: string | undefined, flags: Record<string, unknown>) => {
    telemetry.trackCliArgumentSlug(slug);
    telemetry.trackCliOptionQuery(flags['--query'] as string | undefined);
    telemetry.trackCliFlagJson(flags['--json'] as boolean | undefined);
  };
  return runSlugLeaf(client, argv, LEAF, track, async (slug, flags, json) => {
    const query = (flags['--query'] as string | undefined)?.trim();
    if (query === '') {
      return reportUsageError(client, json, LEAF.path, {
        message: "Can't discover models. The --query value is empty.",
      });
    }
    if (!client.nonInteractive) {
      output.spinner(`Listing models from private provider ${slug}…`);
    }
    let upstream;
    let teamModels;
    try {
      [upstream, teamModels] = await Promise.all([
        listUpstreamModels(client, slug),
        listPrivateModels(client),
      ]);
    } catch (err) {
      return reportSlugLeafError(client, json, err, LEAF, slug, (e, data) =>
        discoveryFailure(client, slug, e, data)
      );
    }
    output.stopSpinner();

    // An upstream model is added when a private model of this provider calls it.
    const added = new Map<string, string>();
    for (const model of teamModels.sort((a, b) =>
      bySlug(a.privateModelSlug, b.privateModelSlug)
    )) {
      if (model.privateProviderSlug === slug && !added.has(model.apiModelId)) {
        added.set(model.apiModelId, model.privateModelSlug);
      }
    }
    const needle = query?.toLowerCase();
    const models = upstream.models
      .filter(
        ({ id, displayName }) =>
          !needle ||
          id.toLowerCase().includes(needle) ||
          displayName?.toLowerCase().includes(needle)
      )
      .map((model): Discovered => {
        const privateModelSlug = added.get(model.id);
        return privateModelSlug
          ? { ...model, added: true, privateModelSlug }
          : { ...model, added: false };
      });
    const create = ['models', 'create', '--provider', slug];
    const addOne = privateInferenceStep(
      client,
      [...create, '--api-model', '<MODEL>'],
      'Add one of these models'
    );
    const canAdd = models.some(model => !model.added);

    if (json) {
      const when = 'Replace <MODEL> with the id of a model that is not added';
      return writeJsonResult(client, {
        providerSlug: slug,
        models,
        truncated: upstream.truncated,
        ...(canAdd ? { next: [{ ...addOne, when }] } : {}),
      });
    }
    const warnIfTruncated = () => {
      if (upstream.truncated) {
        output.warning(
          `Private provider ${slug} lists more than 1,000 models. Only the first 1,000 are shown.`
        );
      }
    };
    if (models.length === 0) {
      output.print(
        query
          ? '  No models match this filter. Remove --query to see all models.\n'
          : `  Private provider ${slug} didn't list any models.\n`
      );
      warnIfTruncated();
      printSteps(client, query ? [] : [{ ...addOne, when: 'Add one by ID' }]);
      if (!client.stdout.isTTY) {
        client.stdout.write(formatTable(client, HEADERS, []));
      }
      return 0;
    }

    const rows = models.map(model => [
      model.id,
      model.displayName ?? '',
      model.contextWindow?.toLocaleString('en-US') ?? '',
      model.privateModelSlug ? gatewayModelId(model.privateModelSlug) : '',
    ]);
    client.stdout.write(formatTable(client, HEADERS, rows));
    warnIfTruncated();
    // Without --api-model, models create opens a picker, which needs a person.
    const pick = privateInferenceStep(
      client,
      create,
      'Or pick several from a list'
    );
    const steps = canPromptOnTerminal(client) ? [addOne, pick] : [addOne];
    printSteps(client, canAdd ? steps : []);
    return 0;
  });
}

/** Copy for the failures the discovery endpoint documents. */
function discoveryFailure(
  client: Client,
  slug: string,
  err: APIError,
  data: Failure['data']
): Failure | undefined {
  const cant = `Can't discover models for private provider ${slug}.`;
  if (err.status === 403) {
    return {
      reason: AGENT_REASON.PERMISSION_DENIED,
      message: `${cant} Discovery needs permission to update private providers, which developers don't have.`,
      recovery:
        'Ask a team owner to run it, or for a role that can update private providers, such as Member.',
      data,
    };
  }
  const step = (when: string, ...args: string[]) =>
    privateInferenceStep(client, args, when);
  const update = ['providers', 'update', slug];
  const rerun = step('Run it again', ...LEAF.path, slug);
  const check = (when: string) => step(when, 'providers', 'inspect', slug);
  const create = ['models', 'create', '--provider', slug];
  const byId = (when: string) =>
    step(when, ...create, '--api-model', '<MODEL>');
  const unreachable = `Couldn't reach private provider ${slug}.`;
  const failed = `Failed to discover models for private provider ${slug}.`;
  const { CONFLICT, NETWORK_ERROR, API_ERROR } = AGENT_REASON;
  const failures: Record<string, [string, string, ...NextStep[]]> = {
    private_provider_inactive: [
      CONFLICT,
      `${cant} It's inactive.`,
      step('Enable it, then run this again', ...update, '--enable'),
    ],
    upstream_unauthorized: [
      CONFLICT,
      `${cant} The provider rejected its API key.`,
      step('Pipe a new API key to', ...update, '--api-key', '-'),
    ],
    upstream_not_supported: [
      CONFLICT,
      `${cant} Its endpoint doesn't list models.`,
      byId('Add a model by its ID'),
    ],
    upstream_timeout: [
      NETWORK_ERROR,
      `${unreachable} It took too long to respond.`,
      rerun,
      check('Or check its base URL'),
    ],
    upstream_unreachable: [
      NETWORK_ERROR,
      `${unreachable} AI Gateway couldn't connect to its base URL.`,
      rerun,
      check('Or check its base URL'),
    ],
    upstream_error: [
      API_ERROR,
      `${failed} It returned an error.`,
      rerun,
      byId('Or add a model by its ID'),
    ],
    upstream_invalid_response: [
      API_ERROR,
      `${failed} AI Gateway couldn't read its model list.`,
      check('Check its base URL'),
      byId('Or add a model by its ID'),
    ],
  };
  if (!Object.hasOwn(failures, err.code)) {
    return undefined;
  }
  const [reason, message, ...next] = failures[err.code];
  return { reason, message, next, data };
}
