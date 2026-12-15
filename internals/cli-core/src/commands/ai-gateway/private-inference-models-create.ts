import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import {
  createPrivateModel,
  gatewayModelId,
  isKnownModelCapability,
  isValidPrivateSlug,
  listPrivateModels,
  listPrivateProviders,
  listUpstreamModels,
  MODEL_CAPABILITIES,
  MODEL_TYPES,
  PRIVATE_MODEL_PREFIX,
  type CreatePrivateModelInput,
  type ModelType,
  type PrivateModel,
  type UpstreamModel,
  planModelSlugs,
  slugFromApiModel,
  withGatewayModelId,
} from '../../util/ai-gateway/private-inference';
import {
  checkProvider,
  parseLeafArguments,
  printSteps,
  privateInferenceStep,
  readForbidden,
  reportApiError,
  reportFailure,
  teamName,
  type NextStep,
} from '../../util/ai-gateway/private-inference-output';
import { canPromptOnTerminal } from '../../util/can-prompt';
import { type APIError, isAPIError } from '../../util/errors-ts';
import { CHECKBOX_INSTRUCTIONS } from '../../util/input/checkbox-instructions';
import { runWithJsonOutput, writeJsonResult } from '../../util/json-output';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import { AiGatewayPrivateInferenceModelsCreateTelemetryClient } from '../../util/telemetry/commands/ai-gateway/private-inference-models-create';
import { privateInferenceModelsCreateSubcommand } from './command';

type Fields = Omit<CreatePrivateModelInput, 'privateProviderSlug'>;
type Planned = Pick<Fields, 'apiModelId' | 'privateModelSlug'>;
type Row = [string, string];
interface Context {
  client: Client;
  json: boolean;
  team: string;
  provider: string;
  name?: string;
  description?: string;
  contextWindow?: number;
  maxTokens?: number;
  type?: string;
  capabilities: string[];
  labels: string[];
  inactive: boolean;
}

const UNKNOWN = 'unknown_outcome';
const LIMIT = 'private_model_limit_reached';
// Every model in a batch fails these the same way, so the first one ends it.
const BATCH_CODES = new Set([
  'forbidden',
  'invalid_private_provider',
  'invalid_private_model_type',
]);
const FAILURE_COPY: Record<string, string> = {
  private_model_exists: 'A private model already uses this slug.',
  invalid_private_provider: "The provider doesn't exist or is turned off.",
  invalid_request: 'The API rejected the request.',
  forbidden: "Your role can't create private models.",
  [UNKNOWN]: "The API didn't respond, so it may have been created.",
};
const ONE_MODEL = 'It sets up one model. Pass a single --api-model.';
const SLUG_RULE =
  'Use 1 to 64 letters, numbers, periods, underscores, or hyphens.';
const KEBAB_SHAPE = /^[a-z0-9][a-z0-9-]*$/;

export default function create(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => createModels(client, argv, true))
    : createModels(client, argv, false);
}

