import plural from 'pluralize';
import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import {
  MODEL_CAPABILITIES,
  MODEL_TYPES,
  PRIVATE_MODEL_PREFIX,
  gatewayModelId,
  isKnownModelCapability,
  isValidPrivateSlug,
  updatePrivateModel,
  withGatewayModelId,
  type ModelType,
  type PrivateModel,
  type UpdatePrivateModelInput,
} from '../../util/ai-gateway/private-inference';
import {
  checkProvider,
  formatStatus,
  parseLeafArguments,
  printSteps,
  privateInferenceStep as step,
  reportApiError,
  reportFailure,
  reportUsageError,
  teamName,
  type Failure,
} from '../../util/ai-gateway/private-inference-output';
import { readSlugArgument } from '../../util/ai-gateway/private-inference-inspect';
import { isAPIError } from '../../util/errors-ts';
import { runWithJsonOutput, writeJsonResult } from '../../util/json-output';
import { readOnOffOption } from '../../util/on-off-option';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import { AiGatewayPrivateInferenceModelsUpdateTelemetryClient } from '../../util/telemetry/commands/ai-gateway/private-inference-models-update';
import { privateInferenceModelsUpdateSubcommand } from './command';

const PATH = ['models', 'update'];
const LEAF = {
  path: PATH,
  noun: 'private model',
  idPrefix: PRIVATE_MODEL_PREFIX,
};
const RULES = {
  provider: 'Use 1 to 64 letters, numbers, periods, underscores, or hyphens.',
  'api-model': 'Use a model ID of 1 to 256 characters.',
  name: 'Use 1 to 100 characters.',
  type: 'Use lowercase letters, numbers, and hyphens, such as language or embedding.',
  description: 'Use up to 2,048 characters.',
  'context-window': 'Use a positive whole number of tokens.',
  'max-tokens': 'Use a positive whole number of tokens.',
  capability:
    'Use lowercase letters, numbers, and hyphens, such as tool-use or reasoning.',
  label: 'Pass up to 20 labels of 1 to 64 characters.',
};

type Flags = Exclude<ReturnType<typeof parse>, number>['flags'];
type Row = [label: string, value: string];

export default function update(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => updateModel(client, argv, true))
    : updateModel(client, argv, false);
}

function parse(client: Client, json: boolean, argv: string[]) {
  const { options } = privateInferenceModelsUpdateSubcommand;
  return parseLeafArguments(client, json, argv, options);
}

async function updateModel(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewayPrivateInferenceModelsUpdateTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const parsed = parse(client, json, argv);
  if (typeof parsed === 'number') return parsed;
  const { args, flags } = parsed;
  telemetry.trackCliArgumentSlug(args[0]);
  telemetry.trackCliOptionProvider(flags['--provider']);
  telemetry.trackCliOptionApiModel(flags['--api-model']);
  telemetry.trackCliOptionName(flags['--name']);
  telemetry.trackCliOptionType(flags['--type']);
  telemetry.trackCliOptionDescription(flags['--description']);
  telemetry.trackCliOptionContextWindow(flags['--context-window']);
  telemetry.trackCliOptionMaxTokens(flags['--max-tokens']);
  telemetry.trackCliOptionCapability(flags['--capability']);
  telemetry.trackCliFlagNoCapability(flags['--no-capability']);
  telemetry.trackCliOptionLabel(flags['--label']);
  telemetry.trackCliFlagNoLabel(flags['--no-label']);
  telemetry.trackCliFlagEnable(flags['--enable']);
  telemetry.trackCliFlagNoEnable(flags['--no-enable']);
  telemetry.trackCliFlagJson(flags['--json']);

  const slug = readSlugArgument(client, json, args, LEAF);
  if (typeof slug === 'number') return slug;
  const valued = argv.find(arg => /^--(no-)?enable=/.test(arg));
  const enable = readOnOffOption(client, flags, {
    on: '--enable',
    off: '--no-enable',
  });
  const usage = valued
    ? `${valued.split('=')[0]} doesn't take a value. Use --enable or --no-enable.`
    : 'error' in enable
      ? enable.error
      : flags['--capability'] && flags['--no-capability']
        ? "Can't use --capability with --no-capability."
        : flags['--label'] && flags['--no-label']
          ? "Can't use --label with --no-label."
          : undefined;
  if (usage) {
    return reportUsageError(client, json, PATH, { message: usage });
  }
  const on = 'value' in enable ? enable.value : undefined;
  const { input, issues } = readChanges(flags, on);
  const count = plural('input', issues.length, true);
  const invalid = issues.length
    ? `${count} ${issues.length === 1 ? 'is' : 'are'} invalid.`
    : Object.values(input).every(value => value === undefined)
      ? 'Pass at least one option to change.'
      : undefined;
  if (invalid) {
    const message = `Can't update private model ${slug}. ${invalid}`;
    return reportUsageError(client, json, PATH, { message, issues });
  }
  if (!(await ensureTeam(client))) return 1;
  const { privateProviderSlug: provider } = input;
  if (provider !== undefined) {
    const headline = `Can't update private model ${slug}`;
    const failed = await checkProvider(client, json, provider, headline);
    if (failed !== undefined) return failed;
  }

  if (!client.nonInteractive) output.spinner(`Updating private model ${slug}…`);
  let model: PrivateModel;
  try {
    model = await updatePrivateModel(client, slug, input);
  } catch (err: unknown) {
    const failure = await requestFailure(client, err, slug, input);
    return failure
      ? reportFailure(client, json, failure)
      : reportApiError(client, json, err, {
          action: `update private model ${slug}`,
          forbidden: {
            message: `Your role on ${await teamName(client)} can't update private models.`,
            recovery: 'Ask a team owner for a role that can, such as Member.',
          },
        });
  }
  output.stopSpinner();

  const id = gatewayModelId(slug);
  const next = step(client, ['models', 'inspect', slug], 'Inspect the model');
  if (json) {
    return writeJsonResult(client, {
      privateModel: withGatewayModelId(model),
      outcome: 'updated',
      next: [next],
    });
  }
  printAlignedLabel('Updated', id, { gutter: '✓' });
  for (const [label, value] of changedRows(model, input)) {
    output.print(`  ${label.padEnd(16)}${value}\n`);
  }
  if (input.privateProviderSlug !== undefined && model.status === 'active') {
    const provider = remoteText(model.privateProviderSlug);
    output.print(
      `\n  Requests to ${id} now go to ${provider}. Its model ID didn't change.\n`
    );
  }
  printSteps(client, [next]);
  if (!client.stdout.isTTY || client.nonInteractive) {
    client.stdout.write(`${slug}\n`);
  }
  return 0;
}

