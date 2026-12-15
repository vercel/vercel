import chalk from 'chalk';
import ms from 'ms';
import type Client from '../../util/client';
import formatTable from '../../util/format-table';
import table from '../../util/output/table';
import { generateSparkline } from '../metrics/text-output';
import strlen from '../../util/strlen';
import { withGlobalFlags } from '../../util/agent-output';
import {
  ALIGNED_LABEL_WIDTH,
  printAlignedLabel,
} from '../../util/output/print-aligned-label';
import output from '../../output-manager';
import type {
  DiagnosedEvent,
  Experiment,
  ExperimentAnalysis,
  ExperimentAnalysisAssessment,
  ExperimentDiagnosis,
  ExperimentHealthAssessment,
  NextCommand,
} from './types';
import { deriveExperimentHealth, type ExperimentHealthFacts } from './health';

const CONTAMINATION_WARNING_RATIO = 0.01;

function safeResourceToken(value: string | undefined): string | undefined {
  return value && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)
    ? value
    : undefined;
}

export function getExperimentIdentifier(experiment: Experiment): string {
  return experiment.slug || experiment.id;
}

function experimentToken(experiment: Experiment): string | undefined {
  return safeResourceToken(experiment.slug) ?? safeResourceToken(experiment.id);
}

function command(client: Client, template: string): string {
  return withGlobalFlags(client, template, { preserveProject: true });
}

export function buildExperimentNextCommands(
  client: Client,
  experiment: Experiment
): NextCommand[] {
  const id = experimentToken(experiment);
  const flag = safeResourceToken(experiment.flagSlug);
  if (!id) return [];

  const inspectFlag = flag
    ? {
        label: 'Inspect flag',
        command: command(client, `flags inspect ${flag}`),
      }
    : undefined;

  if (experiment.state === 'draft') {
    return [
      {
        label: 'Start experiment',
        command: command(client, `experiments start ${id} --ramp <percentage>`),
      },
      {
        label: 'Edit settings',
        command: command(client, `experiments update ${id} --file <file>`),
      },
      ...(inspectFlag ? [inspectFlag] : []),
      {
        label: 'Delete experiment',
        command: command(client, `experiments delete ${id} --confirm ${id}`),
      },
    ];
  }

  if (experiment.state === 'running') {
    return [
      {
        label: 'Analyze results',
        command: command(client, `experiments analyze ${id}`),
      },
      {
        label: 'Ramp exposures',
        command: command(
          client,
          `experiments set-ramp ${id} --ramp <percentage>`
        ),
      },
      {
        label: 'Make decision',
        command: command(
          client,
          `experiments decide ${id} --winner <variant-id> --rationale <text>`
        ),
      },
      ...(inspectFlag ? [inspectFlag] : []),
    ];
  }

  return [
    {
      label: 'Analyze results',
      command: command(client, `experiments analyze ${id}`),
    },
    {
      label: 'Return to draft',
      command: command(client, `experiments return-to-draft ${id}`),
    },
    ...(inspectFlag ? [inspectFlag] : []),
    {
      label: 'Delete experiment',
      command: command(client, `experiments delete ${id} --confirm ${id}`),
    },
  ];
}

export function buildListNextCommands(client: Client): NextCommand[] {
  return [
    {
      label: 'Inspect experiment',
      command: command(client, 'experiments inspect <experiment>'),
    },
    {
      label: 'Open experiments',
      command: command(client, 'experiments open'),
    },
    {
      label: 'Create experiment',
      command: command(client, 'experiments create --file <file>'),
    },
  ];
}

export function buildDeletedNextCommands(
  client: Client,
  experiment: Experiment
): NextCommand[] {
  const flag = safeResourceToken(experiment.flagSlug);
  return [
    ...(flag
      ? [
          {
            label: 'Inspect flag',
            command: command(client, `flags inspect ${flag}`),
          },
          {
            label: 'Edit flag',
            command: command(client, `flags open ${flag}`),
          },
        ]
      : []),
    {
      label: 'List experiments',
      command: command(client, 'experiments ls'),
    },
  ];
}

export function printNextCommands(next: NextCommand[]): void {
  if (next.length === 0) return;
  const labelWidth = Math.max(
    ALIGNED_LABEL_WIDTH,
    ...next.map(item => item.label.length + 1)
  );
  output.print('\n');
  for (const item of next) {
    printAlignedLabel(item.label, `\`${item.command}\``, {
      labelWidth,
      emphasis: 'subtle',
    });
  }
}

export function printExperimentsTable(experiments: Experiment[]): void {
  const now = Date.now();
  const rows = experiments.map(experiment => [
    chalk.bold(getExperimentIdentifier(experiment)),
    experiment.state,
    experiment.decision?.outcome ?? '—',
    experiment.flagSlug,
    experiment.rampPercentage === undefined
      ? '—'
      : `${experiment.rampPercentage}%`,
    `${ms(now - experiment.updatedAt)} ago`,
  ]);
  output.print(
    `\n${formatTable(
      ['Experiment', 'State', 'Decision', 'Flag', 'Ramp', 'Updated'],
      ['l', 'l', 'l', 'l', 'r', 'l'],
      [{ name: '', rows }]
    )}\n`
  );
}

function formatTimestamp(timestamp: number | undefined): string {
  return timestamp === undefined ? '—' : new Date(timestamp).toISOString();
}

