import type Client from '../../util/client';
import {
  createBudget,
  updateBudget,
  findBudget,
  budgetPauses,
  setReceipt,
  thresholdsForSet,
  formatUsdWhole,
  hasPauseThreshold,
  isPreviousPlanBudgetError,
  pausePercentsOutside100,
  type Budget,
  type BudgetOwner,
} from '../../util/budget/api';
import {
  printBudgetsTable,
  warnUnavailableWebhooks,
} from '../../util/budget/format-state';
import { scopedBudgetCommand } from '../../util/budget/scoped-command';
import {
  parseBudgetScopeOptions,
  scopeOptionArgs,
  resolveBudgetTarget,
  type BudgetTarget,
  resolveBudgetOwner,
} from '../../util/budget/target';
import { rejectUnexpectedArgs } from '../../util/budget/reject-unexpected-args';
import output from '../../output-manager';
import { BudgetSetTelemetryClient } from '../../util/telemetry/commands/budget/set';
import { setSubcommand } from './command';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { isAPIError } from '../../util/errors-ts';
import { validateJsonOutput } from '../../util/output-format';
import { getCommandName } from '../../util/pkg-name';
import { trackScopeOptions } from '../../util/budget/track-scope-options';
import { scopeCanPause } from '../../util/budget/scopes';
import { targetScopeNames } from '../../util/budget/scope-names';