async function createModels(client: Client, argv: string[], json: boolean) {
  const parsed = parseLeafArguments(
    client,
    json,
    argv,
    privateInferenceModelsCreateSubcommand.options
  );
  if (typeof parsed === 'number') return parsed;
  const { args, flags } = parsed;
  const telemetry = new AiGatewayPrivateInferenceModelsCreateTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliArgumentSlug(args[0]);
  telemetry.trackOptions(flags);

  const slug = args[0]?.startsWith(PRIVATE_MODEL_PREFIX)
    ? args[0].slice(PRIVATE_MODEL_PREFIX.length)
    : args[0];
  const provider = flags['--provider'];
  const apiModels = [...new Set<string>(flags['--api-model'] ?? [])];
  const interactive = canPromptOnTerminal(client);
  const bulk = apiModels.length > 1 || (!apiModels.length && interactive);
  const ctx: Context = {
    client,
    json,
    team: '',
    provider: provider ?? '',
    name: flags['--name'],
    description: flags['--description'],
    contextWindow: flags['--context-window'],
    maxTokens: flags['--max-tokens'],
    type: flags['--type'],
    capabilities: [...new Set<string>(flags['--capability'] ?? [])],
    labels: flags['--label'] ?? [],
    inactive: Boolean(flags['--no-enable']),
  };
  const optionArgs = argv.includes('--')
    ? argv.slice(0, argv.indexOf('--'))
    : argv;
  const tokens = (name: '--context-window' | '--max-tokens'): Row | false => {
    const value = flags[name];
    const bad = value !== undefined && !(Number.isInteger(value) && value > 0);
    return bad && [name, 'Use a positive whole number of tokens.'];
  };
  const issues = [
    args.length > 1 && ['slug', `Pass one slug. Got ${args.length}.`],
    slug !== undefined && !isValidPrivateSlug(slug) && ['slug', SLUG_RULE],
    provider !== undefined &&
      !isValidPrivateSlug(provider) && ['--provider', SLUG_RULE],
    apiModels.some(id => !id || id.length > 256) && [
      '--api-model',
      'Use a model ID of 1 to 256 characters.',
    ],
    !inRange(flags['--name'], 1, 100) && ['--name', 'Use 1 to 100 characters.'],
    ctx.type !== undefined &&
      !KEBAB_SHAPE.test(ctx.type) && [
        '--type',
        'Use lowercase letters, numbers, and hyphens, such as language or embedding.',
      ],
    !inRange(flags['--description'], 0, 2048) && [
      '--description',
      'Use up to 2,048 characters.',
    ],
    tokens('--context-window'),
    tokens('--max-tokens'),
    !ctx.capabilities.every(c => KEBAB_SHAPE.test(c)) && [
      '--capability',
      'Use lowercase letters, numbers, and hyphens, such as tool-use or reasoning.',
    ],
    (ctx.labels.length > 20 || !ctx.labels.every(l => inRange(l, 1, 64))) && [
      '--label',
      'Pass up to 20 labels of 1 to 64 characters.',
    ],
    bulk && slug !== undefined && ['slug', ONE_MODEL],
    ...(
      ['--name', '--description', '--context-window', '--max-tokens'] as const
    )
      .filter(name => bulk && flags[name] !== undefined)
      .map((name): Row => [name, ONE_MODEL]),
    optionArgs.some(arg => arg.startsWith('--no-enable=')) && [
      '--no-enable',
      'Pass it without a value, or leave it out to create the model turned on.',
    ],
  ].filter((row): row is Row => Boolean(row));
  if (issues.length) {
    // The slug is a positional, so the rows and issues are written by hand.
    return reportFailure(client, json, {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message: `Can't create private models. ${issues.length === 1 ? '1 input is' : `${issues.length} inputs are`} invalid.`,
      detail: issues,
      next: [step(ctx, 'See all options', 'create', '--help')],
      data: {
        issues: issues.map(([field, message]) => ({
          field: field.replace(/^--/, ''),
          reason: AGENT_REASON.INVALID_ARGUMENTS,
          message,
        })),
      },
    });
  }

  if (!interactive && (!provider || !apiModels.length)) {
    const missing = [
      !provider && '--provider',
      !apiModels.length && '--api-model',
    ];
    const message = `Can't create a private model without ${missing.filter(Boolean).join(' and ')} in non-interactive mode.`;
    const target = { ...ctx, provider: provider ?? '<PROVIDER>' };
    const next = [
      privateInferenceStep(
        client,
        ['providers', 'discover', target.provider],
        'Find the models it serves'
      ),
      createStep(
        target,
        'Then create one',
        apiModels.length ? apiModels : ['<MODEL>']
      ),
    ];
    return reportFailure(client, json, {
      status: AGENT_STATUS.ACTION_REQUIRED,
      reason: AGENT_REASON.MISSING_ARGUMENTS,
      message,
      next,
    });
  }

  if (!(await ensureTeam(client))) return 1;
  ctx.team = await teamName(client);
  if (provider) {
    const headline = `Can't create ${bulk ? 'private models' : 'a private model'}`;
    const failed = await checkProvider(client, json, provider, headline);
    if (failed !== undefined) return failed;
  } else {
    const picked = await pickProvider(ctx);
    if (typeof picked === 'number') return picked;
    ctx.provider = picked;
  }
  if (bulk) return createMany(ctx, apiModels);

  const [apiModelId] = apiModels;
  const fields: Fields = {
    privateModelSlug: slug ?? slugFromApiModel(apiModelId),
    apiModelId,
    displayName: flags['--name'] ?? apiModelId.slice(0, 100),
    description: flags['--description'],
    contextWindow: flags['--context-window'],
    maxTokens: flags['--max-tokens'],
  };
  const inspect = step(ctx, 'Inspect it', 'inspect', fields.privateModelSlug);
  progress(client, 'Creating private model…');
  let model: PrivateModel;
  try {
    model = await createPrivateModel(client, toInput(ctx, fields));
  } catch (err) {
    return reportCreateFailure(ctx, err, [fields]);
  }
  if (json) {
    return writeJsonResult(client, {
      privateModel: withGatewayModelId(model),
      outcome: 'created',
      next: [inspect],
    });
  }
  output.stopSpinner();
  printAlignedLabel('Created', gatewayModelId(model.privateModelSlug), {
    gutter: '✓',
  });
  printAlignedLabel('Provider', ctx.provider);
  printAlignedLabel('API Model', remoteText(model.apiModelId));
  if (model.status === 'inactive') printAlignedLabel('Status', 'Inactive');
  printSteps(client, [inspect]);
  printIdentifiers(client, [model]);
  return 0;
}

