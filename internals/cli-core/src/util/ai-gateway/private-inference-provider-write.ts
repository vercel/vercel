import type Client from '../client';
import output from '../../output-manager';
import type { CommandOption } from '../../commands/help';
import { AGENT_REASON } from '../agent-output-constants';
import { canPromptOnTerminal } from '../can-prompt';
import { isAPIError, type APIError } from '../errors-ts';
import { writeJsonResult } from '../json-output';
import { readOnOffOption } from '../on-off-option';
import { formatAlignedLabel } from '../output/print-aligned-label';
import { remoteText } from '../output/remote-text';
import {
  CONNECTION_TYPES,
  isSafeBaseUrl,
  isValidPrivateSlug,
  maskedApiKey,
  type PrivateProvider,
  type UpdatePrivateProviderInput,
} from './private-inference';
import { readApiKeyOption } from './private-inference-api-key';
import { formatConnectionType } from './private-inference-inspect';
import {
  formatStatus,
  parseLeafArguments,
  printSteps,
  privateInferenceStep,
  reportApiError,
  reportFailure,
  reportUsageError,
  teamName,
  type Failure,
} from './private-inference-output';

export const BASE_URL_RULE =
  'Use an https URL with no credentials, on port 443 or no port.';

const KNOWN_CONNECTION_TYPES = `${CONNECTION_TYPES.slice(0, -1).join(', ')}, or ${CONNECTION_TYPES[CONNECTION_TYPES.length - 1]}`;

export type ProviderFlags = Partial<
  Record<
    '--base-url' | '--connection-type' | '--api-key' | '--name' | '--icon-url',
    string
  > &
    Record<
      '--zdr' | '--no-zdr' | '--enable' | '--no-enable' | '--json',
      boolean
    >
>;

const RULES: Array<[keyof ProviderFlags, (value: string) => boolean, string]> =
  [
    ['--base-url', isSafeBaseUrl, BASE_URL_RULE],
    [
      '--connection-type',
      value => /^[a-z0-9][a-z0-9-]*$/.test(value),
      'Use lowercase letters, numbers, and hyphens, such as openai or anthropic.',
    ],
    [
      '--name',
      value => /^(?=.*\S).{1,100}$/s.test(value),
      'Use 1-100 characters.',
    ],
    [
      '--icon-url',
      value => /^https:\/\/[^\s/]+/.test(value),
      'Use an https URL.',
    ],
  ];

/** Checks a create or update before any request; returns its input or an exit code. */
export async function readProviderInput(
  client: Client,
  json: boolean,
  argv: string[],
  verb: 'create' | 'update',
  command: { options: ReadonlyArray<CommandOption> },
  telemetry: {
    trackInput(slug: string | undefined, flags: ProviderFlags): void;
  }
) {
  const parsed = parseLeafArguments(client, json, argv, command.options);
  if (typeof parsed === 'number') return parsed;
  const { args } = parsed;
  const flags = parsed.flags as ProviderFlags;
  const [slug] = args;
  telemetry.trackInput(slug, flags);
  const usage = (message: string, issues?: Failure['issues']) =>
    reportUsageError(client, json, ['providers', verb], { message, issues });
  if (args.length !== 1 || !isValidPrivateSlug(slug)) {
    return usage(
      !slug
        ? `Can't ${verb} a private provider without its slug.`
        : args.length > 1
          ? `vercel ai-gateway private-inference providers ${verb} takes one slug. Got ${args.length} arguments.`
          : `Can't ${verb} the private provider. A slug uses 1-64 letters, numbers, underscores, periods, and hyphens.`
    );
  }
  const valued = presenceOptionWithValue(argv, command.options);
  if (valued) return usage(valued);
  const enable = readOnOffOption(client, flags, {
    on: '--enable',
    off: '--no-enable',
  });
  if ('error' in enable) return usage(enable.error);
  const zdr = readOnOffOption(client, flags, { on: '--zdr', off: '--no-zdr' });
  if ('error' in zdr) return usage(zdr.error);
  const issues = RULES.filter(([option, valid]) => {
    const value = flags[option];
    return typeof value === 'string' && !valid(value);
  }).map(([option, , message]) => ({ field: option.slice(2), message }));
  if (issues.length) {
    const count =
      issues.length === 1 ? '1 option is' : `${issues.length} options are`;
    return usage(
      `Can't ${verb} private provider ${slug}. ${count} invalid.`,
      issues
    );
  }
  const key = await readApiKeyOption(client, flags['--api-key'], {
    verb,
    slug,
  });
  if ('failure' in key) return reportFailure(client, json, key.failure);
  const status = enable.value === false ? 'inactive' : 'active';
  const changes: UpdatePrivateProviderInput = Object.fromEntries(
    Object.entries({
      displayName: flags['--name'],
      baseUrl: flags['--base-url'],
      compat: flags['--connection-type'],
      credentials: key.apiKey,
      iconUrl: flags['--icon-url'],
      zeroDataRetention: zdr.value,
      status: enable.value === undefined ? undefined : status,
    }).filter(([, value]) => value !== undefined)
  );
  return { slug, flags, changes };
}

