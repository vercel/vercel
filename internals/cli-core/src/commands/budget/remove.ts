import type Client from '../../util/client';
import {
  findBudget,
  removeBudget,
  formatUsdWhole,
  removeReceipt,
} from '../../util/budget/api';
import {
  parseBudgetScopeOptions,
  resolveBudgetTarget,
  resolveBudgetOwner,
} from '../../util/budget/target';
import { rejectUnexpectedArgs } from '../../util/budget/reject-unexpected-args';
import output from '../../output-manager';
import { BudgetRemoveTelemetryClient } from '../../util/telemetry/commands/budget/remove';
import { removeSubcommand } from './command';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { isAPIError } from '../../util/errors-ts';
import { validateJsonOutput } from '../../util/output-format';
import { trackScopeOptions } from '../../util/budget/track-scope-options';
import { requireApproval } from '../../util/approval';
import { withWarnings } from '../../util/renamed-option';

export default async function remove(client: Client, argv: string[]) {
  const telemetry = new BudgetRemoveTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(removeSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }
  const { flags: opts, args } = parsedArgs;

  if (rejectUnexpectedArgs(args, 'billing budgets remove')) {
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
  telemetry.trackCliOptionConfirmName(opts['--confirm-name']);
  telemetry.trackCliFlagYes(opts['--yes']);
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

  output.spinner('Fetching budgets…');
  const resolved = await resolveBudgetTarget(client, owner, scopeArgs.value);
  if ('error' in resolved) {
    output.stopSpinner();
    output.error(resolved.error);
    return resolved.usage ? 2 : 1;
  }
  const { selector, where, json: targetJson } = resolved.value;

  let target;
  try {
    target = await findBudget(client, selector);
  } catch (err: unknown) {
    output.stopSpinner();
    if (isAPIError(err)) {
      output.error(err.message);
      return 1;
    }
    throw err;
  }

  output.stopSpinner();

  if (!target) {
    if (asJson) {
      client.stdout.write(
        `${JSON.stringify(removeReceipt({ owner, target: targetJson, budget: null }), null, 2)}\n`
      );
    } else {
      output.log(`No budget to remove ${where}.`);
    }
    return 0;
  }

  const amountLabel = formatUsdWhole(target.amount);

  // A budget has no name of its own, so `--confirm-name` names what it is on:
  // the team, organization, project, or product.
  const approval = await requireApproval(
    client,
    removeSubcommand.consequence,
    {
      kind: 'remove',
      noun: 'budget',
      identifier: `${targetJson.scope ?? 'team'} name`,
      target: targetJson.name ?? targetJson.scopeId ?? owner.slug,
      effects: [
        `Removes the ${amountLabel} budget ${where}.`,
        'Its alerts and spend limit no longer apply.',
      ],
    },
    opts,
    {
      // What people and scripts got before: an error with exit 2 and no JSON
      // when they can't prompt, and exit 0 when they answer no.
      legacy: {
        stopExitCode: 2,
        stopStatus: false,
        declineExitCode: 0,
      },
    }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  output.spinner(`Removing budget ${where}…`);

  let deleted;
  try {
    deleted = await removeBudget(client, target.id, selector);
  } catch (err: unknown) {
    output.stopSpinner();
    if (isAPIError(err)) {
      output.error(err.message);
      return 1;
    }
    throw err;
  }

  output.stopSpinner();

  if (asJson) {
    const receipt = removeReceipt({
      owner,
      target: targetJson,
      budget: deleted,
    });
    client.stdout.write(
      `${JSON.stringify(withWarnings(receipt, approval.warnings), null, 2)}\n`
    );
    return 0;
  }

  output.success(`Removed the ${amountLabel} budget ${where}.`);
  return 0;
}