async function pickProvider(ctx: Context): Promise<string | number> {
  const { client, team } = ctx;
  output.spinner('Fetching private providers…');
  let all;
  try {
    all = await listPrivateProviders(client);
  } catch (err) {
    return reportApiError(client, false, err, {
      action: 'list private providers',
      forbidden: readForbidden(team),
    });
  }
  output.stopSpinner();
  const active = all.filter(p => p.status === 'active' && !p.deleted);
  if (active.length === 1) {
    printAlignedLabel('Provider', active[0].providerSlug);
    return active[0].providerSlug;
  }
  if (!active.length) {
    return reportFailure(client, false, {
      reason: AGENT_REASON.NOT_FOUND,
      message: `Can't create a private model. ${team} has no active private providers.`,
      next: [privateInferenceStep(client, ['providers', 'list'], 'See them')],
    });
  }
  return client.input.select<string>({
    message: 'Which provider?',
    choices: active.map(p => ({
      name: remoteText(`${p.providerSlug} (${p.displayName})`),
      value: p.providerSlug,
    })),
  });
}

async function createMany(ctx: Context, apiModels: string[]) {
  const { client, json, provider, team } = ctx;
  progress(client, 'Fetching models…');
  const [existingResult, discovery] = await Promise.allSettled([
    listPrivateModels(client),
    listUpstreamModels(client, provider),
  ]);
  if (existingResult.status === 'rejected') {
    return reportApiError(client, json, existingResult.reason, {
      action: 'list private models',
      forbidden: readForbidden(team),
    });
  }
  output.stopSpinner();
  const existing = existingResult.value;
  const added = new Map(
    existing
      .filter(
        m => m.privateProviderSlug.toLowerCase() === provider.toLowerCase()
      )
      .map(m => [m.apiModelId, m.privateModelSlug])
  );
  const skipped = apiModels
    .filter(id => added.has(id))
    .map(
      (apiModelId): Planned => ({
        apiModelId,
        privateModelSlug: added.get(apiModelId) as string,
      })
    );
  for (const { apiModelId, privateModelSlug } of skipped) {
    output.warning(
      `${remoteText(apiModelId)} is already added as ${gatewayModelId(privateModelSlug)}. Skipping it.`
    );
  }
  const listStep = step(ctx, 'List them', 'list', '--provider', provider);
  if (apiModels.length && skipped.length === apiModels.length) {
    if (json) {
      return writeJsonResult(client, {
        outcome: 'unchanged',
        privateModels: [],
        failed: [],
        notAttempted: [],
        skipped,
        next: [listStep],
      });
    }
    output.print('  Every model you passed is already a private model.\n');
    printSteps(client, [listStep]);
    return 0;
  }
  let upstream: UpstreamModel[] = [];
  let warning: string | undefined;
  if (discovery.status === 'fulfilled') {
    upstream = discovery.value.models;
  } else if (!apiModels.length || isProviderBlocked(discovery.reason)) {
    return reportDiscoveryFailure(ctx, discovery.reason);
  } else {
    warning = `Couldn't read model details from ${provider}. Creating the models with their IDs only.`;
    output.warning(warning);
  }

  let selected = apiModels.filter(id => !added.has(id));
  if (!selected.length) {
    const truncated =
      discovery.status === 'fulfilled' && discovery.value.truncated;
    const picked = await pickModels(ctx, upstream, truncated, added);
    if (typeof picked === 'number') return picked;
    selected = picked;
  }
  const slugs = planModelSlugs(
    selected,
    existing.map(m => m.privateModelSlug)
  );
  const details = new Map(upstream.map(m => [m.id, m]));
  const batch: Fields[] = selected.map(apiModelId => {
    const found = details.get(apiModelId);
    return {
      privateModelSlug: slugs.get(apiModelId) as string,
      apiModelId,
      displayName: remoteText(found?.displayName || apiModelId).slice(0, 100),
      contextWindow: positive(found?.contextWindow),
      maxTokens: positive(found?.maxTokens),
    };
  });
  const count = plural(batch.length);
  output.print(`  Creating ${count}:\n`);
  printRows(
    batch.map(f => [
      gatewayModelId(f.privateModelSlug),
      remoteText(f.apiModelId),
    ])
  );

  // One at a time and never retried: a create isn't idempotent.
  const created: PrivateModel[] = [];
  const failed: Array<Planned & { code: string }> = [];
  let notAttempted: Planned[] = [];
  let lastError: unknown;
  for (const [index, fields] of batch.entries()) {
    progress(
      client,
      `Creating private models… ${index + 1} of ${batch.length}`
    );
    try {
      created.push(await createPrivateModel(client, toInput(ctx, fields)));
    } catch (err) {
      const { apiModelId, privateModelSlug } = fields;
      const code = failureCode(err);
      lastError = err;
      failed.push({ apiModelId, privateModelSlug, code });
      const sameForAll =
        BATCH_CODES.has(code) ||
        (code === 'invalid_request' &&
          (isNewType(ctx.type) || hasNewCapability(ctx.capabilities)));
      if (code === LIMIT || (index === 0 && sameForAll)) {
        notAttempted = batch.slice(index + 1).map(f => ({
          apiModelId: f.apiModelId,
          privateModelSlug: f.privateModelSlug,
        }));
        break;
      }
    }
  }
  output.stopSpinner();
  if (!created.length && new Set(failed.map(f => f.code)).size === 1) {
    return reportCreateFailure(ctx, lastError, batch);
  }

  const unknown = failed.filter(f => f.code === UNKNOWN);
  const retry = failed.filter(f => f.code !== UNKNOWN);
  const again = [...retry, ...notAttempted];
  const next: NextStep[] = [];
  if (!failed.length) next.push(listStep);
  if (unknown.length) {
    const slug = unknown[0].privateModelSlug;
    next.push(step(ctx, `Check whether ${slug} was created`, 'inspect', slug));
  }
  const full = failed.some(f => f.code === LIMIT);
  if (full) next.push(step(ctx, 'Find private models to delete', 'list'));
  if (again.length) {
    const first = full ? 'Then create' : next.length ? 'Or create' : 'Create';
    let which = notAttempted.length
      ? 'the remaining models'
      : 'the failed models again';
    let slug: string | undefined;
    // One model runs in single mode, which doesn't plan slugs.
    if (again.length === 1) {
      const taken = retry[0].code === 'private_model_exists';
      slug = taken ? '<SLUG>' : retry[0].privateModelSlug;
      which = taken
        ? 'the failed model with another slug'
        : 'the failed model again';
    }
    next.push(
      createStep(
        ctx,
        `${first} ${which}`,
        again.map(f => f.apiModelId),
        slug
      )
    );
  }
  if (json) {
    writeJsonResult(client, {
      outcome: !failed.length
        ? 'created'
        : created.length
          ? 'partial'
          : 'failed',
      privateModels: created.map(withGatewayModelId),
      failed,
      notAttempted,
      skipped,
      ...(warning
        ? { warnings: [{ reason: 'discovery_unavailable', message: warning }] }
        : {}),
      next,
    });
    if (!failed.length) return 0;
    // A bulk result that lists its failed models is the whole report: mark the
    // error as written so runWithJsonOutput adds no error document after it.
    if (client.jsonMode) client.jsonMode.errorWritten = true;
    return 1;
  }
  const createdRows = created.map(
    (m): Row => [gatewayModelId(m.privateModelSlug), remoteText(m.apiModelId)]
  );
  if (!failed.length) {
    printAlignedLabel('Created', count, { gutter: '✓' });
    printRows(createdRows);
    printSteps(client, next);
    printIdentifiers(client, created);
    return 0;
  }
  output.fatal(
    `Created ${created.length} of ${count}.${retry.length ? ` ${retry.length} failed.` : ''}${unknown.length ? ` ${unknown.length} unknown.` : ''}${notAttempted.length ? ` ${notAttempted.length} not attempted.` : ''}`
  );
  printRows(
    [
      ...failed.map(
        (f): Row => [
          f.privateModelSlug,
          f.code === LIMIT
            ? `${team} has reached its limit of private models.`
            : (FAILURE_COPY[f.code] ?? `The API returned ${f.code}.`),
        ]
      ),
      ...notAttempted.map((f): Row => [f.privateModelSlug, 'Not attempted.']),
    ],
    Infinity
  );
  printRows(createdRows.map(([id]): Row => [id, 'Created']));
  printSteps(client, next);
  return 1;
}