// The parser reads `--zdr=false` as `--zdr`, so `rejectsValue` options refuse any value.
function presenceOptionWithValue(
  argv: string[],
  options: ReadonlyArray<CommandOption>
): string | undefined {
  const names = options.map(option => `--${option.name}`);
  const rejecting = options
    .filter(option => option.rejectsValue)
    .map(option => `--${option.name}`);
  for (const token of argv) {
    if (token === '--') break;
    const name = token.split('=')[0];
    if (token.includes('=') && rejecting.includes(name)) {
      const on = name.replace(/^--no-/, '--');
      const off = `--no-${on.slice(2)}`;
      return names.includes(on) && names.includes(off)
        ? `${name} doesn't take a value. Use ${on} or ${off}.`
        : `${name} doesn't take a value. Pass it on its own, or leave it out.`;
    }
  }
  return undefined;
}

const ROWS: Array<[keyof PrivateProvider, string]> = [
  ['displayName', 'Name'],
  ['compat', 'Connection Type'],
  ['baseUrl', 'Base URL'],
  ['iconUrl', 'Icon URL'],
  ['lastFourChars', 'API Key'],
  ['zeroDataRetention', 'Zero Data Retention'],
  ['status', 'Status'],
];

function formatField(provider: PrivateProvider, field: keyof PrivateProvider) {
  const value = provider[field];
  if (field === 'compat') return formatConnectionType(String(value));
  if (field === 'lastFourChars') return maskedApiKey(provider.lastFourChars);
  if (field === 'zeroDataRetention') return value ? 'On' : 'Off';
  if (field === 'status') return formatStatus(provider.status);
  return remoteText(String(value ?? ''));
}

/** The receipt and next step, plus the slug on stdout, or the JSON result. */
export function printProviderResult(
  client: Client,
  json: boolean,
  outcome: 'created' | 'updated',
  provider: PrivateProvider,
  fields: Array<keyof PrivateProvider>,
  next: [args: string[], when: string]
): number {
  output.stopSpinner();
  const slug = provider.providerSlug;
  const step = privateInferenceStep(client, ...next);
  if (json) {
    // A response never needs to carry the key back, so none is passed on.
    const { credentials: _, ...privateProvider } =
      provider as PrivateProvider & { credentials?: unknown };
    const inspect = ['providers', 'inspect', slug];
    return writeJsonResult(client, {
      outcome,
      privateProvider,
      next: step.argv.includes('inspect')
        ? [step]
        : [step, privateInferenceStep(client, inspect, 'Inspect it')],
    });
  }
  const labelWidth = fields.includes('zeroDataRetention') ? 20 : 16;
  const verb = outcome === 'created' ? 'Created' : 'Updated';
  output.print(
    `${formatAlignedLabel(verb, slug, { gutter: '✓', labelWidth })}\n`
  );
  for (const [field, label] of ROWS.filter(([field]) =>
    fields.includes(field)
  )) {
    const value = formatField(provider, field);
    output.print(`${formatAlignedLabel(label, value, { labelWidth })}\n`);
  }
  printSteps(client, [step]);
  if (!client.stdout.isTTY || !canPromptOnTerminal(client)) {
    client.stdout.write(`${slug}\n`);
  }
  return 0;
}

