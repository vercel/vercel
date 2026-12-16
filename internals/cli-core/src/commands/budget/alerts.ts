import plural from 'pluralize';
import type Client from '../../util/client';
import {
  budgetAlertJson,
  listBudgetAlerts,
  type BudgetAlertsPage,
  type BudgetQuery,
  type BudgetOwner,
  ownerJson,
} from '../../util/budget/api';
import { printBudgetAlertsTable } from '../../util/budget/format-state';
import {
  decodeBudgetAlertsCursor,
  encodeBudgetAlertsCursor,
} from '../../util/budget/alerts-cursor';
import {
  getNextPageCommand,
  MAX_LIST_LIMIT,
  printNextPageCommand,
} from '../../util/pagination';
import { INVALID_NEXT_MESSAGE } from '../../util/get-pagination-opts';
import { AGENT_REASON } from '../../util/agent-output-constants';
import {
  parseBudgetFilterOptions,
  resolveBudgetFilter,
  organizationTarget,
  typeFilter,
  type BudgetFilter,
  resolveBudgetOwner,
} from '../../util/budget/target';
import { rejectUnexpectedArgs } from '../../util/budget/reject-unexpected-args';
import output from '../../output-manager';
import { BudgetAlertsTelemetryClient } from '../../util/telemetry/commands/budget/alerts';
import { alertsListSubcommand, alertsSubcommand } from './command';
import getSubcommand from '../../util/get-subcommand';
import { getCommandAliases } from '..';
import { parseArguments, takeCommand } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { isAPIError } from '../../util/errors-ts';
import { validateJsonOutput } from '../../util/output-format';
import {
  handleValidationError,
  outputError,
  validateOptionalIntegerRange,
  validateTimeBound,
  validateTimeOrder,
} from '../../util/command-validation';
import { trackScopeOptions } from '../../util/budget/track-scope-options';
import { loadScopeNames, scopeNameOf } from '../../util/budget/scope-names';