// Checks every option at once, with the API's rules. Options that weren't
// passed stay undefined, so the request sends only the fields to change.
function readChanges(flags: Flags, enable: boolean | undefined) {
  const input: UpdatePrivateModelInput = {
    privateProviderSlug: flags['--provider'],
    apiModelId: flags['--api-model'],
    displayName: flags['--name'],
    type: flags['--type'] as ModelType | undefined,
    description: flags['--description'],
    contextWindow: flags['--context-window'],
    maxTokens: flags['--max-tokens'],
    // The shared parser types repeatable options as never.
    capabilities: flags['--no-capability']
      ? []
      : flags['--capability']
        ? [...new Set<string>(flags['--capability'] as string[])]
        : undefined,
    tags: flags['--no-label'] ? [] : (flags['--label'] as string[] | undefined),
    status: enable === undefined ? undefined : enable ? 'active' : 'inactive',
  };
  const { privateProviderSlug: provider, apiModelId, displayName } = input;
  const { type, description = '', capabilities = [], tags = [] } = input;
  const invalid: Record<keyof typeof RULES, boolean> = {
    provider: provider !== undefined && !isValidPrivateSlug(provider),
    'api-model': apiModelId !== undefined && !inRange(apiModelId, 1, 256),
    name: displayName !== undefined && !inRange(displayName, 1, 100),
    type: type !== undefined && !/^[a-z0-9][a-z0-9-]*$/.test(type),
    description: description.length > 2048,
    'context-window': !isPositive(input.contextWindow),
    'max-tokens': !isPositive(input.maxTokens),
    capability: !capabilities.every(c => /^[a-z0-9][a-z0-9-]*$/.test(c)),
    label: tags.length > 20 || !tags.every(tag => inRange(tag, 1, 64)),
  };
  const issues = Object.entries(RULES)
    .filter(([field]) => invalid[field as keyof typeof RULES])
    .map(([field, message]) => ({ field, message }));
  return { input, issues };
}

function inRange(value: string, min: number, max: number) {
  return value.length >= min && value.length <= max;
}

function isPositive(value: number | undefined) {
  return value === undefined || (Number.isInteger(value) && value > 0);
}