function rejectedOption(
  err: APIError,
  changes: UpdatePrivateProviderInput
): { field: string; message: string } | undefined {
  if (err.status !== 400) return undefined;
  if (err.code === 'invalid_base_url') {
    return {
      field: 'base-url',
      message:
        'Use an https URL on a public host, not one that resolves to a private, loopback, or link-local address.',
    };
  }
  const known = (CONNECTION_TYPES as readonly string[]).includes(
    changes.compat ?? ''
  );
  if (err.code === 'invalid_request' && changes.compat && !known) {
    return {
      field: 'connection-type',
      message: `Use a connection type the API accepts, such as ${KNOWN_CONNECTION_TYPES}.`,
    };
  }
  return undefined;
}

/** Maps API failures to CLI copy, without the API's message when the key was sent. */
export async function reportProviderWriteError(
  client: Client,
  json: boolean,
  err: unknown,
  verb: 'create' | 'update',
  slug: string,
  changes: UpdatePrivateProviderInput
): Promise<number> {
  const object = `private provider ${slug}`;
  const fail = (failure: Failure) => reportFailure(client, json, failure);
  const step = (args: string[], when: string) =>
    privateInferenceStep(client, ['providers', ...args], when);
  if (!isAPIError(err) || err.status >= 500) {
    const cause = isAPIError(err)
      ? 'The API failed to respond.'
      : 'The request failed.';
    return fail({
      reason: AGENT_REASON.UNKNOWN_OUTCOME,
      message: `Can't confirm whether ${object} was ${verb}d. ${cause}`,
      retryable: false,
      next: [step(['inspect', slug], `Check whether it was ${verb}d first`)],
      data: {
        remote: 'unknown',
        httpStatus: isAPIError(err) ? err.status : null,
      },
    });
  }
  const rejected = rejectedOption(err, changes);
  if (rejected) {
    const remote =
      !changes.credentials && err.serverMessage
        ? remoteText(err.serverMessage)
        : '';
    return reportUsageError(client, json, ['providers', verb], {
      message: `Can't ${verb} ${object}. 1 option is invalid.`,
      issues: [rejected],
      detail: remote ? [['Vercel API', `${remote} (${err.status})`]] : [],
      data: {
        httpStatus: err.status,
        ...(remote && { remoteMessage: remote }),
      },
    });
  }
  const team = await teamName(client);
  const list = step(['list'], 'List private providers');
  if (err.code === 'private_provider_not_found' || err.status === 404) {
    const message = `Couldn't find ${object} in ${team}.`;
    return fail({ reason: AGENT_REASON.NOT_FOUND, message, next: [list] });
  }
  if (err.code === 'private_provider_exists') {
    return fail({
      reason: AGENT_REASON.CONFLICT,
      message: `Can't create ${object}. It already exists in ${team}.`,
      next: [
        step(['update', slug, '--api-key', '-'], 'Replace its API key instead'),
      ],
    });
  }
  if (err.code === 'private_provider_limit_reached') {
    return fail({
      reason: AGENT_REASON.PLAN_LIMIT,
      message: `Can't create ${object}. ${team} has reached its limit of private providers.`,
      next: [{ ...list, when: 'Find private providers to delete' }],
    });
  }
  if ([401, 403, 429].includes(err.status) || !changes.credentials) {
    return reportApiError(client, json, err, {
      action: `${verb} ${object}`,
      forbidden: {
        message: `Your role on ${team} can't ${verb} private providers.`,
        recovery: 'Ask a team owner for a role that can, such as Member.',
      },
    });
  }
  return fail({
    reason: AGENT_REASON.API_ERROR,
    message: `Couldn't ${verb} ${object}. The API rejected its settings.`,
    data: { httpStatus: err.status },
  });
}