async function pickModels(
  ctx: Context,
  upstream: UpstreamModel[],
  truncated: boolean,
  added: Map<string, string>
): Promise<string[] | number> {
  const { client, provider } = ctx;
  if (!upstream.length) {
    return reportFailure(client, false, {
      reason: AGENT_REASON.NOT_FOUND,
      message: `Can't pick models. ${provider} doesn't list any.`,
      next: [createStep(ctx, 'Pass the model ID instead', ['<MODEL>'])],
    });
  }
  if (upstream.every(m => added.has(m.id))) {
    output.print(
      `  Every model ${provider} lists is already a private model.\n`
    );
    printSteps(client, [
      step(ctx, 'List them', 'list', '--provider', provider),
    ]);
    return 0;
  }
  if (truncated) {
    output.warning(
      `${provider} lists more than ${upstream.length.toLocaleString('en-US')} models, so some aren't shown. Pass those with --api-model.`
    );
  }
  return client.input.checkbox<string>({
    message: `Which models from ${provider}?${CHECKBOX_INSTRUCTIONS}`,
    instructions: false,
    required: true,
    pageSize: 15,
    choices: upstream.map(m => {
      const slug = added.get(m.id);
      const name =
        m.displayName && m.displayName !== m.id
          ? `${m.id} (${m.displayName})`
          : m.id;
      return {
        name: remoteText(name),
        value: m.id,
        disabled: slug ? `already added as ${gatewayModelId(slug)}` : false,
      };
    }),
  });
}

