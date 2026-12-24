import plural from 'pluralize';
import type Client from '../../util/client';
import output from '../../output-manager';
import { runWithJsonOutput, writeJsonResult } from '../../util/json-output';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import {
  listPrivateProviders,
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
  reportUsageError,
  teamName,
} from '../../util/ai-gateway/private-inference-output';
import { AiGatewayPrivateInferenceProvidersListTelemetryClient } from '../../util/telemetry/commands/ai-gateway/private-inference-providers-list';
import { privateInferenceProvidersListSubcommand } from './command';

const HEADERS = ['Slug', 'Name', 'Connection Type', 'Base URL', 'Status'];

export default function list(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => listProviders(client, argv, true))
    : listProviders(client, argv, false);
}

async function listProviders(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewayPrivateInferenceProvidersListTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });
  const parsed = parseLeafArguments(
    client,
    json,
    argv,
    privateInferenceProvidersListSubcommand.options
  );
  if (typeof parsed === 'number') {
    return parsed;
  }
  telemetry.trackCliFlagJson(parsed.flags['--json']);

  if (parsed.args.length > 0) {
    return reportUsageError(client, json, ['providers', 'list'], {
      message:
        'vercel ai-gateway private-inference providers list takes no arguments.',
    });
  }
  if (!(await ensureTeam(client))) {
    return 1;
  }
  const team = await teamName(client);

  if (!client.nonInteractive) {
    output.spinner('Fetching private providers…');
  }
  let providers: PrivateProvider[];
  try {
    providers = await listPrivateProviders(client);
  } catch (err) {
    return reportApiError(client, json, err, {
      action: 'list private providers',
      forbidden: readForbidden(team),
    });
  }
  output.stopSpinner();
  providers = [...providers].sort((a, b) =>
    bySlug(a.providerSlug, b.providerSlug)
  );

  if (json) {
    return writeJsonResult(client, { privateProviders: providers });
  }
  if (providers.length === 0) {
    output.print(`  No private providers in ${team}.\n`);
    printSteps(client, [
      privateInferenceStep(
        client,
        ['providers', 'create', '<SLUG>', '--base-url', '<URL>'],
        'Create one'
      ),
    ]);
  } else if (client.stdout.isTTY) {
    output.print(
      `  ${plural('private provider', providers.length, true)} in ${team}\n\n`
    );
  }
  if (providers.length > 0 || !client.stdout.isTTY) {
    client.stdout.write(
      formatTable(
        client,
        HEADERS,
        providers.map(provider => [
          provider.providerSlug,
          provider.displayName,
          provider.compat,
          provider.baseUrl,
          formatStatus(provider.status),
        ])
      )
    );
  }
  return 0;
}
