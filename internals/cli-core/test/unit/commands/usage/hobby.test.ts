import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeams } from '../../../mocks/team';
import usage from '../../../../src/commands/usage';
import type { MetricUnit } from '../../../../src/commands/usage/types';

const NOW = new Date('2026-11-28T12:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;
// The usage API counts provisioned memory in megabyte-milliseconds, and one
// gigabyte is 1,000 megabytes.
const GIGABYTE_HOUR_MS = 1000 * HOUR_MS;
const GIGABYTE = 1e9;
const FROM = '2026-10-29T12:00:00.000Z';
const TO = NOW.toISOString();

const run = () => usage(client, client.argv.slice(3));

function hobbyProduct(
  slug: string,
  name: string,
  quantity: string,
  unit: { singular: string; plural: string }
) {
  return {
    slug,
    name,
    type: 'metered',
    unit,
    availability: 'available',
    requiredPlan: null,
    included: { quantity, period: 'rolling_30_days' },
    overage: 'blocked',
    interval: null,
    rates: [],
  };
}

type HobbyProduct = ReturnType<typeof hobbyProduct>;

const FUNCTION_INVOCATIONS_PRODUCT = hobbyProduct(
  'function-invocations',
  'Function Invocations',
  '1000000',
  { singular: 'invocation', plural: 'invocations' }
);
const FAST_ORIGIN_TRANSFER_PRODUCT = hobbyProduct(
  'fast-origin-transfer',
  'Fast Origin Transfer',
  '10',
  { singular: 'GB', plural: 'GB' }
);
const ALL_HOBBY_PRODUCTS: HobbyProduct[] = [
  FUNCTION_INVOCATIONS_PRODUCT,
  FAST_ORIGIN_TRANSFER_PRODUCT,
];

function usePricing(extraProducts: HobbyProduct[] = []) {
  const queries: unknown[] = [];
  client.scenario.get('/v1/billing/pricing', (req, res) => {
    queries.push(req.query);
    res.json({
      plan: { slug: 'hobby', iteration: null },
      products: [
        {
          slug: 'speed-insights-plus',
          name: 'Speed Insights Plus',
          type: 'licensed',
          unit: { singular: 'project', plural: 'projects' },
          availability: 'requires_upgrade',
          requiredPlan: 'pro',
          included: null,
          overage: null,
          interval: null,
          rates: [],
        },
        hobbyProduct('active-cpu', 'Active CPU', '4', {
          singular: 'hour',
          plural: 'hours',
        }),
        hobbyProduct('provisioned-memory', 'Provisioned Memory', '360', {
          singular: 'GB Hr',
          plural: 'GB Hrs',
        }),
        hobbyProduct('fast-data-transfer', 'Fast Data Transfer', '100', {
          singular: 'GB',
          plural: 'GB',
        }),
        hobbyProduct('cdn-requests', 'CDN Requests', '1000000', {
          singular: 'request',
          plural: 'requests',
        }),
        ...extraProducts,
        // Not mapped to a usage metric, so it isn't shown.
        hobbyProduct('ci-cpu-time', 'CI CPU Time', '200', {
          singular: 'minute',
          plural: 'minutes',
        }),
      ],
    });
  });
  return queries;
}

interface MetricFixture {
  unit: MetricUnit | null;
  totalValue: number;
  /** Scalar `byGroup` rows; `used` is in the metric's own unit. */
  groups?: Array<{ id: string | null; used: number }>;
  /** Display names for group ids. Ids without an entry fall back to the raw id. */
  names?: Record<string, string>;
  /** Timeseries timestamps; empty for a metric with no usage. */
  times?: readonly string[];
  values?: readonly number[];
  /** Raw `results` payload, to mimic a malformed usage API response. */
  results?: Record<string, unknown>;
}

const METRICS = {
  // 3.6 hours of 4: 90%
  fluid_cpu_duration: {
    unit: { kind: 'duration', name: 'millisecond' },
    totalValue: 3.6 * HOUR_MS,
  },
  // 36 GB-Hrs of 360: 10%
  fluid_duration: {
    unit: { kind: 'computeTime', name: 'megabyte-millisecond' },
    totalValue: 36 * 1000 * HOUR_MS,
  },
  // 200,000 of 1M: 20%
  function_invocations: {
    unit: { kind: 'custom', singular: 'invocation', plural: 'invocations' },
    totalValue: 200_000,
  },
  // 25 GB of 100: 25%
  fast_data_transfer: {
    unit: { kind: 'digitalStorage', name: 'byte' },
    totalValue: 25e9,
  },
  // 6.5 GB of 10: 65%
  fast_origin_transfer: {
    unit: { kind: 'digitalStorage', name: 'byte' },
    totalValue: 6.5 * GIGABYTE,
  },
  // 50% of 1M
  edge_requests: {
    unit: { kind: 'custom', singular: 'request', plural: 'requests' },
    totalValue: 500_000,
  },
} satisfies Record<string, MetricFixture>;

type MetricOverrides = Partial<
  Record<keyof typeof METRICS, Partial<MetricFixture>>
>;

function useUsageMetrics(
  overrides: MetricOverrides = {},
  { omitByGroupView = false }: { omitByGroupView?: boolean } = {}
) {
  const requests: Array<{ body: any; query: any }> = [];
  client.scenario.post('/v1/usage-metrics/query', (req, res) => {
    requests.push({ body: req.body, query: req.query });
    const metricName = req.body.metric as keyof typeof METRICS;
    const metric: MetricFixture = {
      ...METRICS[metricName],
      ...overrides[metricName],
    };
    res.json(usageMetricResponse(req.body, metric, omitByGroupView));
  });
  return requests;
}

function usageMetricResponse(
  body: any,
  metric: MetricFixture,
  omitByGroupView: boolean
) {
  const dimension: string | undefined = omitByGroupView
    ? undefined
    : body.views?.byGroup?.groupBy?.[0];
  const response = {
    metric: {
      slug: body.metric,
      title: body.metric,
      unit: metric.unit,
      dataAvailableFrom: '2020-01-01T00:00:00.000Z',
    },
    from: body.from,
    to: body.to,
    queriedAt: NOW.toISOString(),
  };

  if (metric.results !== undefined) {
    return { ...response, results: metric.results };
  }

  if (body.format === 'timeseries') {
    const times = metric.times ?? [];
    return {
      ...response,
      results: {
        format: 'timeseries',
        totalValue: metric.totalValue,
        granularity: body.granularity,
        times,
        views: {
          total: {
            groupBy: [],
            results:
              times.length > 0
                ? [
                    {
                      dimensionValues: {},
                      values: metric.values ?? [],
                      totalValue: metric.totalValue,
                    },
                  ]
                : [],
          },
        },
        dimensionsMeta: {},
      },
    };
  }

  return {
    ...response,
    results: {
      format: 'scalar',
      totalValue: metric.totalValue,
      views: {
        total: { groupBy: [], results: [] },
        ...(dimension
          ? {
              byGroup: {
                groupBy: [dimension],
                results: (metric.groups ?? []).map(group => ({
                  dimensionValues: { [dimension]: group.id },
                  totalValue: group.used,
                })),
              },
            }
          : {}),
      },
      dimensionsMeta: dimension
        ? {
            [dimension]: {
              kind: 'dimension',
              title: dimension,
              values: Object.fromEntries(
                Object.entries(metric.names ?? {}).map(([id, title]) => [
                  id,
                  { title },
                ])
              ),
            },
          }
        : {},
    },
  };
}

const PROJECT_NAMES: Record<string, string> = {
  prj_web: 'Web App',
  prj_api: 'API Service',
  prj_docs: 'Docs Site',
  prj_unused: 'Unused Project',
};

const PROJECT_METRICS: MetricOverrides = {
  // 3.75 hours of 4: 94%
  fluid_cpu_duration: {
    totalValue: 3.75 * HOUR_MS,
    names: PROJECT_NAMES,
    groups: [
      { id: 'prj_web', used: 2.5 * HOUR_MS },
      { id: 'prj_api', used: HOUR_MS },
      { id: null, used: 0.25 * HOUR_MS },
    ],
  },
  // 270 GB-Hrs of 360: 75%
  fluid_duration: {
    totalValue: 270 * GIGABYTE_HOUR_MS,
    names: PROJECT_NAMES,
    groups: [
      { id: 'prj_web', used: 180 * GIGABYTE_HOUR_MS },
      // No title in `dimensionsMeta`, so the terminal shows the raw ID.
      { id: 'prj_legacy', used: 90 * GIGABYTE_HOUR_MS },
    ],
  },
  // 700,000 of 1M: 70%
  function_invocations: {
    totalValue: 700_000,
    names: PROJECT_NAMES,
    groups: [
      { id: 'prj_web', used: 450_000 },
      { id: 'prj_api', used: 250_000 },
    ],
  },
  // 751,000 of 1M: 75.1%
  edge_requests: {
    totalValue: 751_000,
    names: PROJECT_NAMES,
    groups: [
      { id: 'prj_web', used: 500_000 },
      { id: 'prj_api', used: 250_000 },
      { id: 'prj_docs', used: 1_000 },
      { id: 'prj_unused', used: 0 },
    ],
  },
  // No usage, so the API returns no groups.
  fast_data_transfer: {
    totalValue: 0,
    names: PROJECT_NAMES,
  },
  // 6.5 GB of 10: 65%
  fast_origin_transfer: {
    totalValue: 6.5 * GIGABYTE,
    names: PROJECT_NAMES,
    groups: [
      { id: 'prj_web', used: 4 * GIGABYTE },
      { id: 'prj_api', used: 2.5 * GIGABYTE },
    ],
  },
};

const REGION_NAMES: Record<string, string> = {
  iad1: 'Washington, D.C., USA',
};

const REGION_METRICS: MetricOverrides = {
  // 3.5 hours of 4: 88%
  fluid_cpu_duration: {
    totalValue: 3.5 * HOUR_MS,
    names: REGION_NAMES,
    groups: [
      { id: 'iad1', used: 2 * HOUR_MS },
      { id: 'sfo9', used: HOUR_MS },
      { id: null, used: 0.5 * HOUR_MS },
    ],
  },
  // 270 GB-Hrs of 360: 75%
  fluid_duration: {
    totalValue: 270 * GIGABYTE_HOUR_MS,
    names: REGION_NAMES,
    groups: [
      { id: 'iad1', used: 180 * GIGABYTE_HOUR_MS },
      { id: 'sfo9', used: 90 * GIGABYTE_HOUR_MS },
      { id: null, used: 0 },
    ],
  },
  // 700,000 of 1M: 70%
  function_invocations: {
    totalValue: 700_000,
    names: REGION_NAMES,
    groups: [
      { id: 'iad1', used: 500_000 },
      { id: 'sfo9', used: 150_000 },
      { id: null, used: 50_000 },
    ],
  },
  // 640,000 of 1M: 64%
  edge_requests: {
    totalValue: 640_000,
    names: REGION_NAMES,
    groups: [
      { id: 'iad1', used: 400_000 },
      { id: 'sfo9', used: 200_000 },
      { id: null, used: 40_000 },
    ],
  },
  // No usage, so the API returns a single zero region.
  fast_data_transfer: {
    totalValue: 0,
    names: REGION_NAMES,
    groups: [{ id: 'iad1', used: 0 }],
  },
  // 6.5 GB of 10: 65%
  fast_origin_transfer: {
    totalValue: 6.5 * GIGABYTE,
    names: REGION_NAMES,
    groups: [
      { id: 'iad1', used: 4 * GIGABYTE },
      { id: 'sfo9', used: 2 * GIGABYTE },
      { id: null, used: 0.5 * GIGABYTE },
    ],
  },
};

const BREAKDOWN_CASES = [
  {
    period: 'daily',
    granularity: 'day',
    title: 'Daily',
    times: [
      '2026-11-26T00:00:00.000Z',
      '2026-11-27T00:00:00.000Z',
      '2026-11-28T00:00:00.000Z',
    ],
    keys: ['2026-11-26', '2026-11-27', '2026-11-28'],
  },
  {
    period: 'weekly',
    granularity: 'week',
    title: 'Weekly',
    times: [
      '2026-11-19T00:00:00.000Z',
      '2026-11-26T00:00:00.000Z',
      '2026-12-01T00:00:00.000Z',
    ],
    keys: ['2026-W47', '2026-W48', '2026-W49'],
  },
  {
    period: 'monthly',
    granularity: 'month',
    title: 'Monthly',
    times: [
      '2026-10-29T00:00:00.000Z',
      '2026-11-26T00:00:00.000Z',
      '2026-12-01T00:00:00.000Z',
    ],
    keys: ['2026-10', '2026-11', '2026-12'],
  },
] as const;

function breakdownFixtures(times: readonly string[]): MetricOverrides {
  return {
    // 3.5 hours of 4: 88%
    fluid_cpu_duration: {
      totalValue: 3.5 * HOUR_MS,
      times,
      values: [2 * HOUR_MS, 1.5 * HOUR_MS, 0],
    },
    // 270 GB-Hrs of 360: 75%
    fluid_duration: {
      totalValue: 270 * GIGABYTE_HOUR_MS,
      times,
      values: [180 * GIGABYTE_HOUR_MS, 90 * GIGABYTE_HOUR_MS, 0],
    },
    // 700,000 of 1M: 70%
    function_invocations: {
      totalValue: 700_000,
      times,
      values: [500_000, 200_000, 0],
    },
    // 741,000 of 1M: 74.1%
    edge_requests: {
      totalValue: 741_000,
      times,
      values: [500_000, 240_000, 1_000],
    },
    // No usage, so the API returns no times.
    fast_data_transfer: { totalValue: 0, times: [], values: [] },
    // 6.5 GB of 10: 65%
    fast_origin_transfer: {
      totalValue: 6.5 * GIGABYTE,
      times,
      values: [4 * GIGABYTE, 2.5 * GIGABYTE, 0],
    },
  };
}

// The usage API answers a metric that has no usage in the range with a
// timeseries response that has a zero total, no times, and no total rows.
const ZERO_USAGE_METRICS: MetricOverrides = {
  fluid_cpu_duration: { totalValue: 0, times: [] },
  fluid_duration: { totalValue: 0, times: [] },
  function_invocations: { totalValue: 0, times: [] },
  fast_data_transfer: { totalValue: 0, times: [] },
  fast_origin_transfer: { totalValue: 0, times: [] },
  edge_requests: { totalValue: 0, times: [] },
};

const SCALAR_BREAKDOWN_RESULT = {
  format: 'scalar',
  totalValue: 3.5 * HOUR_MS,
  times: ['2026-11-26T00:00:00.000Z'],
  views: {
    total: {
      groupBy: [],
      results: [
        {
          dimensionValues: {},
          values: [3.5 * HOUR_MS],
          totalValue: 3.5 * HOUR_MS,
        },
      ],
    },
  },
};

const UNEXPECTED_BREAKDOWN_RESULTS: Record<string, Record<string, unknown>> = {
  'a non-timeseries response with valid times': SCALAR_BREAKDOWN_RESULT,
  'non-array times': {
    format: 'timeseries',
    totalValue: 3.5 * HOUR_MS,
    times: null,
    views: { total: { groupBy: [], results: [] } },
  },
  'no total view': {
    format: 'timeseries',
    totalValue: 3.5 * HOUR_MS,
    times: [],
    views: {},
  },
  'non-array total results': {
    format: 'timeseries',
    totalValue: 3.5 * HOUR_MS,
    times: [],
    views: { total: { groupBy: [], results: null } },
  },
  'no total rows for nonzero usage': {
    format: 'timeseries',
    totalValue: 3.5 * HOUR_MS,
    times: [],
    views: { total: { groupBy: [], results: [] } },
  },
  'no total rows for non-empty times': {
    format: 'timeseries',
    totalValue: 0,
    times: ['2026-11-26T00:00:00.000Z'],
    views: { total: { groupBy: [], results: [] } },
  },
  'multiple total rows': {
    format: 'timeseries',
    totalValue: 3.5 * HOUR_MS,
    times: ['2026-11-26T00:00:00.000Z'],
    views: {
      total: {
        groupBy: [],
        results: [
          {
            dimensionValues: {},
            values: [2 * HOUR_MS],
            totalValue: 2 * HOUR_MS,
          },
          {
            dimensionValues: {},
            values: [1.5 * HOUR_MS],
            totalValue: 1.5 * HOUR_MS,
          },
        ],
      },
    },
  },
  'a total row without values': {
    format: 'timeseries',
    totalValue: 3.5 * HOUR_MS,
    times: ['2026-11-26T00:00:00.000Z'],
    views: {
      total: {
        groupBy: [],
        results: [{ dimensionValues: {}, totalValue: 3.5 * HOUR_MS }],
      },
    },
  },
  'fewer values than times': {
    format: 'timeseries',
    totalValue: 3.5 * HOUR_MS,
    times: ['2026-11-26T00:00:00.000Z', '2026-11-27T00:00:00.000Z'],
    views: {
      total: {
        groupBy: [],
        results: [
          {
            dimensionValues: {},
            values: [3.5 * HOUR_MS],
            totalValue: 3.5 * HOUR_MS,
          },
        ],
      },
    },
  },
  'more values than times': {
    format: 'timeseries',
    totalValue: 3.5 * HOUR_MS,
    times: ['2026-11-26T00:00:00.000Z'],
    views: {
      total: {
        groupBy: [],
        results: [
          {
            dimensionValues: {},
            values: [2 * HOUR_MS, 1.5 * HOUR_MS],
            totalValue: 3.5 * HOUR_MS,
          },
        ],
      },
    },
  },
  'no times for nonzero usage': {
    format: 'timeseries',
    totalValue: 3.5 * HOUR_MS,
    times: [],
    views: {
      total: {
        groupBy: [],
        results: [
          { dimensionValues: {}, values: [], totalValue: 3.5 * HOUR_MS },
        ],
      },
    },
  },
};

describe('usage on Hobby', () => {
  let team: Record<string, any>;
  let costsRequested: boolean;

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    useUser();
    const teams = useTeams('team_dummy');
    team = Array.isArray(teams) ? teams[0] : teams.teams[0];
    Object.assign(team, { billing: { plan: 'hobby' } });
    client.config.currentTeam = 'team_dummy';
    costsRequested = false;
    client.scenario.post('/v2/billing/costs', (_req, res) => {
      costsRequested = true;
      res.status(404).json({
        error: { code: 'costs_not_found', message: 'Costs not found' },
      });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows usage against the Hobby limits for the last 30 days', async () => {
    const pricingQueries = usePricing();
    const requests = useUsageMetrics();

    client.setArgv('usage');
    expect(await run()).toEqual(0);

    expect(costsRequested).toBe(false);
    expect(pricingQueries).toEqual([{ teamId: 'team_dummy' }]);
    expect(requests.map(request => request.body.metric).sort()).toEqual([
      'edge_requests',
      'fast_data_transfer',
      'fluid_cpu_duration',
      'fluid_duration',
    ]);
    for (const request of requests) {
      expect(request.query).toEqual({ teamId: 'team_dummy' });
      expect(request.body).toMatchObject({
        from: '2026-10-29T12:00:00.000Z',
        to: NOW.toISOString(),
        format: 'scalar',
      });
    }

    const output = client.getFullOutput();
    expect(output).toContain('Hobby usage for team');
    expect(output).toContain('Last 30 days: Oct 29–Nov 28, 2026');
    expect(output).not.toContain("Hobby usage isn't billed");
    expect(output).toMatch(/Active CPU\s+3\.6 hours\s+4 hours\s+90%/);
    expect(output).toMatch(/Provisioned Memory\s+36 GB Hrs\s+360 GB Hrs\s+10%/);
    expect(output).toMatch(/Fast Data Transfer\s+25 GB\s+100 GB\s+25%/);
    expect(output).toMatch(
      /CDN Requests\s+500,000 requests\s+1,000,000 requests\s+50%/
    );
    // Sorted by how close each allowance is to its limit.
    expect(output.indexOf('Active CPU')).toBeLessThan(
      output.indexOf('CDN Requests')
    );
    expect(output).toContain('upgrade to Pro');
    expect(output).toContain('buy pro');
    expect(output).not.toContain('CI CPU Time');
    expect(output).not.toContain('Speed Insights Plus');
    expect(output).not.toMatch(/\$\d/);
    expect(output).not.toContain('Billing cost data is unavailable');
  });

  it('shows all six Hobby allowances', async () => {
    usePricing(ALL_HOBBY_PRODUCTS);
    const requests = useUsageMetrics();

    client.setArgv('usage');
    expect(await run()).toEqual(0);

    expect(requests).toHaveLength(6);
    expect(requests.map(request => request.body.metric).sort()).toEqual([
      'edge_requests',
      'fast_data_transfer',
      'fast_origin_transfer',
      'fluid_cpu_duration',
      'fluid_duration',
      'function_invocations',
    ]);

    const output = client.getFullOutput();
    expect(output).toMatch(/Active CPU\s+3\.6 hours\s+4 hours\s+90%/);
    expect(output).toMatch(/Provisioned Memory\s+36 GB Hrs\s+360 GB Hrs\s+10%/);
    expect(output).toMatch(
      /Function Invocations\s+200,000 invocations\s+1,000,000 invocations\s+20%/
    );
    expect(output).toMatch(
      /CDN Requests\s+500,000 requests\s+1,000,000 requests\s+50%/
    );
    expect(output).toMatch(/Fast Data Transfer\s+25 GB\s+100 GB\s+25%/);
    expect(output).toMatch(/Fast Origin Transfer\s+6\.5 GB\s+10 GB\s+65%/);
    expect(output).not.toContain('$');
  });

  it('prints quantities, not costs, as JSON', async () => {
    usePricing();
    useUsageMetrics();

    client.setArgv('usage', '--json');
    expect(await run()).toEqual(0);

    const json = JSON.parse(client.stdout.getFullOutput());
    expect(json).toEqual({
      plan: 'hobby',
      period: { from: '2026-10-29T12:00:00.000Z', to: NOW.toISOString() },
      context: expect.any(String),
      limitIncrease: null,
      allowances: expect.any(Array),
    });
    expect(json).not.toHaveProperty('costUnit');
    expect(json).not.toHaveProperty('totals');
    expect(json).not.toHaveProperty('groupBy');
    expect(json).not.toHaveProperty('breakdown');
    expect(json.allowances[0]).toEqual({
      name: 'Active CPU',
      product: 'active-cpu',
      metric: 'fluid_cpu_duration',
      used: 3.6,
      included: 4,
      limit: 4,
      unit: 'hours',
      percentUsed: 90,
      period: 'rolling_30_days',
      overage: 'blocked',
    });
    expect(json.allowances[0]).not.toHaveProperty('groups');
    expect(json.allowances[0]).not.toHaveProperty('periods');
    expect(json.allowances.map((a: any) => a.product)).toEqual([
      'active-cpu',
      'cdn-requests',
      'fast-data-transfer',
      'provisioned-memory',
    ]);
  });

  it('groups usage by project', async () => {
    usePricing(ALL_HOBBY_PRODUCTS);
    const requests = useUsageMetrics(PROJECT_METRICS);

    client.setArgv('usage', '--group-by', 'project');
    expect(await run()).toEqual(0);

    expect(requests).toHaveLength(6);
    for (const request of requests) {
      expect(request.query).toEqual({ teamId: 'team_dummy' });
      expect(request.body).toEqual({
        metric: expect.any(String),
        from: FROM,
        to: TO,
        format: 'scalar',
        views: {
          total: { groupBy: [] },
          byGroup: { groupBy: ['resourceId'] },
        },
        userAgent: 'vercel-cli.usage',
      });
    }

    const output = client.getFullOutput();
    expect(client.stdout.getFullOutput()).toBe('');
    expect(output).toContain('Hobby usage by Project for team');
    expect(output).toContain('Last 30 days: Oct 29–Nov 28, 2026');
    expect(output).toMatch(/Project\s+Used\s+% of limit/);

    // Sections follow each allowance's share of its limit.
    expect(output).toMatch(/Active CPU \(3\.75 hours \/ 4 hours, 94%\)/);
    expect(output).toMatch(
      /CDN Requests \(751,000 requests \/ 1,000,000 requests, 75%\)/
    );
    expect(output).toMatch(
      /Provisioned Memory \(270 GB Hrs \/ 360 GB Hrs, 75%\)/
    );
    expect(output).toMatch(
      /Function Invocations \(700,000 invocations \/ 1,000,000 invocations, 70%\)/
    );
    expect(output).toMatch(/Fast Origin Transfer \(6\.5 GB \/ 10 GB, 65%\)/);
    expect(output).toMatch(/Fast Data Transfer \(0 GB \/ 100 GB, 0%\)/);
    expect(output.indexOf('Active CPU')).toBeLessThan(
      output.indexOf('CDN Requests')
    );
    expect(output.indexOf('CDN Requests')).toBeLessThan(
      output.indexOf('Provisioned Memory')
    );
    expect(output.indexOf('Provisioned Memory')).toBeLessThan(
      output.indexOf('Function Invocations')
    );
    expect(output.indexOf('Function Invocations')).toBeLessThan(
      output.indexOf('Fast Origin Transfer')
    );
    expect(output.indexOf('Fast Origin Transfer')).toBeLessThan(
      output.indexOf('Fast Data Transfer')
    );

    // Projects sort by usage, with resolved titles, a raw-ID fallback, and
    // unattributed usage last.
    expect(output).toMatch(
      /Web App\s+2\.5 hours\s+63%[\s\S]*API Service\s+1 hour\s+25%[\s\S]*\(unattributed\)\s+0\.25 hours\s+6%/
    );
    expect(output).toMatch(/prj_legacy\s+90 GB Hrs\s+25%/);
    expect(output).toMatch(/Docs Site\s+1,000 requests\s+<1%/);
    expect(output).toContain('No usage in this period.');
    expect(output).not.toContain('Unused Project');
    expect(output).toContain(
      'Projects with no usage hidden. Add --json to include them.'
    );
    expect(output).toContain('upgrade to Pro');
    expect(output).not.toContain('$');
  });

  it('prints project groups as JSON', async () => {
    usePricing(ALL_HOBBY_PRODUCTS);
    useUsageMetrics(PROJECT_METRICS);

    client.setArgv('usage', '--group-by', 'project', '--json');
    expect(await run()).toEqual(0);

    const stdout = client.stdout.getFullOutput();
    const json = JSON.parse(stdout);
    expect(stdout).toBe(`${JSON.stringify(json, null, 2)}\n`);
    expect(client.stderr.getFullOutput()).toBe('');
    expect(json.plan).toBe('hobby');
    expect(json.period).toEqual({ from: FROM, to: TO });
    expect(json.context).toEqual(expect.any(String));
    expect(json.limitIncrease).toBeNull();
    expect(json.groupBy).toBe('project');
    expect(json).not.toHaveProperty('breakdown');
    expect(Object.keys(json).sort()).toEqual([
      'allowances',
      'context',
      'groupBy',
      'limitIncrease',
      'period',
      'plan',
    ]);
    expect(json.allowances.map((allowance: any) => allowance.product)).toEqual([
      'active-cpu',
      'cdn-requests',
      'provisioned-memory',
      'function-invocations',
      'fast-origin-transfer',
      'fast-data-transfer',
    ]);
    expect(json.allowances[0]).toEqual({
      name: 'Active CPU',
      product: 'active-cpu',
      metric: 'fluid_cpu_duration',
      used: 3.75,
      included: 4,
      limit: 4,
      unit: 'hours',
      percentUsed: 93.75,
      period: 'rolling_30_days',
      overage: 'blocked',
      groups: [
        { id: 'prj_web', name: 'Web App', used: 2.5, percentUsed: 62.5 },
        { id: 'prj_api', name: 'API Service', used: 1, percentUsed: 25 },
        { id: null, name: '(unattributed)', used: 0.25, percentUsed: 6.25 },
      ],
    });

    const groupsByProduct = Object.fromEntries(
      json.allowances.map((allowance: any) => [
        allowance.product,
        allowance.groups,
      ])
    );
    expect(groupsByProduct['cdn-requests']).toEqual([
      { id: 'prj_web', name: 'Web App', used: 500000, percentUsed: 50 },
      { id: 'prj_api', name: 'API Service', used: 250000, percentUsed: 25 },
      { id: 'prj_docs', name: 'Docs Site', used: 1000, percentUsed: 0.1 },
      { id: 'prj_unused', name: 'Unused Project', used: 0, percentUsed: 0 },
    ]);
    expect(groupsByProduct['provisioned-memory']).toEqual([
      { id: 'prj_web', name: 'Web App', used: 180, percentUsed: 50 },
      { id: 'prj_legacy', name: 'prj_legacy', used: 90, percentUsed: 25 },
    ]);
    expect(groupsByProduct['function-invocations']).toEqual([
      { id: 'prj_web', name: 'Web App', used: 450000, percentUsed: 45 },
      { id: 'prj_api', name: 'API Service', used: 250000, percentUsed: 25 },
    ]);
    expect(groupsByProduct['fast-origin-transfer']).toEqual([
      { id: 'prj_web', name: 'Web App', used: 4, percentUsed: 40 },
      { id: 'prj_api', name: 'API Service', used: 2.5, percentUsed: 25 },
    ]);
    expect(groupsByProduct['fast-data-transfer']).toEqual([]);
  });

  it('sanitizes project titles in terminal output but keeps them in JSON', async () => {
    const projectTitle = '\u001b[31mevil\nline\u001b[0m';
    usePricing();
    useUsageMetrics({
      edge_requests: {
        totalValue: 500_000,
        names: { prj_evil: projectTitle },
        groups: [{ id: 'prj_evil', used: 500_000 }],
      },
    });

    client.setArgv('usage', '--group-by', 'project');
    expect(await run()).toEqual(0);
    const output = client.getFullOutput();
    expect(output).toMatch(/evil\\nline\s+500,000 requests\s+50%/);
    expect(output).not.toMatch(/evil\nline/);
    expect(output).not.toContain('\u001b[31m');

    client.setArgv('usage', '--group-by', 'project', '--json');
    expect(await run()).toEqual(0);
    const json = JSON.parse(client.stdout.getFullOutput());
    const cdnRequests = json.allowances.find(
      (allowance: any) => allowance.product === 'cdn-requests'
    );
    expect(cdnRequests.groups).toEqual([
      { id: 'prj_evil', name: projectTitle, used: 500000, percentUsed: 50 },
    ]);
  });

  it('scales project groups with an active limit increase', async () => {
    Object.assign(team.billing, {
      hobbyBlockThresholdModifier: [
        {
          multiplier: 2,
          startsAt: NOW.getTime() - HOUR_MS,
          expiresAt: Date.parse('2026-12-05T00:00:00.000Z'),
        },
      ],
    });
    usePricing(ALL_HOBBY_PRODUCTS);
    useUsageMetrics(PROJECT_METRICS);

    client.setArgv('usage', '--group-by', 'project');
    expect(await run()).toEqual(0);
    const output = client.getFullOutput();
    expect(output).toContain('Limit increase: 2x until Dec 5, 2026');
    expect(output).toMatch(/Active CPU \(3\.75 hours \/ 8 hours, 47%\)/);
    expect(output).toMatch(/Web App\s+2\.5 hours\s+31%/);
    expect(output).not.toContain('upgrade to Pro');

    client.setArgv('usage', '--group-by', 'project', '--json');
    expect(await run()).toEqual(0);
    const json = JSON.parse(client.stdout.getFullOutput());
    expect(json.allowances[0]).toMatchObject({
      limit: 8,
      percentUsed: 46.875,
    });
    expect(json.allowances[0].groups[0]).toEqual({
      id: 'prj_web',
      name: 'Web App',
      used: 2.5,
      percentUsed: 31.25,
    });
  });

  it('groups usage by region', async () => {
    usePricing(ALL_HOBBY_PRODUCTS);
    const requests = useUsageMetrics(REGION_METRICS);

    client.setArgv('usage', '--group-by', 'region');
    expect(await run()).toEqual(0);

    const dimensionsByMetric: Record<string, string> = {
      fluid_cpu_duration: 'computeRegion',
      fluid_duration: 'computeRegion',
      function_invocations: 'computeRegion',
      edge_requests: 'billableRegion',
      fast_data_transfer: 'billableRegion',
      fast_origin_transfer: 'billableRegion',
    };
    expect(requests).toHaveLength(6);
    for (const request of requests) {
      const dimension = dimensionsByMetric[request.body.metric];
      expect(dimension).toBeDefined();
      expect(request.query).toEqual({ teamId: 'team_dummy' });
      expect(request.body).toEqual({
        metric: expect.any(String),
        from: FROM,
        to: TO,
        format: 'scalar',
        views: {
          total: { groupBy: [] },
          byGroup: { groupBy: [dimension] },
        },
        userAgent: 'vercel-cli.usage',
      });
    }

    const output = client.getFullOutput();
    expect(client.stdout.getFullOutput()).toBe('');
    expect(output).toContain('Hobby usage by Region for team');
    expect(output).toMatch(/Region\s+Used\s+% of limit/);
    expect(output).toMatch(/Active CPU \(3\.5 hours \/ 4 hours, 88%\)/);
    expect(output).toMatch(
      /Washington, D\.C\., USA\s+2 hours\s+50%[\s\S]*sfo9\s+1 hour\s+25%[\s\S]*\(global\)\s+0\.5 hours\s+13%/
    );
    expect(output).toMatch(/Fast Origin Transfer \(6\.5 GB \/ 10 GB, 65%\)/);
    expect(output).toContain('No usage in this period.');
    expect(output).toContain(
      'Regions with no usage hidden. Add --json to include them.'
    );
    expect(output).toContain('upgrade to Pro');
    expect(output).not.toContain('$');
  });

  it('prints region groups as JSON', async () => {
    usePricing(ALL_HOBBY_PRODUCTS);
    useUsageMetrics(REGION_METRICS);

    client.setArgv('usage', '--group-by', 'region', '--json');
    expect(await run()).toEqual(0);

    const stdout = client.stdout.getFullOutput();
    const json = JSON.parse(stdout);
    expect(stdout).toBe(`${JSON.stringify(json, null, 2)}\n`);
    expect(client.stderr.getFullOutput()).toBe('');
    expect(json.groupBy).toBe('region');
    expect(json).not.toHaveProperty('breakdown');
    expect(json.allowances.map((allowance: any) => allowance.product)).toEqual([
      'active-cpu',
      'provisioned-memory',
      'function-invocations',
      'fast-origin-transfer',
      'cdn-requests',
      'fast-data-transfer',
    ]);

    const groupsByProduct = Object.fromEntries(
      json.allowances.map((allowance: any) => [
        allowance.product,
        allowance.groups,
      ])
    );
    expect(groupsByProduct['active-cpu']).toEqual([
      {
        id: 'iad1',
        name: 'Washington, D.C., USA',
        used: 2,
        percentUsed: 50,
      },
      { id: 'sfo9', name: 'sfo9', used: 1, percentUsed: 25 },
      { id: null, name: '(global)', used: 0.5, percentUsed: 12.5 },
    ]);
    expect(groupsByProduct['cdn-requests']).toEqual([
      {
        id: 'iad1',
        name: 'Washington, D.C., USA',
        used: 400000,
        percentUsed: 40,
      },
      { id: 'sfo9', name: 'sfo9', used: 200000, percentUsed: 20 },
      { id: null, name: '(global)', used: 40000, percentUsed: 4 },
    ]);
    expect(groupsByProduct['function-invocations']).toEqual([
      {
        id: 'iad1',
        name: 'Washington, D.C., USA',
        used: 500000,
        percentUsed: 50,
      },
      { id: 'sfo9', name: 'sfo9', used: 150000, percentUsed: 15 },
      { id: null, name: '(global)', used: 50000, percentUsed: 5 },
    ]);
    expect(groupsByProduct['fast-data-transfer']).toEqual([
      {
        id: 'iad1',
        name: 'Washington, D.C., USA',
        used: 0,
        percentUsed: 0,
      },
    ]);
  });

  it.each(BREAKDOWN_CASES)('shows $period usage breakdown', async ({
    period,
    granularity,
    title,
    times,
    keys,
  }) => {
    usePricing(ALL_HOBBY_PRODUCTS);
    const requests = useUsageMetrics(breakdownFixtures(times));

    client.setArgv('usage', '--breakdown', period);
    expect(await run()).toEqual(0);

    expect(requests).toHaveLength(6);
    for (const request of requests) {
      expect(request.query).toEqual({ teamId: 'team_dummy' });
      expect(request.body).toEqual({
        metric: expect.any(String),
        from: FROM,
        to: TO,
        format: 'timeseries',
        granularity: { unit: granularity, step: 1 },
        views: { total: { groupBy: [] } },
        userAgent: 'vercel-cli.usage',
      });
    }

    const output = client.getFullOutput();
    expect(client.stdout.getFullOutput()).toBe('');
    expect(output).toContain(`${title} Hobby usage for team`);
    expect(output).toMatch(/Period\s+Used\s+% of limit/);
    expect(output).toMatch(/Active CPU \(3\.5 hours \/ 4 hours, 88%\)/);
    expect(output).toMatch(new RegExp(`${keys[0]}\\s+2 hours\\s+50%`));
    expect(output).toMatch(new RegExp(`${keys[1]}\\s+1\\.5 hours\\s+38%`));
    // A zero-usage period is hidden within an allowance's table.
    const activeCpuSection = output.slice(
      output.indexOf('Active CPU'),
      output.indexOf('Provisioned Memory')
    );
    expect(activeCpuSection).not.toContain(keys[2]);
    // A tiny nonzero period stays visible and renders as <1%.
    expect(output).toMatch(new RegExp(`${keys[2]}\\s+1,000 requests\\s+<1%`));
    expect(output).toContain('No usage in this period.');
    expect(output).toContain(
      'Periods with no usage hidden. Add --json to include them.'
    );
    expect(output).toContain('upgrade to Pro');
    expect(output).not.toContain('$');
  });

  it('scales breakdown percentages with an active limit increase', async () => {
    Object.assign(team.billing, {
      hobbyBlockThresholdModifier: [
        {
          multiplier: 2,
          startsAt: NOW.getTime() - HOUR_MS,
          expiresAt: Date.parse('2026-12-05T00:00:00.000Z'),
        },
      ],
    });
    usePricing(ALL_HOBBY_PRODUCTS);
    useUsageMetrics(breakdownFixtures(BREAKDOWN_CASES[0].times));

    client.setArgv('usage', '--breakdown', 'daily');
    expect(await run()).toEqual(0);

    const output = client.getFullOutput();
    expect(output).toContain('Limit increase: 2x until Dec 5, 2026');
    expect(output).toMatch(/Active CPU \(3\.5 hours \/ 8 hours, 44%\)/);
    expect(output).toMatch(/2026-11-26\s+2 hours\s+25%/);
    expect(output).toMatch(/2026-11-27\s+1\.5 hours\s+19%/);
    expect(output).not.toContain('upgrade to Pro');
  });

  it.each(BREAKDOWN_CASES)('prints $period breakdown as JSON', async ({
    period,
    times,
    keys,
  }) => {
    usePricing(ALL_HOBBY_PRODUCTS);
    useUsageMetrics(breakdownFixtures(times));

    client.setArgv('usage', '--breakdown', period, '--json');
    expect(await run()).toEqual(0);

    const stdout = client.stdout.getFullOutput();
    const json = JSON.parse(stdout);
    expect(stdout).toBe(`${JSON.stringify(json, null, 2)}\n`);
    expect(client.stderr.getFullOutput()).toBe('');
    expect(json.breakdown).toBe(period);
    expect(json).not.toHaveProperty('groupBy');
    expect(json.allowances.map((allowance: any) => allowance.product)).toEqual([
      'active-cpu',
      'provisioned-memory',
      'cdn-requests',
      'function-invocations',
      'fast-origin-transfer',
      'fast-data-transfer',
    ]);

    const periodsByProduct = Object.fromEntries(
      json.allowances.map((allowance: any) => [
        allowance.product,
        allowance.periods,
      ])
    );
    expect(periodsByProduct['active-cpu']).toEqual([
      { periodKey: keys[0], used: 2, percentUsed: 50 },
      { periodKey: keys[1], used: 1.5, percentUsed: 37.5 },
      { periodKey: keys[2], used: 0, percentUsed: 0 },
    ]);
    expect(periodsByProduct['cdn-requests']).toEqual([
      { periodKey: keys[0], used: 500000, percentUsed: 50 },
      { periodKey: keys[1], used: 240000, percentUsed: 24 },
      { periodKey: keys[2], used: 1000, percentUsed: 0.1 },
    ]);
    expect(periodsByProduct['fast-data-transfer']).toEqual([]);
  });

  it('shows no breakdown periods for a team with no usage', async () => {
    usePricing(ALL_HOBBY_PRODUCTS);
    useUsageMetrics(ZERO_USAGE_METRICS);

    client.setArgv('usage', '--breakdown', 'daily');
    expect(await run()).toEqual(0);

    const output = client.getFullOutput();
    expect(client.stdout.getFullOutput()).toBe('');
    expect(output).toContain('Daily Hobby usage for team');
    for (const header of [
      'Active CPU (0 hours / 4 hours, 0%)',
      'Provisioned Memory (0 GB Hrs / 360 GB Hrs, 0%)',
      'Function Invocations (0 invocations / 1,000,000 invocations, 0%)',
      'CDN Requests (0 requests / 1,000,000 requests, 0%)',
      'Fast Data Transfer (0 GB / 100 GB, 0%)',
      'Fast Origin Transfer (0 GB / 10 GB, 0%)',
    ]) {
      expect(output).toContain(header);
    }
    expect(output.match(/No usage in this period\./g)).toHaveLength(6);
    expect(output).not.toContain('Periods with no usage hidden');
    expect(output).not.toContain('upgrade to Pro');
  });

  it('prints no breakdown periods as JSON for a team with no usage', async () => {
    usePricing(ALL_HOBBY_PRODUCTS);
    useUsageMetrics(ZERO_USAGE_METRICS);

    client.setArgv('usage', '--breakdown', 'daily', '--json');
    expect(await run()).toEqual(0);

    const stdout = client.stdout.getFullOutput();
    const json = JSON.parse(stdout);
    expect(stdout).toBe(`${JSON.stringify(json, null, 2)}\n`);
    expect(client.stderr.getFullOutput()).toBe('');
    expect(json.breakdown).toBe('daily');
    expect(json.allowances.map((allowance: any) => allowance.product)).toEqual([
      'active-cpu',
      'provisioned-memory',
      'fast-data-transfer',
      'cdn-requests',
      'function-invocations',
      'fast-origin-transfer',
    ]);
    expect(
      json.allowances.map((allowance: any) => ({
        used: allowance.used,
        percentUsed: allowance.percentUsed,
        periods: allowance.periods,
      }))
    ).toEqual(
      Array.from({ length: 6 }, () => ({
        used: 0,
        percentUsed: 0,
        periods: [],
      }))
    );
  });

  it('applies an active limit increase', async () => {
    Object.assign(team.billing, {
      hobbyBlockThresholdModifier: [
        {
          multiplier: 2,
          startsAt: NOW.getTime() - HOUR_MS,
          expiresAt: Date.parse('2026-12-05T00:00:00.000Z'),
        },
      ],
    });
    usePricing();
    useUsageMetrics();

    client.setArgv('usage');
    expect(await run()).toEqual(0);
    const output = client.getFullOutput();
    expect(output).toContain('Limit increase: 2x until Dec 5, 2026');
    expect(output).toMatch(/Active CPU\s+3\.6 hours\s+8 hours\s+45%/);
    expect(output).not.toContain('upgrade to Pro');

    client.setArgv('usage', '--json');
    expect(await run()).toEqual(0);
    const json = JSON.parse(client.stdout.getFullOutput());
    expect(json.limitIncrease).toEqual({
      multiplier: 2,
      expiresAt: '2026-12-05T00:00:00.000Z',
    });
    expect(json.allowances[0]).toMatchObject({
      included: 4,
      limit: 8,
      percentUsed: 45,
    });
  });

  it('ignores an expired limit increase', async () => {
    Object.assign(team.billing, {
      hobbyBlockThresholdModifier: [
        {
          multiplier: 2,
          startsAt: NOW.getTime() - 48 * HOUR_MS,
          expiresAt: NOW.getTime() - HOUR_MS,
        },
      ],
    });
    usePricing();
    useUsageMetrics();

    client.setArgv('usage', '--json');
    expect(await run()).toEqual(0);
    const json = JSON.parse(client.stdout.getFullOutput());
    expect(json.limitIncrease).toBeNull();
    expect(json.allowances[0]).toMatchObject({ limit: 4, percentUsed: 90 });
  });

  it('respects --since and --until', async () => {
    usePricing();
    const requests = useUsageMetrics();

    client.setArgv('usage', '--since', '2026-11-01', '--until', '2026-11-15');
    expect(await run()).toEqual(0);

    expect(requests[0].body).toMatchObject({
      from: '2026-11-01T07:00:00.000Z',
      to: '2026-11-16T08:00:00.000Z',
    });
    expect(client.getFullOutput()).toContain('Period: Nov 1–Nov 15, 2026');
  });

  it('requires --organization for --group-by team', async () => {
    const pricingQueries = usePricing();
    const requests = useUsageMetrics();

    client.setArgv('usage', '--group-by', 'team');
    expect(await run()).toEqual(2);
    expect(client.stderr.getFullOutput()).toContain(
      '--group-by team requires --organization.'
    );
    expect(pricingQueries).toEqual([]);
    expect(requests).toEqual([]);
    expect(costsRequested).toBe(false);
  });

  it('rejects using --breakdown with --group-by', async () => {
    const pricingQueries = usePricing();
    const requests = useUsageMetrics();

    client.setArgv('usage', '--breakdown', 'daily', '--group-by', 'project');
    expect(await run()).toEqual(2);
    expect(client.stderr.getFullOutput()).toContain(
      '--breakdown and --group-by cannot be used together.'
    );
    expect(pricingQueries).toEqual([]);
    expect(requests).toEqual([]);
  });

  it.each([
    ['--group-by', 'invalid', 'Invalid group-by dimension: "invalid"'],
    ['--breakdown', 'hourly', 'Invalid breakdown period: "hourly"'],
  ])('rejects %s %s', async (flag, value, message) => {
    const pricingQueries = usePricing();

    client.setArgv('usage', flag, value);
    expect(await run()).toEqual(2);
    expect(client.stderr.getFullOutput()).toContain(message);
    expect(pricingQueries).toEqual([]);
  });

  it('fails when the usage API omits the grouped view', async () => {
    usePricing(ALL_HOBBY_PRODUCTS);
    useUsageMetrics(PROJECT_METRICS, { omitByGroupView: true });

    client.setArgv('usage', '--group-by', 'project');
    expect(await run()).toEqual(1);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).toContain(
      'Usage cannot be grouped by project for this team.'
    );
  });

  it('fails when a metric comes back in an unexpected unit', async () => {
    usePricing();
    useUsageMetrics({
      fluid_cpu_duration: {
        unit: { kind: 'digitalStorage', name: 'byte' },
        totalValue: 1,
      },
    });

    client.setArgv('usage', '--json');
    expect(await run()).toEqual(1);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).toContain(
      "Couldn't compare Active CPU usage with its included amount."
    );
  });

  it.each(
    Object.entries(UNEXPECTED_BREAKDOWN_RESULTS)
  )('fails when the usage API returns %s', async (_description, results) => {
    usePricing(ALL_HOBBY_PRODUCTS);
    useUsageMetrics({
      ...breakdownFixtures(BREAKDOWN_CASES[0].times),
      fluid_cpu_duration: { results },
    });

    client.setArgv('usage', '--breakdown', 'daily');
    expect(await run()).toEqual(1);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).toContain(
      "Couldn't break down Active CPU usage by period. The usage API returned an unexpected time-series response."
    );
  });

  it('fails with --json when a breakdown response is unexpected', async () => {
    usePricing(ALL_HOBBY_PRODUCTS);
    useUsageMetrics({
      ...breakdownFixtures(BREAKDOWN_CASES[0].times),
      fluid_cpu_duration: { results: SCALAR_BREAKDOWN_RESULT },
    });

    client.setArgv('usage', '--breakdown', 'daily', '--json');
    expect(await run()).toEqual(1);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).toContain(
      "Couldn't break down Active CPU usage by period. The usage API returned an unexpected time-series response."
    );
  });
});

describe('usage on Pro without billing costs', () => {
  it('keeps the unavailable-costs error', async () => {
    useUser();
    const teams = useTeams('team_dummy');
    const team = Array.isArray(teams) ? teams[0] : teams.teams[0];
    Object.assign(team, { billing: { plan: 'pro' } });
    client.config.currentTeam = 'team_dummy';
    let pricingRequested = false;
    client.scenario.get('/v1/billing/pricing', (_req, res) => {
      pricingRequested = true;
      res.json({ plan: { slug: 'pro', iteration: null }, products: [] });
    });
    client.scenario.post('/v2/billing/costs', (_req, res) => {
      res.status(404).json({
        error: { code: 'costs_not_found', message: 'Costs not found' },
      });
    });

    client.setArgv('usage', '--json');
    expect(await run()).toEqual(1);
    expect(pricingRequested).toBe(false);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).toContain(
      'Billing cost data is unavailable'
    );
  });
});
