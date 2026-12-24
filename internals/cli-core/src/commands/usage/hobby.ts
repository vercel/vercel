import type Client from '../../util/client';
import type { Team } from '@vercel-internals/types';
import { getPeriodKey } from '../../util/billing/period-utils';
import type { BreakdownPeriod, GroupByDimension, MetricUnit } from './types';

export type HobbyGroupByDimension = Exclude<GroupByDimension, 'team'>;

/**
 * Hobby allowances that pause projects when used up, keyed by the pricing
 * product slug from `GET /v1/billing/pricing`. `metric` is the
 * `/v1/usage-metrics/query` slug the dashboard's usage charts use, and `unit`
 * is the unit the pricing endpoint states the included quantity in.
 *
 * `regionDimension` is the query dimension that splits usage by region for this
 * metric. `--group-by project` instead splits on `resourceId`, the dimension the
 * usage API uses for the project behind each usage record.
 *
 * The pricing endpoint doesn't return the billable item behind each product,
 * so this mirrors `HOBBY_PRODUCTS` in vercel/api's
 * `services/api-billing/src/utils/pricing.ts`. Every meter here is one the
 * Hobby limit increase scales.
 */
const HOBBY_ALLOWANCE_METRICS: Record<
  string,
  {
    metric: string;
    regionDimension: string;
    unit?: { kind: string; name: string };
  }
> = {
  'active-cpu': {
    metric: 'fluid_cpu_duration',
    regionDimension: 'computeRegion',
    unit: { kind: 'duration', name: 'hour' },
  },
  'provisioned-memory': {
    metric: 'fluid_duration',
    regionDimension: 'computeRegion',
    unit: { kind: 'computeTime', name: 'gigabyte-hour' },
  },
  'function-invocations': {
    metric: 'function_invocations',
    regionDimension: 'computeRegion',
  },
  'cdn-requests': {
    metric: 'edge_requests',
    regionDimension: 'billableRegion',
  },
  'fast-data-transfer': {
    metric: 'fast_data_transfer',
    regionDimension: 'billableRegion',
    unit: { kind: 'digitalStorage', name: 'gigabyte' },
  },
  'fast-origin-transfer': {
    metric: 'fast_origin_transfer',
    regionDimension: 'billableRegion',
    unit: { kind: 'digitalStorage', name: 'gigabyte' },
  },
};

const BREAKDOWN_GRANULARITY: Record<
  BreakdownPeriod,
  { unit: 'day' | 'week' | 'month'; step: number }
> = {
  daily: { unit: 'day', step: 1 },
  weekly: { unit: 'week', step: 1 },
  monthly: { unit: 'month', step: 1 },
};

// Sizes in each kind's base unit (bytes, milliseconds, byte-milliseconds), as
// in @vercel/usage-units.
const UNIT_SIZES: Record<string, number> = {
  byte: 1,
  kilobyte: 1e3,
  megabyte: 1e6,
  gigabyte: 1e9,
  microsecond: 1e-3,
  millisecond: 1,
  second: 1e3,
  minute: 6e4,
  hour: 3.6e6,
  'byte-millisecond': 1,
  'megabyte-millisecond': 1e6,
  'gigabyte-hour': 1e9 * 3.6e6,
};

interface PricingProduct {
  slug: string;
  name: string;
  unit: { singular: string; plural: string } | null;
  included: { quantity: string; period: string } | null;
  overage: 'billed' | 'blocked' | null;
}

interface UsageDimensionMeta {
  values?: Record<string, { title?: string }>;
}

interface UsageMetricGroupResult {
  dimensionValues: Record<string, string | null>;
  totalValue: number;
}

interface UsageMetricTimeseriesResult extends UsageMetricGroupResult {
  values: number[];
}

interface UsageMetricView<TResult> {
  groupBy: string[];
  results: TResult[];
}

interface UsageMetricScalarResults {
  format: 'scalar';
  totalValue: number;
  views?: Record<string, UsageMetricView<UsageMetricGroupResult>>;
  dimensionsMeta?: Record<string, UsageDimensionMeta>;
}

interface UsageMetricTimeseriesResults {
  format: 'timeseries';
  totalValue: number;
  times: string[];
  views?: Record<string, UsageMetricView<UsageMetricTimeseriesResult>>;
  dimensionsMeta?: Record<string, UsageDimensionMeta>;
}

type UsageMetricResults =
  | UsageMetricScalarResults
  | UsageMetricTimeseriesResults;

interface UsageMetricResponse {
  metric: { slug: string; title: string; unit: MetricUnit | null };
  results: UsageMetricResults;
}

