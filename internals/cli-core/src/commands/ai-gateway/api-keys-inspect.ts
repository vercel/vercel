import chalk from 'chalk';
import table from '../../util/output/table';
import type Client from '../../util/client';
import {
  getApiKeyWithQuota,
  type ApiKey,
  type ApiKeyQuotaLookup,
  type ApiKeyWithQuota,
} from '../../util/ai-gateway/api-keys';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import output from '../../output-manager';
import { AiGatewayApiKeysInspectTelemetryClient } from '../../util/telemetry/commands/ai-gateway/api-keys-inspect';
import { inspectSubcommand } from './command';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { getCommandName } from '../../util/pkg-name';
import { validateJsonOutput } from '../../util/output-format';
import { renderResource } from '../../util/ai-gateway/output';
import {
  listScopeBudgetDefaults,
  formatBudgetCap,
  type ScopeBudgetDefault,
} from '../../util/ai-gateway/budgets';

export default async function inspect(client: Client, argv: string[]) {
  const telemetry = new AiGatewayApiKeysInspectTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(inspectSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }
  const { args, flags: opts } = parsedArgs;

  const [id] = args;
  telemetry.trackCliArgumentId(id);
  telemetry.trackCliOptionFormat(opts['--format']);
  telemetry.trackCliFlagJson(opts['--json']);

  const formatResult = validateJsonOutput(opts);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }

  if (!id) {
    output.error(
      `${getCommandName('ai-gateway api-keys inspect <id>')} expects an API key id.`
    );
    return 2;
  }

  if (!(await ensureTeam(client))) {
    return 1;
  }

  // Name the api-key default instead of "budget none"; JSON stays the raw key
  // plus `quotaLookup`. `null` means the defaults couldn't be read.
  let keyDefault: ScopeBudgetDefault | null | undefined;
  if (!formatResult.jsonOutput) {
    keyDefault = await listScopeBudgetDefaults(client).then(
      defaults =>
        defaults.find(d => d.scopeType === 'api-key' && d.active !== false),
      () => null
    );
  }

  return renderResource<ApiKeyWithQuota>(client, {
    asJson: formatResult.jsonOutput,
    spinnerText: 'Fetching API key',
    fetch: () => getApiKeyWithQuota(client, id),
    toJSON: ({ apiKey, quotaLookup }) => ({ apiKey, quotaLookup }),
    isEmpty: () => false,
    emptyMessage: '',
    header: ({ apiKey }) => `API key ${chalk.bold(apiKey.name || apiKey.id)}`,
    renderTable: ({ apiKey, quotaLookup }) =>
      printApiKeyDetails(apiKey, quotaLookup, keyDefault),
  });
}

function dim(value: string) {
  return chalk.gray(value);
}

function yesNo(value: boolean) {
  return value ? 'yes' : 'no';
}

function printApiKeyDetails(
  apiKey: ApiKey,
  quotaLookup: ApiKeyQuotaLookup | undefined,
  keyDefault?: ScopeBudgetDefault | null
) {
  const rows: string[][] = [
    ['id', apiKey.id],
    ['name', apiKey.name || dim('–')],
    ['key', apiKey.partialKey ? `…${apiKey.partialKey}` : dim('–')],
    ['token pass', yesNo(apiKey.metadata?.tokenPass ?? false)],
    ['purpose', apiKey.purpose],
    ['project', apiKey.projectId ?? dim('all projects')],
    [
      'created',
      apiKey.createdAt ? new Date(apiKey.createdAt).toLocaleString() : dim('–'),
    ],
    [
      'last used',
      apiKey.activeAt
        ? new Date(apiKey.activeAt).toLocaleString()
        : dim('never'),
    ],
    [
      'expires',
      apiKey.expiresAt
        ? new Date(apiKey.expiresAt).toLocaleString()
        : dim('never'),
    ],
    ['created by', apiKey.createdBy || dim('–')],
  ];

  if (apiKey.metadata?.zdr?.enableNonZdrModels) {
    rows.push(['zdr exempt', 'yes']);
  }

  if (apiKey.metadata?.bypassAll) {
    rows.push(['bypass all settings', 'yes']);
  }

  const quota = apiKey.quota;
  if (quota) {
    rows.push(
      ['budget', formatBudgetCap(quota.limitAmount, quota.refreshPeriod)],
      ['spend', `$${quota.currentSpend}`],
      ['byok spend', `$${quota.currentByokSpend}`],
      ['include byok', yesNo(quota.includeByokInQuota)],
      [
        'alerts',
        quota.alertThresholds && quota.alertThresholds.length > 0
          ? quota.alertThresholds.map(threshold => `${threshold}%`).join(', ')
          : dim('none'),
      ],
      ['active', yesNo(quota.active)]
    );
  } else if (quotaLookup !== 'ok' || keyDefault === null) {
    // The key's budget or the defaults couldn't be read, so neither "none"
    // nor a default is known to apply.
    rows.push(['budget', dim('unknown (could not be read)')]);
  } else if (keyDefault) {
    rows.push([
      'budget',
      `${formatBudgetCap(keyDefault.limitAmount, keyDefault.refreshPeriod)} ${dim('(default)')}`,
    ]);
  } else {
    rows.push(['budget', dim('none')]);
  }

  return `${table(
    rows.map(([label, value]) => [dim(label), value]),
    { align: ['l', 'l'], hsep: 4 }
  ).replace(/^/gm, '  ')}\n\n`;
}
