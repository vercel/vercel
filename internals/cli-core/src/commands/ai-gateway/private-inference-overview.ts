import chalk from 'chalk';
import plural from 'pluralize';
import type Client from '../../util/client';
import output from '../../output-manager';
import { runWithJsonOutput, writeJsonResult } from '../../util/json-output';
import table from '../../util/output/table';
import { remoteText } from '../../util/output/remote-text';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import {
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
  routeUnknownSubcommand,
  teamName,
} from '../../util/ai-gateway/private-inference-output';
import { AiGatewayPrivateInferenceOverviewTelemetryClient } from '../../util/telemetry/commands/ai-gateway/private-inference-overview';
import { privateInferenceSubcommand } from './command';

const HEADERS = ['Provider', 'Model ID', 'API Model', 'Status'];

export default function overview(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => showOverview(client, argv, true))
    : showOverview(client, argv, false);
}

async function showOverview(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewayPrivateInferenceOverviewTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });
  const parsed = parseLeafArguments(
    client,
    json,
    argv,
    privateInferenceSubcommand.options
  );
  if (typeof parsed === 'number') {
    return parsed;
  }
  telemetry.trackCliFlagJson(parsed.flags['--json']);

  if (parsed.args.length > 0) {
    return routeUnknownSubcommand(
      client,
      ['private-inference'],
      parsed.args[0]
    );
  }
  if (!(await ensureTeam(client))) {
    return 1;
  }
  const team = await teamName(client);

  if (!client.nonInteractive) {
    output.spinner('Fetching private providers and models…');
  }
  let providers: PrivateProvider[];
  let models: PrivateModel[];
  try {
    [providers, models] = await Promise.all([
      listPrivateProviders(client),
      listPrivateModels(client),
    ]);
  } catch (err) {
    return reportApiError(client, json, err, {
      action: 'list private providers and models',
      forbidden: readForbidden(team),
    });
  }
  output.stopSpinner();

  const listed = models
    .map(withGatewayModelId)
    .sort((a, b) => bySlug(a.privateModelSlug, b.privateModelSlug));
  const privateProviders = [...providers]
    .sort((a, b) => bySlug(a.providerSlug, b.providerSlug))
    .map(provider => ({
      ...provider,
      privateModels: listed.filter(
        model => model.privateProviderSlug === provider.providerSlug
      ),
    }));
  const known = new Set(providers.map(provider => provider.providerSlug));
  // The API shouldn't return a model whose provider it doesn't list; such a
  // model still shows, after the providers, under the slug it names.
  const withoutProvider = listed
    .filter(model => !known.has(model.privateProviderSlug))
    .sort((a, b) => bySlug(a.privateProviderSlug, b.privateProviderSlug));

  if (json) {
    return writeJsonResult(client, {
      privateProviders,
      privateModelsWithoutProvider: withoutProvider,
    });
  }
  if (listed.length === 0 && providers.length === 0) {
    output.print(`  No private providers in ${team}.\n`);
    printSteps(client, [
      privateInferenceStep(
        client,
        ['providers', 'create', '<SLUG>', '--base-url', '<URL>'],
        'Create one'
      ),
    ]);
    if (!client.stdout.isTTY) {
      client.stdout.write(formatTable(client, HEADERS, []));
    }
    return 0;
  }

  const groups = [
    ...privateProviders.map(provider => ({
      slug: provider.providerSlug,
      heading: [
        ...(provider.displayName === provider.providerSlug
          ? []
          : [remoteText(provider.displayName)]),
        provider.compat,
        remoteText(provider.baseUrl),
        formatStatus(provider.status),
      ].join(' · '),
      models: provider.privateModels,
    })),
    ...[...new Set(withoutProvider.map(m => m.privateProviderSlug))].map(
      slug => ({
        slug,
        heading: 'not in the providers list',
        models: withoutProvider.filter(m => m.privateProviderSlug === slug),
      })
    ),
  ];

  if (!client.stdout.isTTY) {
    const rows = groups.flatMap(({ slug, models }) =>
      models.length === 0
        ? [[slug, '', '', '']]
        : models.map(model => [
            slug,
            model.gatewayModelId,
            model.apiModelId,
            formatStatus(model.status),
          ])
    );
    client.stdout.write(formatTable(client, HEADERS, rows));
    return 0;
  }

  const modelCount = listed.length
    ? plural('private model', listed.length, true)
    : 'no private models';
  output.print(
    `  ${plural('private provider', providers.length, true)} and ${modelCount} in ${team}\n\n`
  );
  const modelRows = groups.flatMap(({ models }) =>
    models.map(model => [
      model.gatewayModelId,
      remoteText(model.apiModelId),
      formatStatus(model.status),
    ])
  );
  const lines = modelRows.length
    ? table(modelRows, { hsep: 4 }).split('\n')
    : [];
  let line = 0;
  const blocks = groups.map(({ slug, heading, models }) => {
    const rows = models.length
      ? lines.slice(line, line + models.length)
      : ['No private models.'];
    line += models.length;
    return [
      `  ${chalk.bold(slug)} · ${heading}`,
      ...rows.map(row => `    ${row.trimEnd()}`),
    ].join('\n');
  });
  client.stdout.write(`${blocks.join('\n\n')}\n`);
  return 0;
}
