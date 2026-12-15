import plural from 'pluralize';
import type Client from '../../util/client';
import {
  listBudgets,
  budgetJson,
  type Budget,
  type BudgetOwner,
  ownerJson,
} from '../../util/budget/api';
import {
  printBudgetsTable,
  warnUnavailableWebhooks,
} from '../../util/budget/format-state';
import {
  parseBudgetFilterOptions,
  resolveBudgetFilter,
  type BudgetFilter,
  resolveBudgetOwner,
} from '../../util/budget/target';
import { rejectUnexpectedArgs } from '../../util/budget/reject-unexpected-args';
import output from '../../output-manager';
import { scopedBudgetCommand } from '../../util/budget/scoped-command';
import { BudgetListTelemetryClient } from '../../util/telemetry/commands/budget/list';
import { listSubcommand } from './command';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { isAPIError } from '../../util/errors-ts';
import { validateJsonOutput } from '../../util/output-format';
import { trackScopeOptions } from '../../util/budget/track-scope-options';
import {
  loadScopeNames,
  scopeNameOf,
  type ScopeNames,
} from '../../util/budget/scope-names';

export default async function list(client: Client, argv: string[]) {
  const telemetry = new BudgetListTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(listSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }
  const { flags: opts, args } = parsedArgs;

  if (rejectUnexpectedArgs(args, 'billing budgets list')) {
    return 2;
  }
  const scopeArgs = parseBudgetFilterOptions(opts);
  if ('error' in scopeArgs) {
    output.error(scopeArgs.error);
    return 2;
  }

  const formatResult = validateJsonOutput(opts);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  trackScopeOptions(telemetry, opts);
  telemetry.trackCliOptionType(opts['--type']);
  telemetry.trackCliOptionFormat(opts['--format'] ? 'json' : undefined);
  telemetry.trackCliFlagJson(opts['--json']);

  const resolvedOwner = await resolveBudgetOwner(client, scopeArgs.value.input);
  if (!resolvedOwner) {
    return 2;
  }
  if ('error' in resolvedOwner) {
    output.error(resolvedOwner.error);
    return resolvedOwner.usage ? 2 : 1;
  }
  const owner = resolvedOwner.value;

  output.spinner('Fetching budgets…');
  const resolved = await resolveBudgetFilter(client, owner, scopeArgs.value);
  if ('error' in resolved) {
    output.stopSpinner();
    output.error(resolved.error);
    return resolved.usage ? 2 : 1;
  }
  const filter = resolved.value;

  try {
    const budgets = await listBudgets(client, filter.selector);
    const names = await loadScopeNames(client, owner, budgets);
    output.stopSpinner();
    return printTeamList(client, {
      asJson,
      budgets,
      filter,
      names,
      owner,
    });
  } catch (err: unknown) {
    output.stopSpinner();
    if (isAPIError(err)) {
      output.error(err.message);
      return 1;
    }
    throw err;
  }
}

function printTeamList(
  client: Client,
  {
    asJson,
    budgets,
    filter,
    names,
    owner,
  }: {
    asJson: boolean;
    budgets: Budget[];
    filter: BudgetFilter;
    names: ScopeNames;
    owner: BudgetOwner;
  }
) {
  if (asJson) {
    client.stdout.write(
      `${JSON.stringify(
        {
          ...ownerJson(owner),
          ...(filter.selector ? { filter: filter.json } : {}),
          budgets: budgets.map(budget =>
            budgetJson(budget, scopeNameOf(names, budget))
          ),
        },
        null,
        2
      )}\n`
    );
    return 0;
  }

  if (budgets.length === 0) {
    output.log(
      `No budgets found ${filter.where}. Set one with ${scopedBudgetCommand(client, owner, `billing budgets set${filter.args} --amount <dollars>`)}.`
    );
    return 0;
  }

  output.log(`${plural('budget', budgets.length, true)} ${filter.where}`);
  warnUnavailableWebhooks(budgets);
  client.stdout.write(printBudgetsTable(budgets, undefined, names));
  return 0;
}