export interface HobbyAllowanceGroup {
  /** Raw dimension value (project ID or region code), or null if unattributed/global. */
  id: string | null;
  /** Resolved display name, falling back to id or '(unattributed)' / '(global)'. */
  name: string;
  used: number;
  percentUsed: number;
}

export interface HobbyAllowancePeriod {
  /** Period key: YYYY-MM-DD (daily), YYYY-Www (weekly), or YYYY-MM (monthly). */
  periodKey: string;
  used: number;
  percentUsed: number;
}

export interface HobbyAllowance {
  name: string;
  product: string;
  metric: string;
  used: number;
  included: number;
  /** The included amount after an active limit increase. */
  limit: number;
  unit?: string;
  singularUnit?: string;
  percentUsed: number;
  period: string;
  overage: PricingProduct['overage'];
  /** Present when `--group-by` was requested, sorted by `used` descending. */
  groups?: HobbyAllowanceGroup[];
  /** Present when `--breakdown` was requested, sorted chronologically by `periodKey`. */
  periods?: HobbyAllowancePeriod[];
}

export interface LimitIncrease {
  multiplier: number;
  expiresAt: string;
}

export function getActiveLimitIncrease(
  billing: Team['billing'] | undefined,
  now = Date.now()
): LimitIncrease | undefined {
  // Same rule as the dashboard: only the first modifier, and only while active.
  const modifier = billing?.hobbyBlockThresholdModifier?.[0];
  if (
    !modifier ||
    modifier.multiplier <= 1 ||
    modifier.startsAt > now ||
    modifier.expiresAt <= now
  ) {
    return undefined;
  }
  return {
    multiplier: modifier.multiplier,
    expiresAt: new Date(modifier.expiresAt).toISOString(),
  };
}

export async function fetchHobbyAllowances(
  client: Client,
  {
    teamId,
    from,
    to,
    limitIncrease,
    breakdownPeriod,
    groupByDimension,
  }: {
    teamId?: string;
    from: string;
    to: string;
    limitIncrease?: LimitIncrease;
    breakdownPeriod?: BreakdownPeriod;
    groupByDimension?: HobbyGroupByDimension;
  }
): Promise<HobbyAllowance[]> {
  const teamQuery = teamId ? `?${new URLSearchParams({ teamId })}` : '';
  const pricing = await client.fetch<{ products: PricingProduct[] }>(
    `/v1/billing/pricing${teamQuery}`,
    { useCurrentTeam: false }
  );
  const products = pricing.products.filter(
    product => product.included && HOBBY_ALLOWANCE_METRICS[product.slug]
  );

  const allowances = await Promise.all(
    products.map(async product => {
      const { metric, regionDimension, unit } =
        HOBBY_ALLOWANCE_METRICS[product.slug];
      const dimensionName = groupByDimension
        ? groupByDimension === 'project'
          ? 'resourceId'
          : regionDimension
        : undefined;
      const views = dimensionName
        ? { total: { groupBy: [] }, byGroup: { groupBy: [dimensionName] } }
        : { total: { groupBy: [] } };
      const query = breakdownPeriod
        ? {
            format: 'timeseries' as const,
            granularity: BREAKDOWN_GRANULARITY[breakdownPeriod],
            views,
          }
        : { format: 'scalar' as const, views };
      const response = await client.fetch<UsageMetricResponse>(
        `/v1/usage-metrics/query${teamQuery}`,
        {
          method: 'POST',
          body: {
            metric,
            from,
            to,
            ...query,
            userAgent: 'vercel-cli.usage',
          },
          useCurrentTeam: false,
        }
      );
      const toAllowanceQuantity = (value: number): number => {
        const converted = convertToAllowanceUnit(
          value,
          response.metric.unit,
          unit
        );
        if (converted === undefined) {
          throw new Error(
            `Couldn't compare ${product.name} usage with its included amount. The usage API returned an unexpected unit.`
          );
        }
        return converted;
      };
      const used = toAllowanceQuantity(response.results.totalValue);
      const included = Number(product.included!.quantity);
      const limit = included * (limitIncrease?.multiplier ?? 1);
      const allowance: HobbyAllowance = {
        name: product.name,
        product: product.slug,
        metric,
        used,
        included,
        limit,
        unit: product.unit?.plural,
        singularUnit: product.unit?.singular,
        percentUsed: limit > 0 ? (used / limit) * 100 : 0,
        period: product.included!.period,
        overage: product.overage,
      };

      if (dimensionName && groupByDimension) {
        allowance.groups = getAllowanceGroups({
          results: response.results,
          dimensionName,
          groupByDimension,
          limit,
          toAllowanceQuantity,
        });
      }
      if (breakdownPeriod) {
        allowance.periods = getAllowancePeriods({
          results: response.results,
          productName: product.name,
          breakdownPeriod,
          limit,
          toAllowanceQuantity,
        });
      }

      return allowance;
    })
  );

  return allowances.sort((a, b) => b.percentUsed - a.percentUsed);
}