function changedRows(model: PrivateModel, input: UpdatePrivateModelInput) {
  const rows: Row[] = [];
  const add = (key: keyof UpdatePrivateModelInput, ...row: Row) => {
    if (input[key] !== undefined) rows.push(row);
  };
  const tokens = (value: number | undefined) =>
    value === undefined ? 'None' : `${value.toLocaleString('en-US')} tokens`;
  add('privateProviderSlug', 'Provider', remoteText(model.privateProviderSlug));
  add('apiModelId', 'API Model', remoteText(model.apiModelId));
  add('displayName', 'Name', remoteText(model.displayName));
  add('type', 'Type', model.type ?? 'None');
  add('description', 'Description', remoteText(model.description || 'None'));
  add('contextWindow', 'Context Window', tokens(model.contextWindow));
  add('maxTokens', 'Max Tokens', tokens(model.maxTokens));
  add(
    'capabilities',
    'Capabilities',
    remoteText(model.capabilities?.join(', ') || 'None')
  );
  add('tags', 'Labels', remoteText(model.tags?.join(', ') || 'None'));
  add('status', 'Status', formatStatus(model.status));
  return rows;
}

// The API's codes for this request, in CLI copy. API messages are remote
// text, so they only appear in an attributed row.
async function requestFailure(
  client: Client,
  err: unknown,
  slug: string,
  { privateProviderSlug: provider, type, capabilities }: UpdatePrivateModelInput
): Promise<Failure | undefined> {
  const model = `private model ${slug}`;
  const next = (when: string, ...args: string[]) => [step(client, args, when)];
  if (!isAPIError(err) || err.status >= 500) {
    return {
      reason: AGENT_REASON.UNKNOWN_OUTCOME,
      message: `Can't confirm whether ${model} was updated. The API didn't respond.`,
      retryable: false,
      data: { remote: 'unknown' },
      next: next('Check whether it was updated', 'models', 'inspect', slug),
    };
  }
  const remote = err.serverMessage ? remoteText(err.serverMessage) : '';
  const detail: Row[] = remote ? [['Vercel API', remote]] : [];
  const data = remote ? { remoteMessage: remote } : undefined;
  const target = provider ?? 'its provider';
  const providers = next('List private providers', 'providers', 'list');
  switch (err.code) {
    case 'invalid_private_provider': {
      const named = provider ? `Private provider ${provider}` : 'Its provider';
      const enable = ['providers', 'update', provider ?? '<PROVIDER>'];
      return {
        reason: AGENT_REASON.CONFLICT,
        message: `Can't update ${model}. ${named} doesn't exist or is turned off.`,
        next: [...providers, ...next('Or turn it on', ...enable, '--enable')],
      };
    }
    case 'invalid_private_model_type': {
      const moved = provider ? ['--provider', provider] : [];
      return {
        reason: AGENT_REASON.CONFLICT,
        message: `Can't update ${model}. The connection type of ${target} serves language models only.`,
        detail,
        data,
        next: next(
          'Use --type language',
          ...PATH,
          slug,
          ...moved,
          '--type',
          'language'
        ),
      };
    }
    case 'invalid_request': {
      const help = next('See all options', ...PATH, '--help');
      // Every other field passed the API's own rules locally.
      const unknownType = type !== undefined && !MODEL_TYPES.includes(type);
      const unknownCapability = Boolean(
        capabilities?.some(c => !isKnownModelCapability(c))
      );
      if (unknownType && !unknownCapability) {
        const known = `such as ${MODEL_TYPES.join(', ')}`;
        const api = remote ? `${remote} (${err.status})` : `${err.status}`;
        return {
          reason: AGENT_REASON.INVALID_ARGUMENTS,
          message: `Can't update ${model}. 1 input is invalid.`,
          issues: [
            {
              field: 'type',
              message: `Use a model type the API accepts, ${known}.`,
            },
          ],
          detail: [['Vercel API', api]],
          data: { httpStatus: err.status, ...data },
          next: help,
        };
      }
      if (unknownCapability && !unknownType) {
        const known = `such as ${MODEL_CAPABILITIES.join(', ')}`;
        const api = remote ? `${remote} (${err.status})` : `${err.status}`;
        return {
          reason: AGENT_REASON.INVALID_ARGUMENTS,
          message: `Can't update ${model}. 1 input is invalid.`,
          issues: [
            {
              field: 'capability',
              message: `Use a capability the API accepts, ${known}.`,
            },
          ],
          detail: [['Vercel API', api]],
          data: { httpStatus: err.status, ...data },
          next: help,
        };
      }
      return {
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message: `Couldn't update ${model}. The API rejected a value.`,
        detail,
        data,
        next: help,
      };
    }
  }
  if (err.code === 'private_model_not_found' || err.status === 404) {
    return {
      reason: AGENT_REASON.NOT_FOUND,
      message: `Couldn't find ${model} in ${await teamName(client)}.`,
      next: next('List private models', 'models', 'list'),
    };
  }
  return undefined;
}