function toInput(ctx: Context, fields: Fields): CreatePrivateModelInput {
  // Fields left undefined are dropped from the request body.
  const input: CreatePrivateModelInput = {
    ...fields,
    privateProviderSlug: ctx.provider,
  };
  if (ctx.type) input.type = ctx.type as ModelType;
  if (ctx.capabilities.length) {
    input.capabilities = ctx.capabilities;
  }
  if (ctx.labels.length) input.tags = ctx.labels;
  if (ctx.inactive) input.status = 'inactive';
  return input;
}

/** A `models …` command, keeping the run's global options. */
function step(ctx: Context, when: string, ...args: string[]) {
  return privateInferenceStep(ctx.client, ['models', ...args], when);
}

/** The `models create` command for `apiModels`, with the shared options. */
function createStep(
  ctx: Context,
  when: string,
  apiModels: string[],
  slug?: string
) {
  return step(
    ctx,
    when,
    'create',
    ...(slug ? [slug] : []),
    '--provider',
    ctx.provider,
    ...apiModels.flatMap(id => [
      '--api-model',
      /^[A-Za-z0-9_./@:+-]{1,256}$/.test(id) ? id : '<MODEL>',
    ]),
    ...passed('--name', ctx.name, '<NAME>'),
    ...passed('--description', ctx.description, '<TEXT>'),
    ...passed('--context-window', ctx.contextWindow, '<NUMBER>'),
    ...passed('--max-tokens', ctx.maxTokens, '<NUMBER>'),
    ...(ctx.type ? ['--type', ctx.type] : []),
    ...ctx.capabilities.flatMap(capability =>
      passed('--capability', capability, '<CAPABILITY>')
    ),
    ...ctx.labels.flatMap(label => passed('--label', label, '<LABEL>')),
    ...(ctx.inactive ? ['--no-enable'] : [])
  );
}

function passed(
  option: string,
  value: string | number | undefined,
  placeholder: string
): string[] {
  if (value === undefined) return [];
  const text = String(value);
  return [option, remoteText(text) === text ? text : placeholder];
}

