import type Client from '../../util/client';
import {
  setBudget,
  budgetHintArgs,
  reportBudgetChangeError,
  parseBudgetMessage,
  parseBudgetScope,
  type BudgetRefreshPeriod,
} from '../../util/ai-gateway/budgets';
import { setScopeDefault } from './budgets-scope-default';
import {
  describeApiKeyLookupError,
  findApiKeyByIdOrName,
  updateApiKeyQuota,
} from '../../util/ai-gateway/api-keys';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import getProjectByNameOrId from '../../util/projects/get-project-by-id-or-name';
import {
  getTeamMemberByIdentifier,
  teamMemberLabel,
} from '../../util/teams/get-team-member';
import { ProjectNotFound } from '../../util/errors-ts';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import output from '../../output-manager';
import { AiGatewayBudgetsSetTelemetryClient } from '../../util/telemetry/commands/ai-gateway/budgets-set';
import { budgetsSetSubcommand } from './command';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import {
  getRenamedOption,
  reportRenamedOptionError,
  withWarnings,
} from '../../util/renamed-option';
import { isAPIError } from '../../util/errors-ts';
import { validateJsonOutput } from '../../util/output-format';
import { packageName } from '../../util/pkg-name';
import { quoteShellArg } from '../../util/pagination';
import { getGlobalFlagsFromArgs } from '../../util/arg-common';
import { DpopKeyUnavailableError, DpopRefreshError } from '../../util/dpop';

const REFRESH_PERIODS: BudgetRefreshPeriod[] = [
  'daily',
  'weekly',
  'monthly',
  'none',
];

