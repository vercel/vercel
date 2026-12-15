import type Client from '../../util/client';
import output from '../../output-manager';
import { canPromptOnTerminal } from '../../util/can-prompt';
import { runWithJsonOutput } from '../../util/json-output';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import {
  updatePrivateProvider,
  type PrivateProvider,
} from '../../util/ai-gateway/private-inference';
import { reportUsageError } from '../../util/ai-gateway/private-inference-output';
import {
  printProviderResult,
  readProviderInput,
  reportProviderWriteError,
} from '../../util/ai-gateway/private-inference-provider-write';
import { AiGatewayPrivateInferenceProvidersUpdateTelemetryClient } from '../../util/telemetry/commands/ai-gateway/private-inference-providers-update';
import { privateInferenceProvidersUpdateSubcommand } from './command';

export default function update(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => updateProvider(client, argv, true))
    : updateProvider(client, argv, false);
}

async function updateProvider(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewayPrivateInferenceProvidersUpdateTelemetryClient(
    { opts: { store: client.telemetryEventStore } }
  );
  const input = await readProviderInput(
    client,
    json,
    argv,
    'update',
    privateInferenceProvidersUpdateSubcommand,
    telemetry
  );
  if (typeof input === 'number') return input;
  const { slug, changes } = input;
  if (Object.keys(changes).length === 0) {
    return reportUsageError(client, json, ['providers', 'update'], {
      message: `Can't update private provider ${slug} without a change. Pass at least one option.`,
    });
  }

  if (!(await ensureTeam(client))) return 1;
  if (canPromptOnTerminal(client)) {
    output.spinner('Updating private provider…');
  }
  let provider;
  try {
    provider = await updatePrivateProvider(client, slug, changes);
  } catch (err) {
    return reportProviderWriteError(client, json, err, 'update', slug, changes);
  }
  // The receipt shows each changed field; a new key only as its last four.
  const fields = Object.keys(changes).map(field =>
    field === 'credentials' ? 'lastFourChars' : (field as keyof PrivateProvider)
  );
  const reconnected =
    changes.baseUrl || changes.compat || changes.credentials || changes.status;
  return printProviderResult(
    client,
    json,
    'updated',
    provider,
    fields,
    reconnected && provider.status === 'active'
      ? [['providers', 'discover', slug], 'Check the models it serves now']
      : [['providers', 'inspect', slug], 'See all its settings']
  );
}