export function printExperimentDetails(experiment: Experiment): void {
  const metricCount = Object.keys(experiment.metrics ?? {}).length;
  const decision = experiment.decision
    ? experiment.decision.outcome === 'winner'
      ? `Winner: ${experiment.decision.winnerVariantId ?? 'unknown'}`
      : 'Abandoned'
    : '—';

  printAlignedLabel('Experiment', experiment.name);
  printAlignedLabel('ID', experiment.id);
  printAlignedLabel('Slug', experiment.slug ?? '—');
  printAlignedLabel('State', experiment.state);
  printAlignedLabel('Feature Flag', experiment.flagSlug);
  printAlignedLabel('Unit', experimentUnitLabel(experiment));
  printAlignedLabel('Target', `${experiment.targetPercentage}%`);
  printAlignedLabel(
    'Ramp',
    experiment.rampPercentage === undefined
      ? '—'
      : `${experiment.rampPercentage}%`
  );
  printAlignedLabel('Control', experiment.controlVariantId);
  printAlignedLabel('Variants', String(experiment.variants.length));
  printAlignedLabel('Metrics', String(metricCount));
  printAlignedLabel('Decision', decision);
  printAlignedLabel('Ramp ID', experiment.rampId ?? '—');
  printAlignedLabel('Created', formatTimestamp(experiment.createdAt));
  printAlignedLabel('Updated', formatTimestamp(experiment.updatedAt));
}

function metricRole(experiment: Experiment, alias: string): string {
  if (experiment.primaryMetric === alias) return 'Primary';
  if (experiment.guardrailMetrics?.includes(alias)) return 'Guardrail';
  if (experiment.secondaryMetrics?.includes(alias)) return 'Secondary';
  return 'Other';
}

function formatCount(value: number): string {
  return value.toLocaleString('en-US');
}