function failureCode(err: unknown): string {
  if (!isAPIError(err) || err.status >= 500) return UNKNOWN;
  if (err.status === 403) return 'forbidden';
  return typeof err.code === 'string' ? err.code : `http_${err.status}`;
}

/** Reports a create that failed the same way for every model in `batch`. */
function reportCreateFailure(ctx: Context, err: unknown, batch: Fields[]) {
  const { client, json, provider, team } = ctx;
  const [{ privateModelSlug: slug, apiModelId }] = batch;
  const one = batch.length === 1;
  const object = one ? `private model ${slug}` : plural(batch.length);
  const providers = (when: string, ...args: string[]) =>
    privateInferenceStep(client, ['providers', ...args], when);
  const known: Record<string, [string, string, ...NextStep[]]> = {
    [UNKNOWN]: [
      AGENT_REASON.UNKNOWN_OUTCOME,
      `Can't confirm whether ${object} ${one ? 'was' : 'were'} created. The API didn't respond.`,
      one
        ? step(ctx, 'Check whether it was created', 'inspect', slug)
        : step(ctx, 'Check which were created', 'list', '--provider', provider),
    ],
    private_model_exists: [
      AGENT_REASON.CONFLICT,
      `Can't create ${object}. A private model already uses that slug.`,
      createStep(ctx, 'Choose another slug', [apiModelId], '<SLUG>'),
    ],
    private_model_limit_reached: [
      AGENT_REASON.PLAN_LIMIT,
      `Can't create ${object}. ${team} has reached its limit of private models.`,
      step(ctx, 'Find private models to delete', 'list'),
    ],
    invalid_private_provider: [
      AGENT_REASON.CONFLICT,
      `Can't create ${object}. Private provider ${provider} doesn't exist or is turned off.`,
      providers('List private providers', 'list'),
      providers('Or turn it on', 'update', provider, '--enable'),
    ],
    invalid_private_model_type: [
      AGENT_REASON.CONFLICT,
      `Can't create ${object}. The connection type of ${provider} serves language models only.`,
      createStep(
        { ...ctx, type: 'language' },
        'Use --type language',
        batch.map(f => f.apiModelId),
        one ? slug : undefined
      ),
    ],
  };
  const code = failureCode(err);
  if (isAPIError(err) && code === 'invalid_request') {
    const unknownType = isNewType(ctx.type);
    const unknownCapability = hasNewCapability(ctx.capabilities);
    if (unknownType && !unknownCapability) {
      return reportTypeRejected(ctx, err, batch);
    }
    if (unknownCapability && !unknownType) {
      return reportCapabilityRejected(ctx, err, batch);
    }
  }
  if (known[code]) {
    const [reason, message, ...next] = known[code];
    return reportFailure(client, json, {
      reason,
      message,
      next,
      ...(code === UNKNOWN && {
        data: { remote: 'unknown' },
        retryable: false,
      }),
    });
  }
  return reportApiError(client, json, err, {
    action: `create ${object}`,
    forbidden: {
      message: `Your role on ${team} can't create private models.`,
      recovery: 'Ask a team owner for the Member or Owner role.',
    },
  });
}

// Every other field is checked before the request, so the API rejecting a
// request with a type the CLI doesn't know means it rejected the type.
function isNewType(type: string | undefined): boolean {
  return (
    type !== undefined && !(MODEL_TYPES as readonly string[]).includes(type)
  );
}

function hasNewCapability(capabilities: string[]): boolean {
  return capabilities.some(capability => !isKnownModelCapability(capability));
}

function reportCapabilityRejected(
  ctx: Context,
  err: APIError,
  batch: Fields[]
) {
  const [{ privateModelSlug: slug }] = batch;
  const one = batch.length === 1;
  const object = one ? `private model ${slug}` : plural(batch.length);
  const remote = err.serverMessage ? remoteText(err.serverMessage) : '';
  return reportFailure(ctx.client, ctx.json, {
    reason: AGENT_REASON.INVALID_ARGUMENTS,
    message: `Can't create ${object}. 1 input is invalid.`,
    issues: [
      {
        field: 'capability',
        message: `Use a capability the API accepts, such as ${MODEL_CAPABILITIES.join(', ')}.`,
      },
    ],
    detail: [
      ['Vercel API', remote ? `${remote} (${err.status})` : `${err.status}`],
    ],
    next: [
      createStep(
        { ...ctx, capabilities: ['<CAPABILITY>'] },
        'Use another capability',
        batch.map(f => f.apiModelId),
        one ? slug : undefined
      ),
    ],
    data: { httpStatus: err.status, ...(remote && { remoteMessage: remote }) },
  });
}