function getAllowanceGroups({
  results,
  dimensionName,
  groupByDimension,
  limit,
  toAllowanceQuantity,
}: {
  results: UsageMetricResults;
  dimensionName: string;
  groupByDimension: HobbyGroupByDimension;
  limit: number;
  toAllowanceQuantity: (value: number) => number;
}): HobbyAllowanceGroup[] {
  const view = results.views?.byGroup;
  if (!view || !view.groupBy.includes(dimensionName)) {
    throw new Error(
      `Usage cannot be grouped by ${groupByDimension} for this team.`
    );
  }
  const metaValues = results.dimensionsMeta?.[dimensionName]?.values ?? {};
  const fallbackName =
    groupByDimension === 'project' ? '(unattributed)' : '(global)';
  const getGroupName = (id: string | null): string => {
    if (id === null) return fallbackName;
    const meta = Object.hasOwn(metaValues, id) ? metaValues[id] : undefined;
    return meta?.title || id;
  };

  // Duplicate null or empty dimension values collapse into one row.
  const usedById = new Map<string | null, number>();
  for (const result of view.results) {
    const rawId = result.dimensionValues[dimensionName];
    const id = rawId && rawId.length > 0 ? rawId : null;
    usedById.set(
      id,
      (usedById.get(id) ?? 0) + toAllowanceQuantity(result.totalValue)
    );
  }

  const groups = Array.from(usedById, ([id, used]) => ({
    id,
    name: getGroupName(id),
    used,
    percentUsed: limit > 0 ? (used / limit) * 100 : 0,
  }));

  return groups.sort(
    (a, b) =>
      b.used - a.used ||
      a.name.localeCompare(b.name) ||
      (a.id ?? '').localeCompare(b.id ?? '')
  );
}

function getAllowancePeriods({
  results,
  productName,
  breakdownPeriod,
  limit,
  toAllowanceQuantity,
}: {
  results: UsageMetricResults;
  productName: string;
  breakdownPeriod: BreakdownPeriod;
  limit: number;
  toAllowanceQuantity: (value: number) => number;
}): HobbyAllowancePeriod[] {
  const unexpectedResponse = () =>
    new Error(
      `Couldn't break down ${productName} usage by period. The usage API returned an unexpected time-series response.`
    );

  if (results.format !== 'timeseries' || !Array.isArray(results.times)) {
    throw unexpectedResponse();
  }

  const totalResults = results.views?.total?.results;
  if (!Array.isArray(totalResults) || totalResults.length > 1) {
    throw unexpectedResponse();
  }
  if (totalResults.length === 1 && !Array.isArray(totalResults[0].values)) {
    throw unexpectedResponse();
  }

  const { times, totalValue } = results;
  const values = totalResults[0]?.values ?? [];
  if (values.length !== times.length) {
    throw unexpectedResponse();
  }
  // When a metric has no rows in the range, /v1/usage-metrics/query returns
  // totalValue: 0, times: [], and views.total.results: [].
  if (times.length === 0 && totalValue !== 0) {
    throw unexpectedResponse();
  }

  const usedByPeriod = new Map<string, number>();
  for (const [index, time] of times.entries()) {
    const periodKey = getPeriodKey(time, breakdownPeriod);
    const used = toAllowanceQuantity(values[index]);
    usedByPeriod.set(periodKey, (usedByPeriod.get(periodKey) ?? 0) + used);
  }

  const periods = Array.from(usedByPeriod, ([periodKey, used]) => ({
    periodKey,
    used,
    percentUsed: limit > 0 ? (used / limit) * 100 : 0,
  }));

  return periods.sort((a, b) => a.periodKey.localeCompare(b.periodKey));
}

function convertToAllowanceUnit(
  value: number,
  metricUnit: MetricUnit | null,
  allowanceUnit: { kind: string; name: string } | undefined
): number | undefined {
  // Counts (requests, invocations) need no conversion.
  if (!allowanceUnit) return value;
  if (metricUnit?.kind !== allowanceUnit.kind || !metricUnit.name) {
    return undefined;
  }
  const from = UNIT_SIZES[metricUnit.name];
  const to = UNIT_SIZES[allowanceUnit.name];
  if (from === undefined || to === undefined) return undefined;
  return (value * from) / to;
}
