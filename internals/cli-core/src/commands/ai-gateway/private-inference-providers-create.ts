import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { canPromptOnTerminal } from '../../util/can-prompt';
import { runWithJsonOutput } from '../../util/json-output';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import {
  CONNECTION_TYPES,
  DEFAULT_CONNECTION_TYPE,
  createPrivateProvider,
  isSafeBaseUrl,
  type ConnectionType,
} from '../../util/ai-gateway/private-inference';
import { promptApiKey } from '../../util/ai-gateway/private-inference-api-key';
import { CONNECTION_TYPE_LABELS } from '../../util/ai-gateway/private-inference-inspect';
import {
  printSteps,
  privateInferenceStep,
  reportFailure,
} from '../../util/ai-gateway/private-inference-output';
import {
  BASE_URL_RULE,
  printProviderResult,
  readProviderInput,
  reportProviderWriteError,
} from '../../util/ai-gateway/private-inference-provider-write';
import { AiGatewayPrivateInferenceProvidersCreateTelemetryClient } from '../../util/telemetry/commands/ai-gateway/private-inference-providers-create';
import { privateInferenceProvidersCreateSubcommand } from './command';

export default function create(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => createProvider(client, argv, true))
    : createProvider(client, argv, false);
}

async function createProvider(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewayPrivateInferenceProvidersCreateTelemetryClient(
    { opts: { store: client.telemetryEventStore } }
  );
  const input = await readProviderInput(
    client,
    json,
    argv,
    'create',
    privateInferenceProvidersCreateSubcommand,
    telemetry
  );
  if (typeof input === 'number') return input;
  const { slug, flags, changes } = input;

  // A value typed at a prompt is replayed as a placeholder, the key as stdin.
  const replay = (baseUrl: string, compat?: ConnectionType) => [
    ...['providers', 'create', slug, '--base-url', baseUrl],
    ...(compat ? ['--connection-type', compat] : []),
    ...(changes.displayName ? ['--name', changes.displayName] : []),
    ...(changes.iconUrl ? ['--icon-url', changes.iconUrl] : []),
    ...(flags['--zdr'] ? ['--zdr'] : []),
    ...(flags['--no-enable'] ? ['--no-enable'] : []),
    ...['--api-key', '-'],
  ];
  const interactive = canPromptOnTerminal(client);
  const missing = [
    ...(changes.baseUrl ? [] : ['--base-url']),
    ...(changes.credentials ? [] : ['--api-key']),
  ];
  if (missing.length && !interactive) {
    return reportFailure(client, json, {
      status: AGENT_STATUS.ACTION_REQUIRED,
      reason: AGENT_REASON.MISSING_ARGUMENTS,
      message: `Can't create private provider ${slug} without ${missing.join(' and ')} in non-interactive mode.`,
      next: [
        privateInferenceStep(
          client,
          replay(changes.baseUrl ?? '<URL>', changes.compat),
          'Pass the base URL and pipe the API key to stdin'
        ),
      ],
    });
  }

  if (!(await ensureTeam(client))) return 1;
  const prompted = missing.length > 0 || !changes.compat;
  const baseUrl =
    changes.baseUrl ??
    (
      await client.input.text({
        message: 'Base URL?',
        validate: value => isSafeBaseUrl(value.trim()) || BASE_URL_RULE,
      })
    ).trim();
  const compat =
    changes.compat ??
    (!interactive
      ? DEFAULT_CONNECTION_TYPE
      : await client.input.select<ConnectionType>({
          message: 'Connection type?',
          choices: CONNECTION_TYPES.map(value => ({
            name: `${CONNECTION_TYPE_LABELS[value]}${value === DEFAULT_CONNECTION_TYPE ? ' (default)' : ''}`,
            value,
          })),
          default: DEFAULT_CONNECTION_TYPE,
        }));
  const credentials = changes.credentials ?? (await promptApiKey(client));

  if (interactive) output.spinner('Creating private provider…');
  let provider;
  try {
    provider = await createPrivateProvider(client, {
      providerSlug: slug,
      displayName: slug,
      ...changes,
      baseUrl,
      compat,
      credentials,
    });
  } catch (err) {
    return reportProviderWriteError(client, json, err, 'create', slug, {
      compat,
      credentials,
    });
  }
  const exitCode = printProviderResult(
    client,
    json,
    'created',
    provider,
    [
      ...(provider.displayName !== slug ? (['displayName'] as const) : []),
      'compat',
      'baseUrl',
      'lastFourChars',
      ...(provider.zeroDataRetention ? (['zeroDataRetention'] as const) : []),
      'status',
    ],
    provider.status === 'active'
      ? [['providers', 'discover', slug], 'Find the models it serves']
      : [
          ['providers', 'update', slug, '--enable'],
          'Turn it on to discover and serve its models',
        ]
  );
  if (prompted && interactive) {
    const again = replay(changes.baseUrl ?? '<URL>', compat);
    printSteps(client, [
      privateInferenceStep(client, again, 'Run this again without prompts'),
    ]);
  }
  return exitCode;
}
