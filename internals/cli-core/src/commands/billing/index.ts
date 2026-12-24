import type Client from '../../util/client';
import {
  isArgumentError,
  parseArguments,
  takeCommand,
} from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import getSubcommand from '../../util/get-subcommand';
import { getCommandNamePlain } from '../../util/pkg-name';
import { withGlobalFlags } from '../../util/agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { writeJsonError } from '../../util/observability/jsonl';
import { getCommandAliases } from '..';
import type { Command } from '../help';
import { printUnknownCommand } from '../print-command-help';
import { warnDeprecatedSubcommand } from '../../util/warn-deprecated-subcommand';
import { BillingTelemetryClient } from '../../util/telemetry/commands/billing';
import * as commands from './command';
import list from './invoices-list';
import inspect from './invoices-inspect';
import download from './invoices-download';
import upcoming from './invoices-upcoming';
import overview from './overview';
import * as api from './invoices-api';
import {
  DEPRECATED_BUDGET_ACTIONS,
  alertsSubcommand,
  budgetCommand,
  inspectSubcommand as budgetsInspectSubcommand,
  listSubcommand as budgetsListSubcommand,
  removeSubcommand,
  setSubcommand,
} from '../budget/command';
import { usageCommand } from '../usage/command';

type Run = (client: Client, argv: string[]) => Promise<number>;
type Routes = Array<[Command, Run]>;

const INVOICES: Routes = [
  [commands.invoicesListSubcommand, list],
  [commands.invoicesInspectSubcommand, inspect],
  [commands.invoicesUpcomingSubcommand, upcoming],
  [commands.invoicesDownloadSubcommand, download],
];

/** Runs a budget action from `../budget`, loaded when it runs. */
const budgetAction =
  (load: () => Promise<{ default: Run }>): Run =>
  async (client, argv) =>
    (await load()).default(client, argv);

const BUDGETS: Routes = [
  [budgetsListSubcommand, budgetAction(() => import('../budget/list'))],
  [budgetsInspectSubcommand, budgetAction(() => import('../budget/inspect'))],
  [setSubcommand, budgetAction(() => import('../budget/set'))],
  [removeSubcommand, budgetAction(() => import('../budget/remove'))],
  [alertsSubcommand, budgetAction(() => import('../budget/alerts'))],
];

const ROOT: Routes = [
  [
    commands.invoicesSubcommand,
    (client, argv) => route(client, argv, INVOICES, ['billing', 'invoices']),
  ],
  [commands.overviewSubcommand, overview],
  [
    usageCommand,
    async (client, argv) => (await import('../usage')).default(client, argv),
  ],
  [
    budgetCommand,
    (client, argv) =>
      route(
        client,
        argv,
        BUDGETS,
        ['billing', 'budgets'],
        DEPRECATED_BUDGET_ACTIONS
      ),
  ],
];

const routingFlags = getFlagsSpecification(allOptions(commands.billingCommand));

function allOptions(command: Command): Command['options'] {
  return [
    ...command.options,
    ...(command.subcommands ?? []).flatMap(allOptions),
  ];
}

export default async function billing(client: Client): Promise<number> {
  try {
    const group = takeCommand(client.argv.slice(2), routingFlags);
    return await route(client, group.args, ROOT, ['billing']);
  } catch (err) {
    return api.reportError(client, err, isArgumentError(err) ? 2 : 1);
  }
}

/** Runs the named subcommand. The first route is the default. */
async function route(
  client: Client,
  argv: string[],
  routes: Routes,
  path: string[],
  /** Deprecated aliases, mapped to the subcommand name the warning teaches. */
  deprecated: Readonly<Record<string, string>> = {}
): Promise<number> {
  const config = Object.fromEntries(
    routes.map(([command]) => [command.name, getCommandAliases(command)])
  );
  const selected = takeCommand(argv, routingFlags);
  const { subcommand, subcommandOriginal } = getSubcommand(
    selected.command ? [selected.command] : [],
    config
  );
  if (!subcommand && selected.command && !selected.command.startsWith('-')) {
    const message = `Unknown command ${selected.command} for ${getCommandNamePlain(path.join(' '))}.`;
    if (api.isJsonOutput(client)) {
      const command = withGlobalFlags(client, `${path.join(' ')} --help`);
      return writeJsonError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.UNKNOWN_COMMAND,
          message,
          next: [{ command, when: 'See all commands' }],
        },
        2
      );
    }
    printUnknownCommand(client, selected.command, path);
    return 2;
  }
  const [command, run] =
    routes.find(([command]) => command.name === subcommand) ?? routes[0];
  if (subcommand) {
    // The routing flags pool every subcommand's options; reject the ones the
    // selected subcommand doesn't take, on either side of it, here, where
    // errors respect `--json`.
    parseArguments(selected.args, getFlagsSpecification(allOptions(command)));
  }
  new BillingTelemetryClient({
    opts: { store: client.telemetryEventStore },
  }).trackSubcommand(command.name, subcommandOriginal);
  const replacement = deprecated[subcommandOriginal];
  if (replacement) {
    warnDeprecatedSubcommand(
      client,
      [...path, subcommandOriginal].join(' '),
      [...path, replacement].join(' ')
    );
  }
  return run(client, subcommand ? selected.args : argv);
}
