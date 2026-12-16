import plural from 'pluralize';
import type Client from '../../util/client';
import {
  findBudget,
  listBudgets,
  type BudgetOwner,
  getTeamSpend,
  spendDollars,
  spendPayload,
  listBudgetAlerts,
  NO_RETRY,
  budgetAlertJson,
  budgetJson,
  formatUsd,
  type BudgetAlert,
  type BudgetSelector,
  type Budget,
  type TeamSpend,
  ownerJson,
} from '../../util/budget/api';
import {
  printBudgetAlertsTable,
  printBudgetsTable,
  warnUnavailableWebhooks,
} from '../../util/budget/format-state';
import {
  parseBudgetScopeOptions,
  resolveBudgetTarget,
  resolveBudgetOwner,
} from '../../util/budget/target';
import { rejectUnexpectedArgs } from '../../util/budget/reject-unexpected-args';
import output from '../../output-manager';
import { scopedBudgetCommand } from '../../util/budget/scoped-command';
import { BudgetInspectTelemetryClient } from '../../util/telemetry/commands/budget/inspect';
import { inspectSubcommand } from './command';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { isAPIError } from '../../util/errors-ts';
import { validateJsonOutput } from '../../util/output-format';
import { trackScopeOptions } from '../../util/budget/track-scope-options';
import {
  targetScopeNames,
  type ScopeNames,
} from '../../util/budget/scope-names';

export default async function inspect(client: Client, argv: string[]) {
  const telemetry = new BudgetInspectTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(inspectSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }
  const { flags: opts, args } = parsedArgs;

  if (rejectUnexpectedArgs(args, 'billing budgets')) {
    return 2;
  }
  const scopeArgs = parseBudgetScopeOptions(opts);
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
  telemetry.trackCliOptionFormat(opts['--format'] ? 'json' : undefined);
  telemetry.trackCliFlagJson(opts['--json']);

  const resolvedOwner = await resolveBudgetOwner(client, scopeArgs.value);
  if (!resolvedOwner) {
    return 2;
  }
  if ('error' in resolvedOwner) {
    output.error(resolvedOwner.error);
    return resolvedOwner.usage ? 2 : 1;
  }
  const owner = resolvedOwner.value;

  output.spinner('Fetching spend…');
  const resolved = await resolveBudgetTarget(client, owner, scopeArgs.value);
  if ('error' in resolved) {
    output.stopSpinner();
    output.error(resolved.error);
    return resolved.usage ? 2 : 1;
  }
  const target = resolved.value;
  const { selector } = target;

  let spend: TeamSpend | null;
  let found: Budget | undefined;
  // Without a scope option, the other scopes' budgets, so the output can say
  // they exist.
  let others: Budget[] | null = null;
  // `null` means the alerts were not loaded, not that there are none.
  let recentAlerts: BudgetAlert[] | null = null;
  try {
    const [listed, teamSpend, alerts] = await Promise.all([
      scopeArgs.value ? findBudget(client, selector) : listBudgets(client),
      // Spend is context here; if it can't be loaded the table shows `—`.
      getTeamSpend(client, owner.id, selector, { retry: NO_RETRY }).catch(
        () => null
      ),
      fetchRecentAlerts(client, selector),
    ]);
    spend = teamSpend;
    recentAlerts = alerts;
    let budget: Budget | undefined;
    if (Array.isArray(listed)) {
      others = listed.filter(b => b.scope !== 'team');
      budget = listed.find(b => b.scope === 'team');
    } else {
      budget = listed;
    }
    found = budget;
  } catch (err: unknown) {
    output.stopSpinner();
    if (isAPIError(err)) {
      output.error(err.message);
      return 1;
    }
    throw err;
  }

  output.stopSpinner();

  const spent = spendDollars(spend);

  if (asJson) {
    client.stdout.write(
      `${JSON.stringify(
        {
          ...ownerJson(owner),
          target: target.json,
          spend: spendPayload(spent, found?.amount ?? null),
          budget: found ? budgetJson(found, target.json.name) : null,
          recentAlerts:
            recentAlerts?.map(alert =>
              budgetAlertJson(alert, target.json.name)
            ) ?? null,
          ...(others ? { otherBudgets: countByScope(others) } : {}),
        },
        null,
        2
      )}\n`
    );
    return 0;
  }

  if (!found) {
    const spentLine =
      spent === null ? '' : ` Current spend is ${formatUsd(spent)}.`;
    output.log(
      `No budget set ${target.where}.${spentLine} Create one with ${scopedBudgetCommand(client, owner, `billing budgets set${target.args} --amount <dollars>`)}.`
    );
    if (recentAlerts?.length) {
      printRecentAlerts(
        client,
        recentAlerts,
        targetScopeNames(target, recentAlerts)
      );
    }
    printOtherBudgets(client, owner, others);
    return 0;
  }

  const names = targetScopeNames(target, [found, ...(recentAlerts ?? [])]);
  output.log(`Budget ${target.where}`);
  warnUnavailableWebhooks([found]);
  client.stdout.write(printBudgetsTable([found], () => spent, names));

  if (recentAlerts !== null) {
    if (recentAlerts.length === 0) {
      output.log(`No budget alerts ${target.where} yet.`);
    } else {
      printRecentAlerts(client, recentAlerts, names);
    }
  }
  printOtherBudgets(client, owner, others);
  return 0;
}

function printRecentAlerts(
  client: Client,
  alerts: BudgetAlert[],
  names: ScopeNames
) {
  output.log('Recent alerts');
  client.stdout.write(printBudgetAlertsTable(alerts, names));
}

/** Points at `list` when the team has budgets on other scopes. */
function printOtherBudgets(
  client: Client,
  owner: BudgetOwner,
  others: Budget[] | null
) {
  if (!others?.length) {
    return;
  }
  const { count, byScope } = countByScope(others);
  const scopes = Object.entries(byScope)
    .map(([scope, n]) => `${n} ${scope}`)
    .join(', ');
  output.log(
    `Team ${owner.slug} also has ${plural('budget', count, true)} on other scopes (${scopes}). List them with ${scopedBudgetCommand(client, owner, 'billing budgets list')}.`
  );
}

/** How many budgets there are on each scope, in list order. */
function countByScope(budgets: Budget[]) {
  const byScope: Partial<Record<Budget['scope'], number>> = {};
  for (const { scope } of budgets) {
    byScope[scope] = (byScope[scope] ?? 0) + 1;
  }
  return { count: budgets.length, byScope };
}

const RECENT_ALERTS_LIMIT = 3;

/**
 * The scope's newest alerts, including those of budgets it had before. Alert
 * history is extra context here, so a failed fetch must not fail inspect.
 */
async function fetchRecentAlerts(
  client: Client,
  selector: BudgetSelector
): Promise<BudgetAlert[] | null> {
  try {
    const page = await listBudgetAlerts(
      client,
      selector,
      { limit: RECENT_ALERTS_LIMIT },
      { retry: NO_RETRY }
    );
    return page.data;
  } catch (err: unknown) {
    output.debug(`Could not load recent budget alerts: ${err}`);
    return null;
  }
}