export default async function set(client: Client, argv: string[]) {
  const telemetry = new BudgetSetTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(setSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }
  const { flags: opts, args } = parsedArgs;

  if (rejectUnexpectedArgs(args, 'billing budgets set')) {
    return 2;
  }
  const scopeArgs = parseBudgetScopeOptions(opts);
  if ('error' in scopeArgs) {
    output.error(scopeArgs.error);
    return 2;
  }
  const scope = scopeArgs.value?.scope ?? 'team';

  const amountFlag = opts['--amount'] as number | undefined;
  const pauseFlag = opts['--pause'] as boolean | undefined;
  const noPauseFlag = opts['--no-pause'] as boolean | undefined;
  const webhookFlag = opts['--webhook'] as string | undefined;
  const noWebhookFlag = opts['--no-webhook'] as boolean | undefined;
  const pauseSpecified = Boolean(pauseFlag || noPauseFlag);
  const webhookSpecified = webhookFlag !== undefined || Boolean(noWebhookFlag);

  const formatResult = validateJsonOutput(opts);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  trackScopeOptions(telemetry, opts);
  telemetry.trackCliOptionAmount(amountFlag);
  telemetry.trackCliFlagPause(pauseFlag);
  telemetry.trackCliFlagNoPause(noPauseFlag);
  telemetry.trackCliOptionWebhook(webhookFlag);
  telemetry.trackCliFlagNoWebhook(noWebhookFlag);
  telemetry.trackCliOptionFormat(opts['--format'] ? 'json' : undefined);
  telemetry.trackCliFlagJson(opts['--json']);

  if (pauseFlag && noPauseFlag) {
    output.error('Cannot use --pause and --no-pause together.');
    return 2;
  }
  if (webhookFlag !== undefined && noWebhookFlag) {
    output.error('Cannot use --webhook and --no-webhook together.');
    return 2;
  }
  if (webhookFlag !== undefined && webhookFlag.trim() === '') {
    output.error('Provide a webhook URL, or use --no-webhook to remove it.');
    return 2;
  }
  if (pauseFlag && !scopeCanPause(scope)) {
    output.error(
      `${scope[0].toUpperCase()}${scope.slice(1)} budgets can't pause usage. They notify and call the webhook.`
    );
    return 2;
  }

  if (amountFlag === undefined && !pauseSpecified && !webhookSpecified) {
    output.error(
      `Specify ${getCommandName(`billing budgets set${scopeOptionArgs(scopeArgs.value)} --amount <dollars>`)} to create a budget, or --pause / --webhook to update the existing one.`
    );
    return 2;
  }

  if (amountFlag !== undefined) {
    if (!Number.isInteger(amountFlag)) {
      output.error('A budget must be a whole number of dollars.');
      return 2;
    }
    if (amountFlag < 1) {
      output.error('A budget must be at least $1.');
      return 2;
    }
  }

  const resolvedOwner = await resolveBudgetOwner(client, scopeArgs.value);
  if (!resolvedOwner) {
    return 2;
  }
  if ('error' in resolvedOwner) {
    output.error(resolvedOwner.error);
    return resolvedOwner.usage ? 2 : 1;
  }
  const owner = resolvedOwner.value;

  output.spinner('Fetching budget…');
  const resolved = await resolveBudgetTarget(client, owner, scopeArgs.value);
  if ('error' in resolved) {
    output.stopSpinner();
    output.error(resolved.error);
    return resolved.usage ? 2 : 1;
  }
  const target = resolved.value;
  if (pauseFlag && !target.pauses) {
    output.stopSpinner();
    output.error(
      `Budgets ${target.where} can't pause usage. They notify and call the webhook.`
    );
    return 2;
  }

  try {
    const existing = await findBudget(client, target.selector);

    let amount: number;
    if (amountFlag !== undefined) {
      amount = amountFlag;
    } else if (existing) {
      amount = existing.amount;
    } else {
      output.stopSpinner();
      output.error(
        `No budget to update ${target.where}. Create one with ${scopedBudgetCommand(client, owner, `billing budgets set${target.args} --amount <dollars>`)}.`
      );
      return 1;
    }

    let pause: boolean;
    if (pauseFlag) {
      pause = true;
    } else if (noPauseFlag) {
      pause = false;
    } else if (existing) {
      pause = budgetPauses(existing);
    } else {
      pause = false;
    }

    // Without --webhook or --no-webhook, PATCH keeps the existing webhook.
    const webhookUrl =
      webhookFlag !== undefined ? webhookFlag.trim() : undefined;

    const thresholds = thresholdsForSet({
      existing: existing?.thresholds,
      pause,
      pauseSpecified,
      webhookUrl,
      webhookSpecified,
    });
    if (pauseFlag && !hasPauseThreshold(thresholds)) {
      output.stopSpinner();
      output.error(
        'Pause only applies at 100% of the budget. This budget has no 100% threshold.'
      );
      return 1;
    }
    const invalidPause = pausePercentsOutside100(thresholds);
    if (invalidPause.length > 0) {
      output.stopSpinner();
      output.error(
        `Pause only applies at 100% of the budget. This budget pauses at ${invalidPause
          .map(percent => `${percent}%`)
          .join(
            ', '
          )}. Re-run with --pause to move it to 100%, or --no-pause to clear it.`
      );
      return 1;
    }

    output.stopSpinner();
    if (pauseFlag && target.pauses && !asJson) {
      output.log(
        target.selector.scope === 'product'
          ? `Pause ${target.pauses} at 100% (${formatUsdWhole(amount)}).`
          : `Pause ${target.pauses} at 100% (${formatUsdWhole(amount)}). Production deployments become unavailable.`
      );
    }
    output.spinner('Saving budget…');

    let saved: Budget;
    let created = !existing;
    if (existing) {
      try {
        saved = await updateBudget(
          client,
          existing.id,
          {
            amount,
            thresholds,
            webhookUrl: noWebhookFlag ? null : webhookUrl,
          },
          target.selector
        );
      } catch (err: unknown) {
        if (!isPreviousPlanBudgetError(err)) {
          throw err;
        }
        const keptWebhookUrl = noWebhookFlag
          ? undefined
          : (webhookUrl ?? existing.webhook?.url ?? undefined);
        saved = await createBudget(client, {
          amount,
          thresholds,
          ...target.selector,
          ...(keptWebhookUrl ? { webhookUrl: keptWebhookUrl } : {}),
        });
        created = true;
      }
    } else {
      saved = await createBudget(client, {
        amount,
        thresholds,
        ...target.selector,
        ...(webhookUrl ? { webhookUrl } : {}),
      });
    }
    output.stopSpinner();

    if (asJson) {
      client.stdout.write(
        `${JSON.stringify(
          setReceipt({
            owner,
            target: target.json,
            outcome: created ? 'created' : 'updated',
            budget: saved,
          }),
          null,
          2
        )}\n`
      );
      return 0;
    }

    output.success(
      `Budget ${created ? 'created' : 'updated'} ${target.where}.`
    );
    warnUnavailableWebhooks([saved]);
    client.stdout.write(
      printBudgetsTable([saved], undefined, targetScopeNames(target, [saved]))
    );
    printWebhookSecret(saved.webhook?.secret);

    return 0;
  } catch (err: unknown) {
    output.stopSpinner();
    return printSetFailure(err, client, owner, target);
  }
}

function printSetFailure(
  err: unknown,
  client: Client,
  owner: BudgetOwner,
  target: BudgetTarget
): number {
  if (isAPIError(err)) {
    output.error(err.message);
    if (err.status >= 500) {
      printInspectBeforeRetry(client, owner, target);
    }
    return 1;
  }
  output.error(err instanceof Error ? err.message : 'Failed to save budget.');
  printInspectBeforeRetry(client, owner, target);
  return 1;
}

function printInspectBeforeRetry(
  client: Client,
  owner: BudgetOwner,
  target: BudgetTarget
) {
  const list = target.args
    ? `billing budgets list${target.args}`
    : 'billing budgets';
  output.log(
    `If the budget may already exist, run ${scopedBudgetCommand(client, owner, list)} before retrying. Retrying this save can drop a new webhook secret.`
  );
}

function printWebhookSecret(secret?: string) {
  if (!secret) {
    return;
  }
  output.log(`Webhook secret: ${secret}`);
  output.log('Store it now — it cannot be retrieved later.');
}