function reportTypeRejected(ctx: Context, err: APIError, batch: Fields[]) {
  const [{ privateModelSlug: slug }] = batch;
  const one = batch.length === 1;
  const object = one ? `private model ${slug}` : plural(batch.length);
  const remote = err.serverMessage ? remoteText(err.serverMessage) : '';
  return reportFailure(ctx.client, ctx.json, {
    reason: AGENT_REASON.INVALID_ARGUMENTS,
    message: `Can't create ${object}. 1 input is invalid.`,
    issues: [
      {
        field: 'type',
        message: `Use a model type the API accepts, such as ${MODEL_TYPES.join(', ')}.`,
      },
    ],
    detail: [
      ['Vercel API', remote ? `${remote} (${err.status})` : `${err.status}`],
    ],
    next: [
      createStep(
        { ...ctx, type: '<TYPE>' },
        'Use another model type',
        batch.map(f => f.apiModelId),
        one ? slug : undefined
      ),
    ],
    data: { httpStatus: err.status, ...(remote && { remoteMessage: remote }) },
  });
}

/** Writes each slug to stdout, so `slug=$(vercel … models create …)` works. */
function printIdentifiers(client: Client, created: PrivateModel[]) {
  if (client.stdout.isTTY && !client.nonInteractive) return;
  client.stdout.write(created.map(m => `${m.privateModelSlug}\n`).join(''));
}

function inRange(value: string | undefined, min: number, max: number) {
  return value === undefined || (value.length >= min && value.length <= max);
}

function isProviderBlocked(err: unknown) {
  return (
    isAPIError(err) &&
    (err.status === 403 ||
      err.code === 'private_provider_not_found' ||
      err.code === 'private_provider_inactive')
  );
}

function reportDiscoveryFailure(ctx: Context, err: unknown) {
  const { client, json, provider, team } = ctx;
  const code = isAPIError(err) ? err.code : undefined;
  const action = `list the models ${provider} serves`;
  const failure = (reason: string, message: string, next: NextStep) =>
    reportFailure(client, json, { reason, message, next: [next] });
  if (code === 'private_provider_not_found') {
    return failure(
      AGENT_REASON.NOT_FOUND,
      `Couldn't find private provider ${provider} in ${team}.`,
      privateInferenceStep(
        client,
        ['providers', 'list'],
        'List private providers'
      )
    );
  }
  if (code === 'private_provider_inactive') {
    return failure(
      AGENT_REASON.CONFLICT,
      `Can't ${action}. Private provider ${provider} is turned off.`,
      privateInferenceStep(
        client,
        ['providers', 'update', provider, '--enable'],
        'Turn it on'
      )
    );
  }
  if (typeof code !== 'string' || !code.startsWith('upstream_')) {
    return reportApiError(client, json, err, {
      action,
      forbidden: {
        message: `Your role on ${team} can't ${action}.`,
        recovery: 'Ask a team owner for the Member or Owner role.',
      },
    });
  }
  return reportFailure(client, json, {
    reason: AGENT_REASON.API_ERROR,
    message: `Couldn't ${action}. The provider's API returned an error.`,
    detail: [['Provider Error', code]],
    next: [createStep(ctx, 'Pass the model ID instead', ['<MODEL>'])],
    data: { code },
  });
}

/** Shows a spinner, only in an interactive terminal. */
function progress(client: Client, message: string) {
  if (canPromptOnTerminal(client)) output.spinner(message);
}

/** Prints at most `max` rows, then how many it left out. */
function printRows(rows: Row[], max = 5) {
  for (const [label, value] of rows.slice(0, max)) {
    printAlignedLabel(label, value);
  }
  if (rows.length > max) output.print(`  and ${rows.length - max} more\n`);
}

function plural(count: number) {
  return count === 1 ? '1 private model' : `${count} private models`;
}

function positive(value: number | undefined) {
  return value !== undefined && Number.isInteger(value) && value > 0
    ? value
    : undefined;
}