function roundedPercent(value: number): string {
  return `${(value * 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
}

/**
 * A share or rate with at most two decimals, as the dashboard shows it. A
 * value above 0 that would round to "0%" shows "<0.01%", so it never reads as
 * none.
 */
function formatPercent(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const text = roundedPercent(value);
  return value > 0 && text === '0%' ? '<0.01%' : text;
}

/** The actual p-value: small values keep two significant digits. */
function formatPValue(pValue: number): string {
  if (pValue === 0) return 'p ≈ 0';
  return `p = ${
    pValue < 0.001
      ? pValue.toPrecision(2)
      : pValue.toLocaleString('en-US', { maximumFractionDigits: 3 })
  }`;
}

function plural(count: number, noun: string): string {
  return `${formatCount(count)} ${noun}${count === 1 ? '' : 's'}`;
}

type AnalysisMetric = ExperimentAnalysis['metrics'][string];
type AnalysisVariant = AnalysisMetric['variants'][number];

function metricValue(variant: AnalysisVariant): number | null {
  return (
    variant.conversionRate ??
    variant.overallRate ??
    variant.retentionRate ??
    variant.mean ??
    variant.ratio ??
    null
  );
}

function isRate(type: string): boolean {
  return type === 'conversion' || type === 'funnel' || type === 'retention';
}

function formatMetricValue(type: string, variant: AnalysisVariant): string {
  const value = metricValue(variant);
  if (value === null) return '—';
  return isRate(type)
    ? formatPercent(value)
    : value.toLocaleString('en-US', { maximumFractionDigits: 3 });
}

/**
 * The count behind each value, as its own column so the table stays one row
 * per variant: converted units for rates, retained units for retention, and
 * the total for means. Ratio metrics have none.
 */
const COUNT_COLUMNS: Record<
  string,
  { header: string; value: (variant: AnalysisVariant) => number | undefined }
> = {
  conversion: { header: 'Converted', value: variant => variant.convertedUnits },
  funnel: { header: 'Converted', value: variant => variant.convertedUnits },
  retention: { header: 'Retained', value: variant => variant.retainedUnits },
  mean: { header: 'Total', value: variant => variant.total },
};

const VALUE_HEADERS: Record<string, string> = {
  conversion: 'Conversion',
  funnel: 'Conversion',
  retention: 'Retention',
  mean: 'Mean',
  ratio: 'Ratio',
};

/**
 * Relative lift with its 95% margin, such as `+20% ±12.5%`. The API returns
 * the interval of the absolute difference, so the wider side is divided by
 * the control value: it ignores the control's own uncertainty, which is small
 * at real sample sizes, and never understates an asymmetric interval.
 */
function formatLift(
  variant: AnalysisVariant,
  baselineValue: number | null
): string {
  if (variant.isBaseline || variant.lift === null) return '—';
  if (!Number.isFinite(variant.lift)) return '—';
  // Signed values keep plain rounding: the "<0.01%" floor is for shares.
  const lift = `${variant.lift > 0 ? '+' : variant.lift < 0 ? '-' : ''}${roundedPercent(Math.abs(variant.lift))}`;
  const interval = variant.confidenceInterval;
  if (!interval || !baselineValue) return lift;
  const difference = variant.lift * baselineValue;
  const margin = Math.abs(
    Math.max(difference - interval.lower, interval.upper - difference) /
      baselineValue
  );
  return Number.isFinite(margin) ? `${lift} ±${roundedPercent(margin)}` : lift;
}

function formatResult(variant: AnalysisVariant): string {
  if (variant.isBaseline) return 'Baseline';
  if (variant.pValue === null) return 'Insufficient data';
  return `${variant.isSignificant ? 'Significant' : 'Not significant'} (${formatPValue(variant.pValue)})`;
}

function formatAllocation(facts: ExperimentHealthFacts): string {
  switch (facts.allocation) {
    case 'passed':
      return `No mismatch (${formatPValue(facts.srmPValue)})`;
    case 'mismatch':
      return `Mismatch detected (${formatPValue(facts.srmPValue)})`;
    case 'invalid_allocation':
      return 'Invalid variant weights';
    default:
      return 'Not enough units yet';
  }
}

interface HealthRow {
  label: string;
  value: string;
  status?: boolean;
  attention?: boolean;
}

/**
 * Health rows, aligned to the longest label in the block. Statuses that need
 * attention get the warning gutter; the value always states the status, so
 * meaning never depends on it. `null` separates the three questions.
 */
function printHealthRows(rows: Array<HealthRow | null>): void {
  const width =
    Math.max(
      ...rows.map(row => (row ? strlen(row.label) : 0)),
      ALIGNED_LABEL_WIDTH - 2
    ) + 2;
  for (const row of rows) {
    if (!row) {
      output.print('\n');
      continue;
    }
    const gutter = row.attention ? `${chalk.yellow('!')} ` : '  ';
    const paddedLabel = row.label + ' '.repeat(width - strlen(row.label));
    output.print(
      `${gutter}${row.status ? chalk.bold(paddedLabel) : paddedLabel}${row.status ? chalk.bold(row.value) : row.value}\n`
    );
  }
}

function printTable(
  header: string[],
  align: Array<'l' | 'r'>,
  rows: string[][],
  footer?: string[]
): void {
  const lines = table(
    [
      header.map(cell => chalk.bold(cell)),
      ...rows,
      ...(footer ? [footer] : []),
    ],
    { align, hsep: 2 }
  ).split('\n');
  output.print(`${lines.map(line => `  ${line}`.trimEnd()).join('\n')}\n`);
}

/** Sparkline width: a few weeks of days at full resolution, within 80 columns. */
const TREND_WIDTH = 30;

interface VariantTrend {
  /** Cumulative metric value per day; null before the variant's first units. */
  values: Array<number | null>;
  /** Units enrolled per day. */
  dailyUnits: number[];
  /** Units enrolled so far, per day. */
  cumulativeUnits: number[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Every calendar day from the first to the last, so a day when no variant
 * enrolls still takes a place in the trend and in its day count, like
 * Enrollment Days. Days in another format are kept as they are.
 */
function calendarDays(sortedDays: string[]): string[] {
  if (!sortedDays.every(day => ISO_DAY.test(day))) return sortedDays;
  const first = Date.parse(`${sortedDays[0]}T00:00:00Z`);
  const last = Date.parse(`${sortedDays[sortedDays.length - 1]}T00:00:00Z`);
  const days: string[] = [];
  for (let time = first; time <= last; time += DAY_MS) {
    days.push(new Date(time).toISOString().slice(0, 10));
  }
  return days;
}

/**
 * Per-variant daily series from the primary metric's timeseries, in either the
 * full or the compact format. The API only emits a row on days when a variant
 * enrolls units, so a missing day enrolls 0 units and keeps the last value.
 */
function primaryTrend(
  timeseries: unknown
): { days: string[]; variants: Map<string, VariantTrend> } | null {
  if (
    !timeseries ||
    typeof timeseries !== 'object' ||
    !Array.isArray((timeseries as { points?: unknown }).points)
  ) {
    return null;
  }
  const points = (timeseries as { points: Array<Record<string, unknown>> })
    .points;
  const pointValue = (point: Record<string, unknown>): number | null => {
    for (const key of [
      'value',
      'cumulativeRate',
      'cumulativeMean',
      'cumulativeRatio',
    ]) {
      const value = point[key];
      if (typeof value === 'number' && Number.isFinite(value)) return value;
    }
    return null;
  };
  const byVariant = new Map<
    string,
    Map<string, { value: number | null; units: number; cumulative: number }>
  >();
  const days = new Set<string>();
  for (const point of points) {
    if (typeof point.day !== 'string' || typeof point.variantId !== 'string') {
      continue;
    }
    days.add(point.day);
    const rows = byVariant.get(point.variantId) ?? new Map();
    rows.set(point.day, {
      value: pointValue(point),
      units: typeof point.dailyUnits === 'number' ? point.dailyUnits : 0,
      cumulative:
        typeof point.cumulativeUnits === 'number' ? point.cumulativeUnits : 0,
    });
    byVariant.set(point.variantId, rows);
  }
  if (days.size === 0) return null;
  const sortedDays = calendarDays([...days].sort());
  const variants = new Map<string, VariantTrend>();
  for (const [variantId, rows] of byVariant) {
    let last: number | null = null;
    let enrolled = 0;
    const values: Array<number | null> = [];
    const dailyUnits: number[] = [];
    const cumulativeUnits: number[] = [];
    for (const day of sortedDays) {
      const row = rows.get(day);
      if (row?.value != null) last = row.value;
      if (row) enrolled = row.cumulative;
      values.push(last);
      dailyUnits.push(row?.units ?? 0);
      cumulativeUnits.push(enrolled);
    }
    variants.set(variantId, { values, dailyUnits, cumulativeUnits });
  }
  return { days: sortedDays, variants };
}

/**
 * One range from 0 for every variant, like the dashboard charts' y-axis, so
 * variants are drawn on one scale and can be compared.
 */
function sharedScale(series: Array<Array<number | null>>): {
  min: number;
  max: number;
} {
  const present = series
    .flat()
    .filter((value): value is number => value !== null);
  return {
    min: Math.min(0, ...present),
    max: Math.max(0, ...present),
  };
}

function trendRange(days: string[]): string {
  const first = days[0];
  const last = days[days.length - 1];
  return `${first === last ? first : `${first} → ${last}`} (${plural(days.length, 'day')})`;
}

/** Variants in the order the table lists them, then any others in the trend. */
function orderedTrend(
  trend: { variants: Map<string, VariantTrend> },
  variantOrder: string[]
): Array<[string, VariantTrend]> {
  const ids = [
    ...variantOrder.filter(id => trend.variants.has(id)),
    ...[...trend.variants.keys()].filter(id => !variantOrder.includes(id)),
  ];
  return ids.map(id => [id, trend.variants.get(id) as VariantTrend]);
}

const TREND_TITLES: Record<string, string> = {
  conversion: 'Cumulative Conversion',
  mean: 'Cumulative Mean',
  ratio: 'Cumulative Ratio',
};

/** The primary metric chart: each variant's cumulative value. */
function printMetricTrend(
  metric: AnalysisMetric,
  timeseries: unknown,
  variantOrder: string[]
): void {
  const trend = primaryTrend(timeseries);
  if (!trend) return;
  const rows = orderedTrend(trend, variantOrder);
  const scale = sharedScale(rows.map(([, item]) => item.values));
  output.print('\n');
  printTable(
    ['Variant', TREND_TITLES[metric.type] ?? 'Value'],
    ['l', 'l'],
    rows.map(([id, item]) => [
      id,
      generateSparkline(item.values, { maxLength: TREND_WIDTH, scale }),
    ])
  );
}

/** The units chart: analyzed units per variant, cumulative and per day. */
function printUnitsTrend(timeseries: unknown, variantOrder: string[]): void {
  const trend = primaryTrend(timeseries);
  if (!trend) return;
  const rows = orderedTrend(trend, variantOrder);
  const cumulativeScale = sharedScale(
    rows.map(([, item]) => item.cumulativeUnits)
  );
  const dailyScale = sharedScale(rows.map(([, item]) => item.dailyUnits));
  output.print('\n');
  // The timeseries counts the analysis population, after any exclusion.
  printTable(
    ['Variant', 'Cumulative Analyzed Units', 'Daily Analyzed Units'],
    ['l', 'l', 'l'],
    rows.map(([id, item]) => [
      id,
      generateSparkline(item.cumulativeUnits, {
        maxLength: TREND_WIDTH,
        scale: cumulativeScale,
      }),
      generateSparkline(item.dailyUnits, {
        maxLength: TREND_WIDTH,
        scale: dailyScale,
      }),
    ])
  );
}

function printAnalysisWarning(message: string): void {
  output.print(`${chalk.yellow('!')} ${message}\n`);
}

const ROLE_ORDER: Record<string, number> = {
  Primary: 0,
  Guardrail: 1,
  Secondary: 2,
  Other: 3,
};

const NOT_STARTED = { status: 'not_started', label: 'Not started' } as const;

/** Health of an experiment that has no analysis epoch yet, as the dashboard shows it. */
export const NOT_STARTED_HEALTH: ExperimentHealthAssessment = {
  dataHealth: NOT_STARTED,
  decisionReadiness: NOT_STARTED,
  metricImpact: NOT_STARTED,
};

/** A draft has no results yet: the dashboard's empty state, not an error. */
export function printExperimentNotStarted(experiment: Experiment): void {
  printAlignedLabel('Experiment', experiment.name);
  output.print('\n');
  printHealthRows([
    { label: 'Data Health', value: NOT_STARTED.label, status: true },
    { label: 'Decision Readiness', value: NOT_STARTED.label, status: true },
    { label: 'Metric Impact', value: NOT_STARTED.label, status: true },
  ]);
  output.print(
    '\n  Analysis not started. Start the experiment to collect exposures and measure your metrics.\n'
  );
}

export function printExperimentAnalysis(
  experiment: Experiment,
  analysis: ExperimentAnalysis,
  environment: string
): void {
  const { assessment, facts } = deriveExperimentHealth(experiment, analysis);
  const control = experiment.controlVariantId;

  printAlignedLabel('Experiment', experiment.name);
  printAlignedLabel('Environment', environment);
  printAlignedLabel('Ramp ID', analysis.rampId);
  const trend = primaryTrend(analysis.timeseries);
  if (trend) printAlignedLabel('Trend Window', trendRange(trend.days));

  const health: Array<HealthRow | null> = [];
  const row = (
    label: string,
    value: string,
    options: Pick<HealthRow, 'status' | 'attention'> = {}
  ) => health.push({ label, value, ...options });

  row('Data Health', assessment.dataHealth.label, {
    status: true,
    attention: assessment.dataHealth.status === 'review_needed',
  });
  row('  Sample Ratio', formatAllocation(facts));
  row(
    '  Contaminated',
    `${plural(facts.contaminatedUnits, 'unit')} (${formatPercent(facts.contaminationRate)}), ${analysis.excludeContaminated ? 'excluded' : 'included'}`
  );
  row(
    '  Analyzed Units',
    `${formatCount(facts.analyzedUnits)} of ${formatCount(facts.enrolledUnits)} enrolled`
  );

  health.push(null);
  row('Decision Readiness', assessment.decisionReadiness.label, {
    status: true,
    attention: assessment.decisionReadiness.status === 'review_data',
  });
  row(
    '  Significant',
    facts.primaryMetric
      ? `${formatCount(facts.significantComparisons)} of ${plural(facts.comparisons.length, 'comparison')}`
      : '—'
  );
  if (facts.enrollmentDays !== null) {
    row('  Enrollment Days', formatCount(facts.enrollmentDays));
  }
  if (facts.unitsPerDay !== null) {
    row('  Enrolled Units per Day', formatCount(Math.round(facts.unitsPerDay)));
  }

  health.push(null);
  row('Metric Impact', assessment.metricImpact.label, {
    status: true,
    attention: assessment.metricImpact.status === 'mixed_changes',
  });
  row('  Primary Metric', facts.primaryMetric ?? '—');
  // An unavailable impact has no trustworthy lift to show.
  if (facts.primaryMetric && assessment.metricImpact.status !== 'unavailable') {
    const primary = analysis.metrics[facts.primaryMetric];
    const baseline = primary.variants.find(variant => variant.isBaseline);
    const baselineValue = baseline ? metricValue(baseline) : null;
    for (const variant of facts.comparisons) {
      row(
        `  Relative Lift (${variant.variantId})`,
        formatLift(variant, baselineValue)
      );
    }
  }
  output.print('\n');
  printHealthRows(health);

  // The sample ratio check counts every enrolled unit, contaminated ones included.
  const totalWeight = Object.values(experiment.weights).reduce(
    (sum, weight) => sum + weight,
    0
  );
  const totalObserved = analysis.srm.variants.reduce(
    (sum, variant) => sum + variant.uniqueUnits,
    0
  );
  if (analysis.srm.variants.length > 0) {
    output.print(`\n  ${chalk.bold('Units')}\n`);
    printTable(
      ['Variant', 'Expected', 'Observed', 'Enrolled Units'],
      ['l', 'r', 'r', 'r'],
      analysis.srm.variants.map(variant => [
        // Mark the control unless its ID already says so.
        variant.variantId === control &&
        variant.variantId.toLowerCase() !== 'control'
          ? `${variant.variantId} (control)`
          : variant.variantId,
        totalWeight > 0
          ? formatPercent(
              (experiment.weights[variant.variantId] ?? 0) / totalWeight
            )
          : '—',
        totalObserved > 0
          ? formatPercent(variant.uniqueUnits / totalObserved)
          : '—',
        formatCount(variant.uniqueUnits),
      ]),
      [
        'Total',
        '',
        totalObserved > 0 ? '100%' : '—',
        formatCount(totalObserved),
      ]
    );
    printUnitsTrend(
      analysis.timeseries,
      analysis.srm.variants.map(variant => variant.variantId)
    );
  }

  // Read the decision first, then shipping blockers, then other effects.
  const metrics = Object.entries(analysis.metrics)
    .map(([alias, metric], index) => ({
      alias,
      metric,
      index,
      role: metricRole(experiment, alias),
    }))
    .sort(
      (a, b) =>
        (a.alias === facts.primaryMetric ? -1 : ROLE_ORDER[a.role]) -
          (b.alias === facts.primaryMetric ? -1 : ROLE_ORDER[b.role]) ||
        a.index - b.index
    );
  for (const { alias, metric, role } of metrics) {
    const baseline = metric.variants.find(variant => variant.isBaseline);
    const baselineValue = baseline ? metricValue(baseline) : null;
    output.print(`\n  ${chalk.bold(alias)} (${role.toLowerCase()})\n`);
    if (metric.variants.length === 0) {
      output.print('  No results for this metric yet.\n');
      continue;
    }
    const count = COUNT_COLUMNS[metric.type];
    const showCount =
      count !== undefined &&
      metric.variants.some(variant => count.value(variant) !== undefined);
    printTable(
      [
        'Variant',
        ...(showCount ? [count.header] : []),
        'Analyzed Units',
        VALUE_HEADERS[metric.type] ?? 'Value',
        'Relative Lift',
        'Result',
      ],
      ['l', ...(showCount ? (['r'] as const) : []), 'r', 'r', 'r', 'l'],
      metric.variants.map(variant => {
        const countValue = showCount ? count.value(variant) : undefined;
        return [
          variant.variantId,
          ...(showCount
            ? [
                countValue === undefined
                  ? '—'
                  : formatCount(Math.round(countValue)),
              ]
            : []),
          formatCount(variant.exposedUnits),
          formatMetricValue(metric.type, variant),
          formatLift(variant, baselineValue),
          formatResult(variant),
        ];
      })
    );
    // The API returns a timeseries for the requested metric only.
    if (alias === analysis.primaryMetric) {
      printMetricTrend(
        metric,
        analysis.timeseries,
        metric.variants.map(variant => variant.variantId)
      );
    }
  }

  const warnings: string[] = [];
  if (facts.allocation === 'mismatch') {
    warnings.push(
      `Sample ratio mismatch detected (${formatPValue(facts.srmPValue)}). Assignment or logging may be biased; explain the mismatch before trusting comparisons.`
    );
  } else if (facts.allocation === 'invalid_allocation') {
    warnings.push(
      'The variant weights are invalid, so the sample ratio check could not run. Check the weights before trusting comparisons.'
    );
  }
  if (facts.contaminatedUnits > 0) {
    const units = `${plural(facts.contaminatedUnits, 'unit')} (${formatPercent(facts.contaminationRate)}) saw more than one variant`;
    warnings.push(
      analysis.excludeContaminated
        ? `${units}. ${facts.contaminatedUnits === 1 ? 'It is' : 'They are'} excluded from the analysis, but Data Health stays in review until you find why units saw more than one variant.`
        : `${units} and ${facts.contaminatedUnits === 1 ? 'is' : 'are'} included. Re-run with --exclude-contaminated to check whether the results hold.`
    );
  }
  warnings.push(...analysis.warnings);
  if (warnings.length > 0) output.print('\n');
  for (const warning of warnings) printAnalysisWarning(warning);
}

/**
 * `trust` and `sampleSize` predate the health statuses and use other rules, so
 * they can disagree with `health`. They stay for compatibility and say so.
 */
const LEGACY_ASSESSMENT = 'Use assessment.health instead.';

export function assessExperimentAnalysis(
  experiment: Experiment,
  analysis: ExperimentAnalysis
): ExperimentAnalysisAssessment {
  const issues: ExperimentAnalysisAssessment['sampleSize']['issues'] = [];
  let hasSampleSizeEstimate = false;

  for (const [alias, metric] of Object.entries(analysis.metrics)) {
    const control = metric.variants.find(variant => variant.isBaseline);
    if (!control) continue;

    for (const variant of metric.variants) {
      if (variant.isBaseline || variant.requiredSampleSize == null) continue;
      hasSampleSizeEstimate = true;

      const smallerArm = Math.min(control.exposedUnits, variant.exposedUnits);
      if (smallerArm >= variant.requiredSampleSize) continue;
      issues.push({
        metric: alias,
        role: metricRole(experiment, alias),
        variantId: variant.variantId,
        controlUnits: control.exposedUnits,
        variantUnits: variant.exposedUnits,
        requiredUnitsPerArm: variant.requiredSampleSize,
        remainingUnitsInSmallerArm: variant.requiredSampleSize - smallerArm,
      });
    }
  }

  const reasons: ExperimentAnalysisAssessment['trust']['reasons'] = [];
  const hasExposureInvariantFailure = analysis.warnings.some(warning =>
    warning.startsWith('Exposure invariant failed')
  );
  const contaminationRatio =
    analysis.contamination.totalUnits > 0
      ? analysis.contamination.contaminatedUnits /
        analysis.contamination.totalUnits
      : 0;
  const includesMaterialContamination =
    contaminationRatio >= CONTAMINATION_WARNING_RATIO &&
    !analysis.excludeContaminated;

  if (!analysis.srm.isValid) reasons.push('sample_ratio_mismatch');
  if (hasExposureInvariantFailure) reasons.push('exposure_invariant_failed');
  if (includesMaterialContamination) reasons.push('contamination_included');
  if (issues.length > 0) reasons.push('insufficient_sample_size');

  let trust: ExperimentAnalysisAssessment['trust'];
  if (!analysis.srm.isValid || hasExposureInvariantFailure) {
    trust = {
      status: 'failed',
      summary:
        !analysis.srm.isValid && hasExposureInvariantFailure
          ? 'Do not trust — data quality checks failed'
          : !analysis.srm.isValid
            ? 'Do not trust — sample ratio mismatch'
            : 'Do not trust — exposure counts disagree',
      reasons,
    };
  } else if (includesMaterialContamination) {
    trust = {
      status: 'caution',
      summary: 'Use caution — contaminated units are included',
      reasons,
    };
  } else if (issues.length > 0) {
    trust = {
      status: 'directional',
      summary: 'Directional only — insufficient sample size',
      reasons,
    };
  } else {
    trust = {
      status: 'passed',
      summary: 'Health checks passed',
      reasons,
    };
  }

  return {
    health: deriveExperimentHealth(experiment, analysis).assessment,
    trust: { ...trust, deprecated: LEGACY_ASSESSMENT },
    sampleSize: {
      status:
        issues.length > 0
          ? 'insufficient'
          : hasSampleSizeEstimate
            ? 'no_insufficiency_detected'
            : 'unavailable',
      issues,
      deprecated: LEGACY_ASSESSMENT,
    },
  };
}

/** Widths of the padded columns; Enrollment is last and never padded. */
export interface DiagnosedColumnWidths {
  time: number;
  kind: number;
  what: number;
  variant: number;
  unit: number;
}

/**
 * Widths for a tail that starts on an empty page: an ISO timestamp, the longer
 * of `exposure`/`event`, the longest metric event name we expect, the longer
 * of `treatment`/`control`, and the 21-character unit ids the SDK generates.
 */
const DEFAULT_DIAGNOSED_COLUMN_WIDTHS: DiagnosedColumnWidths = {
  time: 24,
  kind: 8,
  what: 26,
  variant: 9,
  unit: 21,
};

const DIAGNOSED_HEADERS = {
  time: 'Time',
  kind: 'Kind',
  what: 'What',
  variant: 'Variant',
  unit: 'Unit',
  enrollment: 'Enrollment',
} as const;

/**
 * Sizes each padded column to its header and the longest cell on the page,
 * so a long unit or event name doesn't push the rest of its row out of line.
 * `formatTable` would do the same, but a tail needs the widths before its rows
 * exist, so the tail reuses the page's widths. A later, longer tail value
 * pushes only its own row's later cells right. An empty page falls back to
 * `DEFAULT_DIAGNOSED_COLUMN_WIDTHS`.
 */
export function diagnosedColumnWidths(
  events: readonly DiagnosedEvent[]
): DiagnosedColumnWidths {
  if (events.length === 0) return DEFAULT_DIAGNOSED_COLUMN_WIDTHS;
  const width = (column: keyof DiagnosedColumnWidths) =>
    Math.max(
      strlen(DIAGNOSED_HEADERS[column]),
      ...events.map(event => strlen(diagnosedEventCells[column](event)))
    );
  return {
    time: width('time'),
    kind: width('kind'),
    what: width('what'),
    variant: width('variant'),
    unit: width('unit'),
  };
}

/** Rows between header repeats, so the columns stay readable as a tail grows. */
const DIAGNOSED_HEADER_INTERVAL = 50;

/** The experiment's unit, rendered the one way `inspect` renders it. */
export function experimentUnitLabel(experiment: Experiment): string {
  return `${experiment.base.kind}.${experiment.base.attribute}`;
}

export function printExperimentDiagnosis(
  experiment: Experiment,
  diagnosis: ExperimentDiagnosis,
  { follow = false }: { follow?: boolean } = {}
): void {
  printAlignedLabel('Experiment', getExperimentIdentifier(experiment));
  printAlignedLabel('Unit', experimentUnitLabel(experiment));
  printAlignedLabel('Environment', diagnosis.environment);
  printAlignedLabel(
    'Window',
    `${diagnosis.window.start} → ${diagnosis.window.end}`
  );
  if (diagnosis.projectId !== experiment.projectId) {
    printAlignedLabel('Data Project', diagnosis.projectId);
  }
  // No unit or event counts: they would cover only this page, and read like
  // the analysis's totals. The dashboard's Diagnostics tab shows none either.

  if (diagnosis.events.length === 0) {
    output.print(
      `\n${chalk.yellow('!')} No exposures or metric events in this window. Analytics ingestion is asynchronous, so recent activity may not have landed yet.\n`
    );
    return;
  }

  const metricEvents = diagnosis.events.filter(event => event.kind === 'event');
  const unitlessEvents = metricEvents.filter(event => !event.unit).length;
  const contaminating = diagnosis.events.filter(
    event => event.contaminates
  ).length;
  const notes = [
    diagnosis.staleRampExposures > 0
      ? `${chalk.yellow('!')} ${String(diagnosis.staleRampExposures)} of these exposures came from an earlier ramp, so the current analysis excludes them.`
      : undefined,
    unitlessEvents > 0
      ? `${chalk.yellow('!')} ${plural(unitlessEvents, 'metric event')} ${unitlessEvents === 1 ? 'has' : 'have'} no ${diagnosis.unitKey} field, so the analysis can't attribute ${unitlessEvents === 1 ? 'it' : 'them'} to a unit.`
      : undefined,
    contaminating > 0
      ? `${chalk.yellow('!')} ${plural(contaminating, 'exposure')} ${contaminating === 1 ? 'contaminates its unit' : 'contaminate their units'}, which enrolled earlier on this page. The analysis keeps such a unit in its first variant unless \`analyze\` runs with --exclude-contaminated.`
      : undefined,
    metricEvents.some(event => event.exposedVariantId !== undefined)
      ? "Metric events carry no variant. Their Variant is the variant of the unit's newest exposure on this page."
      : undefined,
    // A tail is not a page, so it is never "showing the newest N only".
    diagnosis.truncated && !follow
      ? `${chalk.yellow('!')} Showing the newest ${String(diagnosis.events.length)} events only; older rows exist. Raise --limit to see more.`
      : undefined,
    diagnosis.metricEventNames.length === 0
      ? `${chalk.yellow('!')} This experiment configures no metrics, so only exposures are shown.`
      : undefined,
  ].filter((note): note is string => note !== undefined);

  // A tail appends downwards, so it reads oldest first and the live rows
  // continue the sequence. A static page reads newest first, like the other
  // tables. Either way the header leads.
  const widths = diagnosedColumnWidths(diagnosis.events);
  const rows = (
    follow ? [...diagnosis.events].reverse() : diagnosis.events
  ).map(event => diagnosedEventRow(event, widths));

  output.print('\n');
  if (follow) {
    for (const note of notes) output.print(`${note}\n`);
    if (notes.length > 0) output.print('\n');
  }
  output.print(`${diagnosedHeader(widths)}\n`);
  for (const row of rows) output.print(`${row}\n`);
  if (follow) return;
  output.print('\n');
  for (const note of notes) output.print(`${note}\n`);
}