export default async function alerts(client: Client, argv: string[]) {
  const telemetry = new BudgetAlertsTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  let action;
  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(alertsSubcommand.options);
  try {
    const selected = takeCommand(argv, flagsSpecification);
    action = getSubcommand(selected.command ? [selected.command] : [], {
      list: getCommandAliases(alertsListSubcommand),
    });
    parsedArgs = parseArguments(
      action.subcommand ? selected.args : argv,
      flagsSpecification
    );
  } catch (error) {
    printError(error);
    return 2;
  }
  const { flags: opts, args } = parsedArgs;
  if (action.subcommand === 'list') {
    telemetry.trackCliSubcommandList(action.subcommandOriginal);
  }

  const formatResult = validateJsonOutput(opts);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  if (rejectUnexpectedArgs(args, 'billing budgets alerts')) {
    return 2;
  }
  const scopeArgs = parseBudgetFilterOptions(opts);
  if ('error' in scopeArgs) {
    return outputError(client, asJson, 'INVALID_ARGUMENTS', scopeArgs.error);
  }
  trackScopeOptions(telemetry, opts);
  telemetry.trackCliOptionType(opts['--type']);

  telemetry.trackCliOptionSince(opts['--since']);
  telemetry.trackCliOptionUntil(opts['--until']);
  telemetry.trackCliOptionLimit(opts['--limit']);
  telemetry.trackCliOptionNext(opts['--next']);
  telemetry.trackCliOptionFormat(opts['--format'] ? 'json' : undefined);
  telemetry.trackCliFlagJson(opts['--json']);

  const nextResult = decodeBudgetAlertsCursor(opts['--next']);
  if (!nextResult.valid) {
    return handleValidationError(nextResult, asJson, client);
  }
  const cursor = nextResult.value;
  const { types } = scopeArgs.value;
  if (cursor && types && !sameSelector(cursor.selector, { scope: types })) {
    return outputError(client, asJson, 'INVALID_NEXT', OTHER_FILTER_CURSOR);
  }

  const warnings: { reason: string; message: string }[] = [];
  let limit = opts['--limit'];
  if (
    typeof limit === 'number' &&
    Number.isInteger(limit) &&
    limit > MAX_LIST_LIMIT
  ) {
    const message = `--limit ${limit} is above the maximum of ${MAX_LIST_LIMIT}. Using ${MAX_LIST_LIMIT}.`;
    warnings.push({ reason: AGENT_REASON.LIMIT_CLAMPED, message });
    if (!asJson) {
      output.warning(message);
    }
    limit = MAX_LIST_LIMIT;
  }
  const limitResult = validateOptionalIntegerRange(limit, {
    flag: '--limit',
    min: 1,
    max: MAX_LIST_LIMIT,
  });
  if (!limitResult.valid) {
    return handleValidationError(limitResult, asJson, client);
  }
  const sinceResult = validateTimeBound(opts['--since']);
  if (!sinceResult.valid) {
    return handleValidationError(sinceResult, asJson, client);
  }
  const untilResult = validateTimeBound(opts['--until']);
  if (!untilResult.valid) {
    return handleValidationError(untilResult, asJson, client);
  }
  const order = validateTimeOrder(sinceResult.value, untilResult.value);
  if (!order.valid) {
    return handleValidationError(order, asJson, client);
  }

  // With --next and no scope option, an organization cursor names its
  // organization, which the current team can't.
  const resolvedOwner = await resolveBudgetOwner(
    client,
    scopeArgs.value.input ??
      (cursor?.owner === 'organization'
        ? { scope: 'organization', value: cursor.teamId }
        : null)
  );
  if (!resolvedOwner) {
    return 2;
  }
  if ('error' in resolvedOwner) {
    return outputError(
      client,
      asJson,
      resolvedOwner.usage ? 'INVALID_ARGUMENTS' : 'API_ERROR',
      resolvedOwner.error
    );
  }
  const owner = resolvedOwner.value;
  if (cursor && cursor.teamId !== owner.id) {
    return outputError(
      client,
      asJson,
      'INVALID_NEXT',
      `This --next cursor is from another team or organization, not ${owner.slug}. Use the --scope or --organization it was printed with.`
    );
  }

  // With --next, the cursor's window wins over --since and --until, so every
  // page covers the same range as the first.
  const since = cursor ? cursor.since : sinceResult.value?.getTime();
  const until = cursor ? cursor.until : untilResult.value?.getTime();

  output.spinner('Fetching budget alerts…');

  // With --next and no scope or type option, the cursor's filter applies.
  const resolved =
    cursor && !scopeArgs.value.input && !scopeArgs.value.types
      ? { value: cursorFilter(owner, cursor.selector) }
      : await resolveBudgetFilter(client, owner, scopeArgs.value);
  if ('error' in resolved) {
    output.stopSpinner();
    return outputError(
      client,
      asJson,
      resolved.usage ? 'INVALID_ARGUMENTS' : 'API_ERROR',
      resolved.error
    );
  }
  const filter = resolved.value;
  if (cursor && !sameSelector(cursor.selector, filter.selector)) {
    output.stopSpinner();
    return outputError(client, asJson, 'INVALID_NEXT', OTHER_FILTER_CURSOR);
  }

  let page: BudgetAlertsPage;
  try {
    page = await listBudgetAlerts(client, filter.selector, {
      since,
      until,
      limit: limitResult.value,
      next: cursor?.cursor,
    });
  } catch (err: unknown) {
    output.stopSpinner();
    if (isAPIError(err)) {
      if (err.code === 'invalid_cursor') {
        return outputError(
          client,
          asJson,
          'INVALID_NEXT',
          INVALID_NEXT_MESSAGE
        );
      }
      return outputError(client, asJson, err.code || 'API_ERROR', err.message);
    }
    throw err;
  }

  const names = await loadScopeNames(client, owner, page.data);
  output.stopSpinner();

  const next = page.next
    ? encodeBudgetAlertsCursor({
        cursor: page.next,
        teamId: owner.id,
        owner: owner.type,
        since,
        until,
        selector: filter.selector,
      })
    : null;

  if (asJson) {
    client.stdout.write(
      `${JSON.stringify(
        {
          ...ownerJson(owner),
          ...(filter.selector ? { filter: filter.json } : {}),
          alerts: page.data.map(alert =>
            budgetAlertJson(alert, scopeNameOf(names, alert))
          ),
          pagination: { next },
          ...(warnings.length > 0 ? { warnings } : {}),
        },
        null,
        2
      )}\n`
    );
    return 0;
  }

  const { where } = filter;

  if (page.data.length === 0) {
    output.log(
      cursor
        ? `No more budget alerts ${where}.`
        : `No budget alerts found ${where}.`
    );
    return 0;
  }

  output.log(`${plural('budget alert', page.data.length, true)} ${where}`);
  client.stdout.write(printBudgetAlertsTable(page.data, names));

  if (next) {
    printNextPageCommand(getNextPageCommand(client.argv, next, WINDOW_FLAGS));
  }

  return 0;
}

/** A cursor's filter, named by its ids since only the ids are saved. */
function cursorFilter(
  owner: BudgetOwner,
  selector: BudgetQuery | undefined
): BudgetFilter {
  if (owner.type === 'organization') {
    return organizationTarget(owner);
  }
  if (!selector) {
    return typeFilter(owner, null);
  }
  if (Array.isArray(selector.scope)) {
    return typeFilter(owner, selector.scope);
  }
  const { scope } = selector;
  const scopeId = 'scopeId' in selector ? selector.scopeId : undefined;
  return {
    selector,
    args: '',
    where: scopeId ? `on ${scope} ${scopeId}` : `on ${scope}`,
    json: { scope, scopeId: scopeId ?? null, name: null },
  };
}

const OTHER_FILTER_CURSOR =
  'This --next cursor is from a list with a different --type, --organization, --project, or --product. Use the options it was printed with.';

function sameSelector(
  a: BudgetQuery | undefined,
  b: BudgetQuery | undefined
): boolean {
  return queryKey(a) === queryKey(b);
}

function queryKey(query: BudgetQuery | undefined): string {
  if (!query) {
    return '';
  }
  if (Array.isArray(query.scope)) {
    return query.scope.join(',');
  }
  return 'scopeId' in query && query.scopeId
    ? `${query.scope}:${query.scopeId}`
    : query.scope;
}

/** The window rides in the cursor, so the next-page command leaves these out. */
const WINDOW_FLAGS = ['--since', '-s', '--until', '-u'];