export default async function set(client: Client, argv: string[]) {
  const telemetry = new AiGatewayBudgetsSetTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(
    budgetsSetSubcommand.options
  );
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }
  const { args, flags: opts } = parsedArgs;

  const refreshPeriod = opts['--refresh-period'] as string | undefined;
  const isDefault = opts['--default'] as boolean | undefined;

  telemetry.trackCliArgumentScope(args[0]);
  telemetry.trackCliArgumentName(args[1]);
  telemetry.trackCliOptionAmount(opts['--amount']);
  telemetry.trackCliOptionIncrease(opts['--increase']);
  telemetry.trackCliOptionLimit(opts['--limit']);
  telemetry.trackCliOptionRefreshPeriod(refreshPeriod);
  telemetry.trackCliOptionMessage(opts['--message']);
  telemetry.trackCliFlagDefault(isDefault);
  telemetry.trackCliOptionFormat(opts['--format']);

  const formatResult = validateJsonOutput(opts);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  const amount = getRenamedOption<number>(opts, '--amount', '--limit', {
    json: asJson,
  });
  if ('error' in amount) {
    return reportRenamedOptionError(client, amount.error, { json: asJson });
  }
  const limit = amount.value;

  const scopeResult = parseBudgetScope(args, { isDefault });
  if ('error' in scopeResult) {
    output.error(scopeResult.error);
    return 2;
  }
  const { scope } = scopeResult;

  const increase = opts['--increase'] as number | undefined;
  if (increase !== undefined) {
    if (limit !== undefined) {
      output.error(
        `Can't use ${opts['--limit'] !== undefined ? '--limit' : '--amount'} with --increase.`
      );
      return 2;
    }
    if (!Number.isFinite(increase) || increase < 1) {
      output.error('The --increase option must be at least 1.');
      return 2;
    }
    if (scope.isDefault) {
      output.error("Can't use --increase with --default. Use --amount.");
      return 2;
    }
    if (scope.scopeType === 'api-key') {
      output.error(
        "Can't use --increase with an api-key budget. Use --amount."
      );
      return 2;
    }
  } else if (limit === undefined) {
    output.error(
      scope.isDefault || scope.scopeType === 'api-key'
        ? 'Missing --amount.'
        : 'Missing --amount or --increase.'
    );
    return 2;
  } else if (!Number.isFinite(limit) || limit < 1) {
    output.error('The --amount option must be at least 1.');
    return 2;
  }
  if (
    refreshPeriod !== undefined &&
    !REFRESH_PERIODS.includes(refreshPeriod as BudgetRefreshPeriod)
  ) {
    output.error(
      `The --refresh-period option must be one of: ${REFRESH_PERIODS.join(', ')}.`
    );
    return 2;
  }
  const messageResult = parseBudgetMessage(opts['--message']);
  if ('error' in messageResult) {
    output.error(messageResult.error);
    return 2;
  }
  const justification = messageResult.message;

  if (!(await ensureTeam(client))) {
    return 1;
  }

  if (scope.isDefault) {
    return await setScopeDefault(client, {
      scopeType: scope.scopeType,
      limit: limit as number,
      refreshPeriod: refreshPeriod as BudgetRefreshPeriod | undefined,
      justification,
      asJson,
      warnings: [amount.warning],
    });
  }

  let projectId: string | undefined;
  let userId: string | undefined;
  // The member as typed (often an email), kept out of recovery hints.
  let memberHint: { selector: string; uid: string } | undefined;
  let apiKeyId: string | undefined;
  let scopeLabel = 'team';
  if (scope.scopeType === 'api-key') {
    const resolved = await findApiKeyByIdOrName(client, scope.name);
    if ('error' in resolved) {
      output.error(describeApiKeyLookupError(scope.name, resolved));
      return 1;
    }
    apiKeyId = resolved.apiKey.id;
    scopeLabel = `api key ${resolved.apiKey.name || apiKeyId}`;
  } else if (scope.scopeType === 'project') {
    const resolved = await getProjectByNameOrId(client, scope.name);
    if (resolved instanceof ProjectNotFound) {
      output.error(`Project not found: ${scope.name}`);
      return 1;
    }
    projectId = resolved.id;
    scopeLabel = `project ${scope.name}`;
  } else if (scope.scopeType === 'user') {
    const member = await getTeamMemberByIdentifier(
      client,
      client.config.currentTeam as string,
      scope.name
    );
    if (!member) {
      output.error(`Team member not found: ${scope.name}`);
      return 1;
    }
    userId = member.uid;
    memberHint = { selector: scope.name, uid: member.uid };
    scopeLabel = `user ${teamMemberLabel(member)}`;
  }

  output.spinner('Setting budget…');

  let responded = false;
  try {
    // The api-key scope is written through the api-keys quota endpoint;
    // `/ai-gateway/budgets` serves the rest.
    const budget =
      scope.scopeType === 'api-key'
        ? (
            await updateApiKeyQuota(client, apiKeyId as string, {
              limitAmount: limit as number,
              ...(refreshPeriod
                ? { refreshPeriod: refreshPeriod as BudgetRefreshPeriod }
                : {}),
              // A re-set re-activates an archived quota, like the budgets upsert.
              active: true,
              archived: false,
              justification,
            })
          ).quota
        : await setBudget(client, {
            scopeType: scope.scopeType,
            ...(projectId ? { projectId } : {}),
            ...(userId ? { userId } : {}),
            ...(increase !== undefined
              ? { increaseBy: increase }
              : { limitAmount: limit as number }),
            ...(refreshPeriod
              ? { refreshPeriod: refreshPeriod as BudgetRefreshPeriod }
              : {}),
            justification,
          });
    responded = true;

    output.stopSpinner();

    if (asJson) {
      client.stdout.write(
        `${JSON.stringify(withWarnings(budget, [amount.warning]), null, 2)}\n`
      );
    } else {
      printAlignedLabel('Set budget', scopeLabel, { gutter: '✓' });
      printAlignedLabel(
        'Limit',
        increase !== undefined
          ? `$${budget.limitAmount} (+$${increase})`
          : `$${budget.limitAmount}`
      );
      printAlignedLabel('Refresh', budget.refreshPeriod);
      if (justification) {
        printAlignedLabel('Reason', justification);
      }
    }

    return 0;
  } catch (err: unknown) {
    output.stopSpinner();
    // Increases aren't retried, so a lost response leaves the outcome unknown.
    // DPoP failures happen before sending and carry their own recovery.
    if (
      increase !== undefined &&
      !responded &&
      !(err instanceof DpopKeyUnavailableError) &&
      !(err instanceof DpopRefreshError) &&
      (!isAPIError(err) || err.status >= 500)
    ) {
      output.debug(`Budget increase failed: ${String(err)}`);
      output.error("Can't confirm whether the budget increase was applied.");
      const inspect = [
        'ai-gateway',
        'budgets',
        'inspect',
        ...(userId ? ['user', userId] : args.slice(0, 2)),
        ...getGlobalFlagsFromArgs(client.argv.slice(2)),
      ]
        .map(quoteShellArg)
        .join(' ');
      output.print(
        `\n  Check the budget before running the command again:\n    ${packageName} ${inspect}\n`
      );
      return 1;
    }
    if (isAPIError(err)) {
      return reportBudgetChangeError(
        client,
        err,
        'set',
        budgetHintArgs(client, memberHint)
      );
    }
    throw err;
  }
}