/**
 * Prints tail rows with the page's column widths, reprinting the header every
 * `DIAGNOSED_HEADER_INTERVAL` rows so the columns are never far off-screen.
 * Seeded with the rows the page already printed, so the repeats are spaced
 * against the whole stream rather than restarting at the first live row. An
 * empty page printed no header, so its tail starts with one.
 */
export function createDiagnosedEventPrinter(
  printedSoFar = 0,
  widths: DiagnosedColumnWidths = DEFAULT_DIAGNOSED_COLUMN_WIDTHS,
  { headerFirst = false }: { headerFirst?: boolean } = {}
): (event: DiagnosedEvent) => void {
  let printed = printedSoFar;
  let needsHeader = headerFirst;
  return event => {
    if (
      needsHeader ||
      (printed > 0 && printed % DIAGNOSED_HEADER_INTERVAL === 0)
    ) {
      output.print(`${diagnosedHeader(widths)}\n`);
      needsHeader = false;
    }
    output.print(`${diagnosedEventRow(event, widths)}\n`);
    printed += 1;
  };
}

function diagnosedEventRow(
  event: DiagnosedEvent,
  widths: DiagnosedColumnWidths
): string {
  return diagnosedRow(
    {
      time: diagnosedEventCells.time(event),
      kind: diagnosedEventCells.kind(event),
      what: diagnosedEventCells.what(event),
      variant: diagnosedEventCells.variant(event),
      unit: diagnosedEventCells.unit(event),
      enrollment: diagnosedEventCells.enrollment(event),
    },
    widths
  );
}

