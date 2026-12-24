export type BreakdownPeriod = 'daily' | 'weekly' | 'monthly';

export type GroupByDimension = 'project' | 'region' | 'team';

type CostDimension = 'product' | GroupByDimension;

export type CostAttribution = 'calibrated_estimate' | 'uncalibrated_estimate';

export type UsageScopeKind = 'team' | 'organization';

export interface MetricUnit {
  kind: string;
  name?: string;
  singular?: string;
  plural?: string;
}

export interface CostMetric {
  slug: string;
  title: string;
  unit: MetricUnit | null;
}

export interface CostMetricGroup {
  dimensionValues: Partial<Record<CostDimension, string | null>>;
  metrics: string[];
  values: number[][];
  totalValue: number[];
  flatRate?: boolean;
  role?: 'team' | 'unallocated' | 'org_total';
}

export interface CostMetricView {
  groupBy: string[];
  results: CostMetricGroup[];
}

export interface CostMetricsResponse {
  metrics: CostMetric[];
  from: string;
  to: string;
  queriedAt: string;
  availableCurrencies?: UsageData['costUnit'][];
  costAttribution?: CostAttribution;
  results: {
    granularity: {
      unit: 'hour' | 'day' | 'week' | 'month';
      step: number;
    };
    times: string[];
    dimensionsMeta: Partial<
      Record<
        CostDimension,
        { values?: Record<string, { title?: string; category?: string }> }
      >
    >;
    views: Record<string, CostMetricView>;
  };
}

export interface ServiceAggregation {
  name: string;
  product: string;
  quantity: number;
  unit?: string;
  singularUnit?: string;
  unitKind?: string;
  cost: number;
  included: boolean;
  category: 'usage' | 'subscription';
}

export interface Aggregation {
  services: Map<string, ServiceAggregation>;
  totalCost: number;
}

export type PeriodAggregation = Aggregation;

export type GroupAggregation = Aggregation;

export interface CreditSummary {
  cadence?: 'one_time' | 'annual' | 'monthly' | 'quarterly' | 'semi_annual';
  currency: string;
  allocated: number;
  /** Consumed from active credit blocks, not necessarily within the query period. */
  used: number;
  remaining: number;
}

export interface CommitmentUsageResponse {
  creditLedgers: Array<{
    currency: string;
    title: string;
    periodStart: string;
    periodEnd: string;
    total: number;
    remaining: number;
  }>;
  cadence?: CreditSummary['cadence'];
}

export interface UsageData {
  contextName: string;
  contextType: 'team' | 'personal account';
  scope?: string;
  scopeKind: UsageScopeKind;
  costAttribution?: CostAttribution;
  fromDisplay: string;
  toDisplay: string;
  usageThrough: string;
  usingDefaults: boolean;
  costUnit: 'USD' | 'managed_infrastructure_units';
  creditBalance?: CreditSummary;
  services: Map<string, ServiceAggregation>;
  periodUsage: Map<string, PeriodAggregation>;
  groupByUsage: Map<string, GroupAggregation>;
  totalCost: number;
}

export interface OutputOptions {
  data: UsageData;
  breakdownPeriod?: BreakdownPeriod;
  groupByDimension?: GroupByDimension;
  startTime: number;
}

export interface JsonOutputOptions {
  data: UsageData;
  fromDate: string;
  toDate: string;
  breakdownPeriod?: BreakdownPeriod;
  groupByDimension?: GroupByDimension;
}
