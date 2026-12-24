import chalk from 'chalk';
import type Client from '../../util/client';
import output from '../../output-manager';
import elapsed from '../../util/output/elapsed';
import table from '../../util/output/table';
import { remoteText } from '../../util/output/remote-text';
import { packageName } from '../../util/pkg-name';
import { formatUsageQuantity } from './format';
import { formatDate, formatRange } from './output-utils';
import type { BreakdownPeriod } from './types';
import type {
  HobbyAllowance,
  HobbyAllowanceGroup,
  HobbyAllowancePeriod,
  HobbyGroupByDimension,
  LimitIncrease,
} from './hobby';

const NEAR_LIMIT_PERCENT = 80;

interface HobbyOutputOptions {
  allowances: HobbyAllowance[];
  limitIncrease?: LimitIncrease;
  contextName: string;
  contextType: 'team' | 'personal account';
  fromDisplay: string;
  toDisplay: string;
  usingDefaults: boolean;
  breakdownPeriod?: BreakdownPeriod;
  groupByDimension?: HobbyGroupByDimension;
}

export function outputHobbyUsage(
  options: HobbyOutputOptions & { startTime: number }
): void {
  const { log, print } = output;
  const { allowances, limitIncrease, breakdownPeriod, groupByDimension } =
    options;

  const groupLabel = groupByDimension === 'project' ? 'Project' : 'Region';
  const groupLabelPlural =
    groupByDimension === 'project' ? 'Projects' : 'Regions';

  const elapsedSuffix = elapsed(Date.now() - options.startTime);
  const context = `${options.contextType} ${chalk.bold(options.contextName)}`;
  const title = groupByDimension
    ? `Hobby usage by ${groupLabel} for ${context} ${elapsedSuffix}`
    : breakdownPeriod
      ? `${getPeriodLabel(breakdownPeriod)} Hobby usage for ${context} ${elapsedSuffix}`
      : `Hobby usage for ${context} ${elapsedSuffix}`;
  log(title);
  log('');
  log(
    `${chalk.gray(options.usingDefaults ? 'Last 30 days:' : 'Period:')} ${formatRange(options.fromDisplay, options.toDisplay)}`
  );
  if (limitIncrease) {
    log(
      `${chalk.gray('Limit increase:')} ${limitIncrease.multiplier}x until ${formatDate(limitIncrease.expiresAt)}`
    );
  }
  log('');

  if (allowances.length === 0) {
    log('No Hobby usage limits found for this team.');
    return;
  }

  if (groupByDimension) {
    outputAllowanceSections({
      allowances,
      columnLabel: groupLabel,
      rowsOf: allowance => allowance.groups ?? [],
      rowLabel: group => remoteText(group.name),
      hiddenHint: `${groupLabelPlural} with no usage hidden. Add --json to include them.`,
    });
  } else if (breakdownPeriod) {
    outputAllowanceSections({
      allowances,
      columnLabel: 'Period',
      rowsOf: allowance => allowance.periods ?? [],
      rowLabel: period => period.periodKey,
      hiddenHint: 'Periods with no usage hidden. Add --json to include them.',
    });
  } else {
    const rows = allowances.map(allowance => [
      remoteText(allowance.name),
      formatAllowanceQuantity(allowance.used, allowance),
      formatAllowanceQuantity(allowance.limit, allowance),
      formatPercent(allowance.percentUsed),
    ]);
    const tablePrint = table(
      [
        ['Service', 'Used', 'Included', 'Used %'].map(header =>
          chalk.bold(chalk.cyan(header))
        ),
        ...rows,
      ],
      { hsep: 4, align: ['l', 'r', 'r', 'r'] }
    ).replace(/^/gm, '  ');
    print(`${tablePrint}\n`);
  }

  if (
    allowances.some(allowance => allowance.percentUsed >= NEAR_LIMIT_PERCENT)
  ) {
    log('');
    log('To keep projects running past these limits, upgrade to Pro:');
    log(`    ${packageName} buy pro`);
  }
}

export function outputHobbyJson(
  client: Client,
  options: HobbyOutputOptions & { fromDate: string; toDate: string }
): void {
  const jsonOutput = {
    plan: 'hobby',
    period: { from: options.fromDate, to: options.toDate },
    context: options.contextName,
    limitIncrease: options.limitIncrease ?? null,
    ...(options.groupByDimension ? { groupBy: options.groupByDimension } : {}),
    ...(options.breakdownPeriod ? { breakdown: options.breakdownPeriod } : {}),
    allowances: options.allowances.map(allowance => ({
      name: allowance.name,
      product: allowance.product,
      metric: allowance.metric,
      used: allowance.used,
      included: allowance.included,
      limit: allowance.limit,
      unit: allowance.unit,
      percentUsed: allowance.percentUsed,
      period: allowance.period,
      overage: allowance.overage,
      ...(options.groupByDimension ? { groups: allowance.groups ?? [] } : {}),
      ...(options.breakdownPeriod ? { periods: allowance.periods ?? [] } : {}),
    })),
  };
  client.stdout.write(`${JSON.stringify(jsonOutput, null, 2)}\n`);
}

function outputAllowanceSections<
  Row extends HobbyAllowanceGroup | HobbyAllowancePeriod,
>({
  allowances,
  columnLabel,
  rowsOf,
  rowLabel,
  hiddenHint,
}: {
  allowances: HobbyAllowance[];
  columnLabel: string;
  rowsOf: (allowance: HobbyAllowance) => Row[];
  rowLabel: (row: Row) => string;
  hiddenHint: string;
}): void {
  let hasHiddenZeroRows = false;

  allowances.forEach((allowance, index) => {
    if (index > 0) output.log('');
    output.log(
      `${chalk.bold(chalk.cyan(remoteText(allowance.name)))} (${formatAllowanceQuantity(allowance.used, allowance)} / ${formatAllowanceQuantity(allowance.limit, allowance)}, ${formatPercent(allowance.percentUsed)})`
    );

    const allRows = rowsOf(allowance);
    const visibleRows = allRows.filter(row => row.used !== 0);
    hasHiddenZeroRows =
      hasHiddenZeroRows || visibleRows.length < allRows.length;

    if (visibleRows.length === 0) {
      output.log(`  ${chalk.gray('No usage in this period.')}`);
      return;
    }

    const tablePrint = table(
      [
        [columnLabel, 'Used', '% of limit'].map(header =>
          chalk.bold(chalk.gray(header))
        ),
        ...visibleRows.map(row => [
          rowLabel(row),
          formatAllowanceQuantity(row.used, allowance),
          formatPercent(row.percentUsed),
        ]),
      ],
      { hsep: 4, align: ['l', 'r', 'r'] }
    ).replace(/^/gm, '  ');
    output.print(`${tablePrint}\n`);
  });

  if (hasHiddenZeroRows) {
    output.log('');
    output.log(chalk.gray(hiddenHint));
  }
}

const PERIOD_LABELS: Record<BreakdownPeriod, string> = {
  daily: 'Daily',
  weekly: 'Weekly',
  monthly: 'Monthly',
};

function getPeriodLabel(period: BreakdownPeriod): string {
  return PERIOD_LABELS[period];
}

function formatPercent(percentUsed: number): string {
  if (percentUsed > 0 && Math.round(percentUsed) === 0) {
    return '<1%';
  }
  return `${Math.round(percentUsed)}%`;
}

function formatAllowanceQuantity(
  quantity: number,
  allowance: HobbyAllowance
): string {
  return formatUsageQuantity(quantity, allowance.unit, {
    showSmallValues: true,
    singularUnit: allowance.singularUnit,
  });
}