function diagnosedHeader(widths: DiagnosedColumnWidths): string {
  return chalk.dim(diagnosedRow(DIAGNOSED_HEADERS, widths));
}

function diagnosedRow(
  cells: Record<keyof typeof DIAGNOSED_HEADERS, string>,
  widths: DiagnosedColumnWidths
): string {
  return [
    padCell(cells.time, widths.time),
    padCell(cells.kind, widths.kind),
    padCell(cells.what, widths.what),
    padCell(cells.variant, widths.variant),
    padCell(cells.unit, widths.unit),
    cells.enrollment,
  ]
    .join('  ')
    .trimEnd();
}

/**
 * The same cells as the dashboard's Diagnostics tab, so both show the same
 * things. Text carries every meaning; color only tells the kinds apart.
 */
const diagnosedEventCells = {
  time: (event: DiagnosedEvent) => chalk.gray(event.timestamp),
  kind: (event: DiagnosedEvent) =>
    event.kind === 'exposure'
      ? chalk.cyan(event.kind)
      : chalk.magenta(event.kind),
  what: (event: DiagnosedEvent) => diagnosedEventName(event),
  variant: (event: DiagnosedEvent) => diagnosedVariant(event),
  unit: (event: DiagnosedEvent) =>
    event.unit ?? (event.kind === 'event' ? 'No Unit' : chalk.dim('—')),
  enrollment: (event: DiagnosedEvent) => diagnosedEnrollment(event),
};

/**
 * An exposure shows the variant it served. Outside Ramp hides it, because the
 * unit got the experiment's default variant, which says nothing. A metric
 * event carries no variant, so it shows the variant of the unit's newest
 * exposure on the page, or `—` when the page has none.
 */
function diagnosedVariant(event: DiagnosedEvent): string {
  const variant =
    event.kind === 'event'
      ? event.exposedVariantId
      : event.assignmentReason === 'not-enrolled'
        ? undefined
        : event.variantId;
  return variant ?? chalk.dim('—');
}

/** Why an exposure doesn't enroll its unit, keyed by `assignmentReason`. */
const NOT_ENROLLED_REASONS: Record<string, string> = {
  override: 'Override',
  'not-enrolled': 'Outside Ramp',
  targeted: 'Targeted',
  variant: 'Fixed Variant',
  split: 'Split',
  rollout: 'Rollout',
};

/**
 * Says whether an exposure enrolls its unit in the current analysis, and if
 * not, why, with the dashboard's wording. Only a random assignment from the
 * current ramp enrolls the unit. An exposure whose SDK reports no reason
 * shows `—`, as on the dashboard: nothing says whether it enrolled the unit.
 */
function diagnosedEnrollment(event: DiagnosedEvent): string {
  if (event.kind !== 'exposure') return chalk.dim('—');
  // An SDK that reports no reason says nothing about enrollment, but the
  // analysis still counts the exposure as contaminating.
  if (!event.assignmentReason) {
    return event.contaminates ? CONTAMINATES : chalk.dim('—');
  }
  const contamination = event.contaminates ? `, ${CONTAMINATES}` : '';
  if (event.assignmentReason === 'experiment') {
    if (event.earlierRamp) return 'Not Enrolled (Earlier Ramp)';
    return event.contaminates
      ? `Enrolled (Other Variant${contamination})`
      : 'Enrolled';
  }
  const reason =
    NOT_ENROLLED_REASONS[event.assignmentReason] ?? event.assignmentReason;
  return `Not Enrolled (${reason}${contamination})`;
}

/** The dashboard's wording, shown only when the page proves it. */
const CONTAMINATES = 'Contaminates Unit';

/** Pads to a visible width, since colouring adds bytes that do not print. */
function padCell(value: string, width: number): string {
  return value + ' '.repeat(Math.max(0, width - strlen(value)));
}

function diagnosedEventName(event: DiagnosedEvent): string {
  // An exposure's event name repeats the experiment the caller asked for, and
  // the Kind column already says it's an exposure.
  return event.name ?? chalk.dim('—');
}

/**
 * Cells shared by the table and the live tail, so a row reads the same either
 * way. The tail cannot use `formatTable`, which needs every row up front.
 */
