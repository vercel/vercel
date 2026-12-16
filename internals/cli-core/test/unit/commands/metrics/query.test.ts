import stripAnsi from 'strip-ansi';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import query from '../../../../src/commands/metrics/query';
import { MetricsTelemetryClient } from '../../../../src/util/telemetry/commands/metrics';
import * as linkModule from '../../../../src/util/projects/link';
import getScope from '../../../../src/util/get-scope';
import getProjectByNameOrId from '../../../../src/util/projects/get-project-by-id-or-name';
import { teamCache } from '../../../../src/util/teams/get-team-by-id-or-slug';
import type { Team } from '@vercel-internals/types';
import { expectDeprecationInJson } from '../../../helpers/deprecation-warning';

vi.mock('../../../../src/util/projects/link');
vi.mock('../../../../src/util/get-scope');
vi.mock('../../../../src/util/projects/get-project-by-id-or-name');

const mockedGetLinkedProject = vi.mocked(linkModule.getLinkedProject);
const mockedGetScope = vi.mocked(getScope);
const mockedGetProjectByNameOrId = vi.mocked(getProjectByNameOrId);
type ScopeResult = Awaited<ReturnType<typeof getScope>>;
type ProjectLookupResult = Awaited<ReturnType<typeof getProjectByNameOrId>>;
let postedBody: Record<string, unknown> | undefined;

class MockTelemetry extends MetricsTelemetryClient {
  constructor() {
    super({ opts: { store: client.telemetryEventStore } });
  }
}

function mockLinkedProject() {
  mockedGetLinkedProject.mockResolvedValue({
    status: 'linked',
    project: {
      id: 'prj_metricstest',
      name: 'my-project',
      accountId: 'team_dummy',
      updatedAt: Date.now(),
      createdAt: Date.now(),
    },
    org: { id: 'team_dummy', slug: 'my-team', type: 'team' },
  });
}

function mockTeamScope(teamSlug = 'my-team') {
  mockedGetScope.mockResolvedValue({
    contextName: teamSlug,
    team: { id: 'team_dummy', slug: teamSlug },
    user: { id: 'user_dummy' },
  } as ScopeResult);
}

function mockUserScope() {
  mockedGetScope.mockResolvedValue({
    contextName: 'user',
    team: null,
    user: { id: 'user_dummy' },
  } as ScopeResult);
}

function mockProjectLookup(projectName = 'other-app', projectId = 'prj_other') {
  mockedGetProjectByNameOrId.mockResolvedValue({
    id: projectId,
    name: projectName,
    accountId: 'team_dummy',
  } as ProjectLookupResult);
}

// Serves one metric from the catalog for any search or activeSince.
function mockMetricCatalog(
  metricId = 'vercel.request.count',
  overrides: Partial<{
    description: string;
    unit: string;
    aggregations: string[];
    dimensions: string[];
  }> = {}
) {
  client.scenario.get('/metrics/v1', (_req, res) => {
    res.json({
      metrics: [
        {
          id: metricId,
          description: overrides.description ?? 'Count',
          dimensions: overrides.dimensions ?? ['httpStatus', 'route'],
          unit: overrides.unit ?? 'count',
          aggregations: overrides.aggregations ?? ['count', 'unique'],
        },
      ],
      pagination: { hasMore: false, nextCursor: null },
    });
  });
}

function mockCustomMetricCatalog(
  metricId = 'checkout.latency',
  overrides: Partial<{
    description: string;
    unit: string;
    aggregations: string[];
    dimensions: string[];
    activeSince: string;
  }> = {}
) {
  client.scenario.get('/metrics/v1', (req, res) => {
    expect(req.query).toEqual({
      kind: 'custom',
      limit: '250',
      search: metricId,
      activeSince: overrides.activeSince ?? '2026-07-29T09:00:42.123Z',
      teamId: 'team_dummy',
    });
    res.json({
      metrics: [
        {
          id: metricId,
          description: overrides.description ?? 'Checkout latency',
          unit: overrides.unit ?? 'milliseconds',
          aggregations: overrides.aggregations ?? [
            'count',
            'sum',
            'avg',
            'p75',
            'p95',
          ],
          dimensions: overrides.dimensions ?? ['source', 'functionRegion'],
        },
      ],
      pagination: { hasMore: false, nextCursor: null },
    });
  });
}

function mockSystemMetricCatalog(
  metricId = 'vercel.request.count',
  aggregations = ['count', 'unique'],
  unit = 'count'
) {
  client.scenario.get('/metrics/v1', (req, res) => {
    expect(req.query).toEqual({
      kind: 'system',
      limit: '250',
      search: metricId,
      activeSince: '2026-07-29T09:00:42.123Z',
      teamId: 'team_dummy',
    });
    res.json({
      metrics: [
        {
          id: metricId,
          description: 'Requests Count',
          unit,
          aggregations,
          dimensions: ['httpStatus', 'route'],
        },
      ],
      pagination: { hasMore: false, nextCursor: null },
    });
  });
}

type CanonicalPoint = {
  timestamp: string;
  dimensions: Record<string, string | null>;
  values: Record<string, number | null>;
};

function mockCanonicalApiSuccess(
  overrides: Partial<{
    series: CanonicalPoint[];
    summary: Omit<CanonicalPoint, 'timestamp'>[];
    effectiveTimeRange: { start: string; end: string };
  }> = {}
) {
  client.scenario.post('/metrics/v1', (req, res) => {
    postedBody =
      typeof req.body === 'string'
        ? JSON.parse(req.body)
        : (req.body as Record<string, unknown>);
    res.json({
      series: overrides.series ?? [
        {
          timestamp: '2026-07-29T10:00:00.000Z',
          dimensions: { source: 'edge' },
          values: { value: 125 },
        },
      ],
      summary: overrides.summary ?? [
        {
          dimensions: { source: 'edge' },
          values: { value: 125 },
        },
      ],
      queryId: 'query_custom',
      meta: {
        ...(overrides.effectiveTimeRange
          ? { effectiveTimeRange: overrides.effectiveTimeRange }
          : {}),
        outputs: {},
        sources: [{ id: 'vercel-main-custom-metrics' }],
        statistics: {
          elapsedMs: 25,
          databaseElapsedMs: 20,
          rowsRead: 100,
          bytesRead: 2048,
        },
      },
    });
  });
}

describe('metrics query v2', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.reset();
    postedBody = undefined;
    mockedGetProjectByNameOrId.mockReset();
    mockLinkedProject();
    mockTeamScope();
  });

  describe('effective time range', () => {
    it('queries second-precision metrics with rounded relative bounds', async () => {
      const now = vi
        .spyOn(Date, 'now')
        .mockReturnValue(new Date('2026-07-29T10:00:42.123Z').getTime());
      try {
        mockMetricCatalog();
        mockCanonicalApiSuccess();
        client.setArgv(
          'metrics',
          'vercel.request.count',
          '--since',
          '10m',
          '--json'
        );

        expect(await query(client, new MockTelemetry())).toBe(0);
        expect(postedBody?.timeRange).toEqual({
          start: '2026-07-29T09:50:00.000Z',
          end: '2026-07-29T10:01:00.000Z',
        });
        const result = JSON.parse(client.stdout.getFullOutput());
        expect(result.query.startTime).toBe('2026-07-29T09:50:00.000Z');
        expect(result.query.endTime).toBe('2026-07-29T10:01:00.000Z');
        expect(result.summary).toEqual([
          { source: 'edge', vercel_request_count_count: 125 },
        ]);
      } finally {
        now.mockRestore();
      }
    });

    it.each([
      { json: true, empty: false },
      { json: false, empty: false },
      { json: true, empty: true },
      { json: false, empty: true },
    ])('reports the API range with json=$json and empty=$empty', async ({
      json,
      empty,
    }) => {
      const effectiveTimeRange = {
        start: '2026-07-29T09:00:00.000Z',
        end: '2026-07-29T11:00:00.000Z',
      };
      mockMetricCatalog();
      mockCanonicalApiSuccess({
        effectiveTimeRange,
        ...(empty ? { summary: [], series: [] } : {}),
      });
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--since',
        '2026-07-29T09:30:00Z',
        '--until',
        '2026-07-29T10:30:00Z',
        '--granularity',
        '1h',
        ...(json ? ['--json'] : [])
      );

      expect(await query(client, new MockTelemetry())).toBe(0);
      expect(postedBody?.timeRange).toEqual({
        start: '2026-07-29T09:00:00.000Z',
        end: '2026-07-29T11:00:00.000Z',
      });
      const out = client.stdout.getFullOutput();
      if (json) {
        const result = JSON.parse(out);
        expect(result.query.startTime).toBe(effectiveTimeRange.start);
        expect(result.query.endTime).toBe(effectiveTimeRange.end);
        expect(result.meta.effectiveTimeRange).toEqual(effectiveTimeRange);
        expect(result.summary).toHaveLength(empty ? 0 : 1);
        expect(client.stderr.getFullOutput()).toBe('');
      } else {
        expect(stripAnsi(out)).toContain(
          '> Period: 2026-07-29 09:00 to 2026-07-29 11:00 (UTC)'
        );
      }
    });
  });

  describe('missing metric', () => {
    it('should return error with schema suggestion', async () => {
      client.setArgv('metrics');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'Missing required metric'
      );
    });
  });

  describe('positional metric', () => {
    it('queries built-in metrics through v1', async () => {
      mockSystemMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--filter',
        'httpStatus >= 500',
        '--prod',
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z',
        '--format=json'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody).toMatchObject({
        scope: {
          ownerId: 'team_dummy',
          projectIds: ['prj_metricstest'],
        },
        timeRange: {
          start: '2026-07-29T09:00:00.000Z',
          end: '2026-07-29T10:01:00.000Z',
        },
        filter: '(httpStatus >= 500) AND (environment:production)',
        metrics: {
          value: {
            metric: 'vercel.request.count',
            aggregation: 'count',
          },
        },
      });
    });

    it('surfaces v1 query rate limits without retrying', async () => {
      mockSystemMetricCatalog();
      let requestCount = 0;
      client.scenario.post('/metrics/v1', (_req, res) => {
        requestCount += 1;
        res
          .set('Retry-After', '60')
          .status(429)
          .json({
            error: {
              code: 'rate_limited',
              message: 'Too many requests - try again in 60s',
            },
          });
      });
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z',
        '--format=json'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(requestCount).toBe(1);
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        error: {
          code: 'rate_limited',
          message: 'Too many requests - try again in 60s',
          hint: 'Wait at least 60 seconds before trying again.',
          retryable: true,
          retryAfterMs: 60000,
        },
      });
    });

    it('defaults byte metrics to sum in v1', async () => {
      mockSystemMetricCatalog(
        'vercel.request.fdt_out_bytes',
        ['count', 'sum', 'avg'],
        'bytes'
      );
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.fdt_out_bytes',
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody).toMatchObject({
        metrics: {
          value: {
            metric: 'vercel.request.fdt_out_bytes',
            aggregation: 'sum',
          },
        },
      });
    });

    it('sends an explicit aggregation missing from the metric catalog to the API', async () => {
      mockSystemMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--aggregation',
        'sum',
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody).toMatchObject({
        metrics: {
          value: { metric: 'vercel.request.count', aggregation: 'sum' },
        },
      });
    });

    it('falls back to the name-based default when the catalog lists no aggregations', async () => {
      mockSystemMetricCatalog('vercel.request.count', []);
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody).toMatchObject({
        metrics: {
          value: { metric: 'vercel.request.count', aggregation: 'count' },
        },
      });
    });

    it('combines --prod with KQL containing OData function names', async () => {
      mockSystemMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--filter',
        'route:"/contains(foo)"',
        '--prod',
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody?.filter).toBe(
        '(route:"/contains(foo)") AND (environment:production)'
      );
    });

    it('sends explicit count ordering to the API when the catalog lacks count', async () => {
      mockSystemMetricCatalog(
        'vercel.speed_insights.lcp_ms',
        ['p75'],
        'milliseconds'
      );
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.speed_insights.lcp_ms',
        '--group-by',
        'route',
        '--order-by',
        'count',
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody).toMatchObject({
        metrics: {
          __seriesCount: {
            metric: 'vercel.speed_insights.lcp_ms',
            aggregation: 'count',
          },
        },
        seriesSelection: {
          rankBy: [{ metric: '__seriesCount', direction: 'desc' }],
        },
      });
    });

    it('uses value ordering by default when v1 does not support count', async () => {
      mockSystemMetricCatalog(
        'vercel.speed_insights.lcp_ms',
        ['p75'],
        'milliseconds'
      );
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.speed_insights.lcp_ms',
        '--group-by',
        'route',
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody?.seriesSelection).toEqual({
        limit: 10,
        mode: 'exact',
        rankBy: [{ metric: 'value', direction: 'desc' }],
      });
      expect(client.stdout.getFullOutput()).toContain('> Order By: value desc');
    });

    it('reports implicit value ordering in v1 JSON output', async () => {
      mockSystemMetricCatalog(
        'vercel.speed_insights.lcp_ms',
        ['p75'],
        'milliseconds'
      );
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.speed_insights.lcp_ms',
        '--group-by',
        'route',
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z',
        '--format=json'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      const result = JSON.parse(client.stdout.getFullOutput());
      expect(result.query).toMatchObject({
        orderBy: 'value',
        orderDirection: 'desc',
      });
      expect(result).toMatchObject({
        orderBy: 'value',
        orderDirection: 'desc',
      });
    });

    it('warns when the v1 endpoint receives an OData filter', async () => {
      mockSystemMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--filter',
        'httpStatus ge 500',
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(stripAnsi(client.stderr.getFullOutput())).toContain(
        '! OData support in --query is deprecated and will be removed soon. KQL will be the only supported filter syntax.'
      );
    });

    it('translates qualified unique aggregations for v1', async () => {
      mockSystemMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--aggregation',
        'unique/visitorId',
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody).toMatchObject({
        metrics: {
          value: {
            metric: 'vercel.request.count',
            aggregation: 'unique',
            dimensions: ['visitorId'],
          },
        },
      });
    });

    it('translates qualified singleton aggregations for v1', async () => {
      // The catalog does not list `singleton`, because it requires dimensions.
      mockSystemMetricCatalog('vercel.analytics.page_view.count', [
        'count',
        'unique',
      ]);
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.analytics.page_view.count',
        '--aggregation',
        'singleton/visitorId',
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody).toMatchObject({
        metrics: {
          value: {
            metric: 'vercel.analytics.page_view.count',
            aggregation: 'singleton',
            dimensions: ['visitorId'],
          },
        },
      });
    });

    it('ranks grouped singleton aggregations by count', async () => {
      mockSystemMetricCatalog('vercel.analytics.page_view.count', [
        'count',
        'unique',
      ]);
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.analytics.page_view.count',
        '--aggregation',
        'singleton/visitorId',
        '--group-by',
        'country',
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody).toMatchObject({
        groupBy: ['country'],
        metrics: {
          value: {
            metric: 'vercel.analytics.page_view.count',
            aggregation: 'singleton',
            dimensions: ['visitorId'],
          },
          __seriesCount: {
            metric: 'vercel.analytics.page_view.count',
            aggregation: 'count',
          },
        },
        outputs: ['value'],
        seriesSelection: {
          rankBy: [{ metric: '__seriesCount', direction: 'desc' }],
        },
      });
    });

    it('passes stddev aggregations to v1', async () => {
      mockSystemMetricCatalog('vercel.request.route_cpu_duration_ms', [
        'avg',
        'stddev',
      ]);
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.route_cpu_duration_ms',
        '--aggregation',
        'stddev',
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody).toMatchObject({
        metrics: {
          value: {
            metric: 'vercel.request.route_cpu_duration_ms',
            aggregation: 'stddev',
          },
        },
      });
    });

    it('formats platform metric values using the schema unit', async () => {
      mockMetricCatalog('vercel.request.route_cpu_duration_ms', {
        unit: 'milliseconds',
        aggregations: ['p75'],
      });
      mockCanonicalApiSuccess({
        series: [
          {
            timestamp: '2026-07-29T10:00:00.000Z',
            dimensions: {},
            values: { value: 1_500 },
          },
        ],
        summary: [{ dimensions: {}, values: { value: 1_500 } }],
      });
      client.setArgv(
        'metrics',
        'vercel.request.route_cpu_duration_ms',
        '--since',
        '2026-07-29T09:00:00.000Z',
        '--until',
        '2026-07-29T10:01:00.000Z'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(client.stdout.getFullOutput()).toContain('1.5s');
    });

    it('queries custom metrics with a complete bucket range', async () => {
      mockCustomMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'checkout.latency',
        '--group-by',
        'source',
        '--filter',
        "source eq 'edge'",
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z',
        '--format=json'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody).toMatchObject({
        scope: {
          ownerId: 'team_dummy',
          projectIds: ['prj_metricstest'],
        },
        timeRange: {
          start: '2026-07-29T09:00:00.000Z',
          end: '2026-07-29T10:01:00.000Z',
        },
        bucketSeconds: 60,
        groupBy: ['source'],
        filter: "source eq 'edge'",
        metrics: {
          value: { metric: 'checkout.latency', aggregation: 'p75' },
          __seriesCount: {
            metric: 'checkout.latency',
            aggregation: 'count',
          },
        },
        outputs: ['value'],
        seriesSelection: {
          limit: 10,
          mode: 'exact',
          rankBy: [{ metric: '__seriesCount', direction: 'desc' }],
        },
      });
      const result = JSON.parse(client.stdout.getFullOutput());
      expect(result.query).toMatchObject({
        startTime: '2026-07-29T09:00:00.000Z',
        endTime: '2026-07-29T10:01:00.000Z',
      });
      expect(result.data).toEqual([
        {
          timestamp: '2026-07-29T10:00:00.000Z',
          source: 'edge',
          checkout_latency_p75: 125,
        },
      ]);
      expect(result.summary).toEqual([
        { source: 'edge', checkout_latency_p75: 125 },
      ]);
      expect(result.queryId).toBe('query_custom');
      expect(result.meta).toEqual({});
    });

    it('keys output metadata by the value column in JSON', async () => {
      mockCustomMetricCatalog();
      client.scenario.post('/metrics/v1', (_req, res) => {
        res.json({
          summary: [{ dimensions: {}, values: { value: 125 } }],
          series: [],
          queryId: 'query_meta',
          meta: {
            outputs: {
              value: {
                kind: 'metric',
                metric: 'checkout.latency',
                aggregation: 'p75',
                unit: 'milliseconds',
                source: { id: 'vercel-main-custom-metrics' },
              },
            },
            sources: [{ id: 'vercel-main-custom-metrics' }],
            statistics: {
              elapsedMs: 25,
              databaseElapsedMs: 20,
              rowsRead: 100,
              bytesRead: 2048,
            },
          },
        });
      });
      client.setArgv(
        'metrics',
        'checkout.latency',
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z',
        '--json'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      const result = JSON.parse(client.stdout.getFullOutput());
      expect(result.queryId).toBe('query_meta');
      expect(result.meta).toEqual({
        outputs: {
          checkout_latency_p75: {
            kind: 'metric',
            metric: 'checkout.latency',
            aggregation: 'p75',
            unit: 'milliseconds',
          },
        },
      });
      expect(client.stdout.getFullOutput()).not.toContain('bytesRead');
    });

    it('formats custom metric values using the catalog unit', async () => {
      mockCustomMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'checkout.latency',
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(client.stdout.getFullOutput()).toContain('125ms');
    });

    it('expands a short custom metric range to one complete bucket', async () => {
      mockCustomMetricCatalog('checkout.latency', {
        activeSince: '2026-07-29T10:00:42.123Z',
      });
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'checkout.latency',
        '--since',
        '2026-07-29T10:00:42.123Z',
        '--until',
        '2026-07-29T10:00:45.456Z',
        '--granularity',
        '1m',
        '--format=json'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody?.timeRange).toEqual({
        start: '2026-07-29T10:00:00.000Z',
        end: '2026-07-29T10:01:00.000Z',
      });
    });

    it('uses the first advertised aggregation when sum is unavailable', async () => {
      mockCustomMetricCatalog('checkout.latency', {
        aggregations: ['avg', 'p95'],
      });
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'checkout.latency',
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody).toMatchObject({
        metrics: {
          value: { metric: 'checkout.latency', aggregation: 'avg' },
        },
      });
    });

    it('returns the catalog error instead of defaulting to sum', async () => {
      const metric = `checkout.${'x'.repeat(101)}`;
      client.scenario.get('/metrics/v1', (req, res) => {
        expect(req.query.search).toBe(metric);
        res.status(400).json({
          error: {
            code: 'invalid_query',
            message: 'search cannot exceed 100 characters',
          },
        });
      });
      client.setArgv(
        'metrics',
        metric,
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z',
        '--format=json'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        error: {
          code: 'invalid_query',
          message: 'search cannot exceed 100 characters',
        },
      });
    });
  });

  describe('metrics omitted from discovery', () => {
    beforeEach(() => {
      client.scenario.get('/metrics/v1', (_req, res) => {
        res.json({
          metrics: [],
          pagination: { hasMore: false, nextCursor: null },
        });
      });
    });

    it.each([
      ['vercel.daemon.count', 'count'],
      ['vercel.daemon.cpu_time_ms', 'sum'],
      ['vercel.drive_read.bytes', 'sum'],
      ['checkout.latency', 'sum'],
      ['checkout.count', 'sum'],
    ])('queries %s with the %s default', async (metric, aggregation) => {
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        metric,
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody).toMatchObject({
        scope: {
          ownerId: 'team_dummy',
          projectIds: ['prj_metricstest'],
        },
        metrics: { value: { metric, aggregation } },
      });
      expect(client.stdout.getFullOutput()).toContain(metric);
      expect(client.stdout.getFullOutput()).not.toContain('125ms');
      expect(client.stderr.getFullOutput()).not.toContain('Unknown metric');
    });

    it('preserves explicit aggregations and dimensions in JSON queries', async () => {
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.daemon.count',
        '--aggregation',
        'unique/instanceId',
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z',
        '--format=json'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody).toMatchObject({
        metrics: {
          value: {
            metric: 'vercel.daemon.count',
            aggregation: 'unique',
            dimensions: ['instanceId'],
          },
        },
      });
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        query: {
          metric: 'vercel.daemon.count',
          aggregation: 'unique/instanceId',
        },
      });
    });

    it('preserves explicit singleton aggregations in JSON queries', async () => {
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.analytics.page_view.count',
        '--aggregation',
        'singleton/visitorId',
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z',
        '--format=json'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody).toMatchObject({
        metrics: {
          value: {
            metric: 'vercel.analytics.page_view.count',
            aggregation: 'singleton',
            dimensions: ['visitorId'],
          },
        },
      });
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        query: {
          metric: 'vercel.analytics.page_view.count',
          aggregation: 'singleton/visitorId',
        },
      });
    });

    it.each([
      ['checkout.count', 'persecond', { aggregation: 'sum', per: 'second' }],
      [
        'checkout.count',
        'percent',
        { aggregation: 'sum', normalize: 'percent' },
      ],
      [
        'vercel.daemon.count',
        'persecond',
        { aggregation: 'count', per: 'second' },
      ],
      [
        'vercel.daemon.count',
        'percent',
        { aggregation: 'count', normalize: 'percent' },
      ],
    ])('queries %s with %s using the correct additive aggregation', async (metric, aggregation, selection) => {
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        metric,
        '--aggregation',
        aggregation,
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z',
        '--format=json'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody).toMatchObject({
        metrics: { value: { metric, ...selection } },
      });
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        query: { metric, aggregation },
      });
    });

    describe('unknown metrics rejected by the query API', () => {
      beforeEach(() => {
        client.scenario.post('/metrics/v1', (req, res) => {
          postedBody = req.body as Record<string, unknown>;
          res.status(400).json({
            error: {
              code: 'unknown_metric',
              message: 'Unknown metric "vercel.bogus".',
            },
          });
        });
      });

      it('surfaces the API error in text output', async () => {
        client.setArgv(
          'metrics',
          'vercel.bogus',
          '--since',
          '2026-07-29T09:00:42.123Z',
          '--until',
          '2026-07-29T10:00:42.123Z'
        );

        const exitCode = await query(client, new MockTelemetry());

        expect(exitCode).toBe(1);
        expect(postedBody).toMatchObject({
          metrics: { value: { metric: 'vercel.bogus', aggregation: 'sum' } },
        });
        expect(client.stderr.getFullOutput()).toContain(
          'Unknown metric "vercel.bogus"'
        );
        expect(client.stdout.getFullOutput()).toBe('');
      });

      it('surfaces the API error in JSON output', async () => {
        client.setArgv(
          'metrics',
          'vercel.bogus',
          '--since',
          '2026-07-29T09:00:42.123Z',
          '--until',
          '2026-07-29T10:00:42.123Z',
          '--format=json'
        );

        const exitCode = await query(client, new MockTelemetry());

        expect(exitCode).toBe(1);
        expect(postedBody).toMatchObject({
          metrics: { value: { metric: 'vercel.bogus', aggregation: 'sum' } },
        });
        expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
          error: {
            code: 'unknown_metric',
            message: 'Unknown metric "vercel.bogus".',
          },
        });
      });
    });
  });

  describe('metric validation', () => {
    function mockUnknownMetricCatalog() {
      client.scenario.get('/metrics/v1', (_req, res) => {
        res.status(400).json({
          error: {
            code: 'unknown_metric',
            message: 'Unknown metric "bogus".',
            allowedValues: ['vercel.request.count'],
          },
        });
      });
    }

    it('should return error with available metrics', async () => {
      mockUnknownMetricCatalog();
      client.setArgv('metrics', 'vercel.bogus');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain('Unknown metric "bogus"');
      expect(client.stderr.getFullOutput()).toContain(
        'Available values: vercel.request.count'
      );
    });

    it('should return JSON error with --format=json', async () => {
      mockUnknownMetricCatalog();
      client.setArgv('metrics', 'vercel.bogus', '--format=json');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      const output = client.stdout.getFullOutput();
      const parsed = JSON.parse(output);
      expect(parsed.error.code).toBe('unknown_metric');
      expect(parsed.error.allowedValues).toContain('vercel.request.count');
    });

    it('should return error for a non-queryable metric with available values', async () => {
      mockMetricCatalog('vercel.request.count');
      client.scenario.post('/metrics/v1', (_req, res) => {
        res.status(400).json({
          error: {
            code: 'metric_not_queryable',
            message: 'Metric "vercel.request" is not directly queryable.',
            allowedValues: ['vercel.request.count'],
          },
        });
      });
      client.setArgv('metrics', 'vercel.request');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain('not directly queryable');
      expect(client.stderr.getFullOutput()).toContain(
        'Available values: vercel.request.count'
      );
    });
  });

  describe('default aggregation', () => {
    it('should default to count for count metrics without sum', async () => {
      mockMetricCatalog('vercel.request.count', {
        unit: 'count',
      });
      mockCanonicalApiSuccess();
      client.setArgv('metrics', 'vercel.request.count');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody).toMatchObject({
        metrics: {
          value: { metric: 'vercel.request.count', aggregation: 'count' },
        },
      });
    });

    it('should default to avg for duration metrics', async () => {
      mockMetricCatalog('vercel.function_invocation.function_duration_ms', {
        description: 'Request Duration',
        unit: 'milliseconds',
        aggregations: ['avg', 'p95'],
      });
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.function_invocation.function_duration_ms'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody).toMatchObject({
        metrics: { value: { aggregation: 'avg' } },
      });
    });

    it('should default to sum for byte metrics', async () => {
      mockMetricCatalog('vercel.request.fdt_out_bytes', {
        description: 'Bandwidth',
        unit: 'bytes',
        aggregations: ['sum', 'avg'],
      });
      mockCanonicalApiSuccess();
      client.setArgv('metrics', 'vercel.request.fdt_out_bytes');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody).toMatchObject({
        metrics: { value: { aggregation: 'sum' } },
      });
    });
  });

  describe('API validation errors', () => {
    it('should show available aggregations when the API rejects an aggregation', async () => {
      mockMetricCatalog();
      client.scenario.post('/metrics/v1', (_req, res) => {
        res.status(400).json({
          error: {
            code: 'invalid_aggregation',
            message:
              'Aggregation "median" is not valid for metric "vercel.request.count".',
            allowedValues: ['sum'],
          },
        });
      });
      client.setArgv('metrics', 'vercel.request.count', '-a', 'median');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain('Available values: sum');
    });

    it('should show available dimensions when the API rejects a groupBy dimension', async () => {
      mockMetricCatalog();
      client.scenario.post('/metrics/v1', (_req, res) => {
        res.status(400).json({
          error: {
            code: 'invalid_dimension',
            message:
              'Group by uses invalid dimension "not_a_dimension" for metric "vercel.request.count".',
            allowedValues: ['route', 'request_path'],
          },
        });
      });
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--group-by',
        'not_a_dimension'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'Available values: route, request_path'
      );
    });
  });

  describe('scope resolution', () => {
    it('should use linked project by default', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv('metrics', 'vercel.request.count');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody?.scope).toEqual({
        ownerId: 'team_dummy',
        projectIds: ['prj_metricstest'],
      });
    });

    it('should use --project with team context', async () => {
      mockMetricCatalog();
      mockTeamScope('my-team');
      mockProjectLookup('other-app');
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--project',
        'other-app'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody?.scope).toEqual({
        ownerId: 'team_dummy',
        projectIds: ['prj_other'],
      });
    });

    it('should resolve a project ID passed to --project', async () => {
      mockMetricCatalog();
      mockTeamScope('my-team');
      mockedGetProjectByNameOrId.mockResolvedValue({
        id: 'prj_direct',
        name: 'other-app',
        accountId: 'team_dummy',
      } as ProjectLookupResult);
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--project',
        'prj_direct'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(mockedGetProjectByNameOrId).toHaveBeenCalledWith(
        client,
        'prj_direct',
        'team_dummy'
      );
      expect(postedBody?.scope).toEqual({
        ownerId: 'team_dummy',
        projectIds: ['prj_direct'],
      });
    });

    it('should use --all with team context', async () => {
      mockMetricCatalog();
      mockTeamScope('my-team');
      mockCanonicalApiSuccess();
      client.setArgv('metrics', 'vercel.request.count', '--all');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody?.scope).toEqual({
        ownerId: 'team_dummy',
      });
    });

    it('should error when both --all and --project', async () => {
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--all',
        '--project',
        'my-app'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'Cannot specify both --all and --project'
      );
    });

    it('should error when not linked and no project flag', async () => {
      mockedGetLinkedProject.mockResolvedValue({
        status: 'not_linked',
        org: null,
        project: null,
      });
      client.setArgv('metrics', 'vercel.request.count');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain('No linked project');
    });

    it('should return exitCode from getLinkedProject on error', async () => {
      mockedGetLinkedProject.mockResolvedValue({
        status: 'error',
        exitCode: 1,
      });
      client.setArgv('metrics', 'vercel.request.count');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
    });

    it('should error when no team context with --all', async () => {
      mockUserScope();
      client.setArgv('metrics', 'vercel.request.count', '--all');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain('No team context found');
    });

    it('should error when no team context with --project', async () => {
      mockUserScope();
      client.setArgv('metrics', 'vercel.request.count', '--project', 'my-app');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain('No team context found');
    });

    it('should use getScope team for --project even when linked to a different team', async () => {
      mockMetricCatalog();
      mockLinkedProject();
      mockTeamScope('other-team');
      mockedGetProjectByNameOrId.mockResolvedValue({
        id: 'prj_other_team',
        name: 'other-app',
        accountId: 'team_dummy',
      } as ProjectLookupResult);
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--project',
        'other-app'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody?.scope).toEqual({
        ownerId: 'team_dummy',
        projectIds: ['prj_other_team'],
      });
    });
  });

  describe('text output', () => {
    it('should output ungrouped text', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess({
        series: [
          {
            timestamp: '2025-01-15T10:00:00Z',
            dimensions: {},
            values: { value: 89 },
          },
          {
            timestamp: '2025-01-15T10:05:00Z',
            dimensions: {},
            values: { value: 102 },
          },
        ],
        summary: [{ dimensions: {}, values: { value: 191 } }],
      });
      client.setArgv('metrics', 'vercel.request.count');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      const output = client.stdout.getFullOutput();
      expect(output).toContain('> Metric:');
      expect(output).toContain('sparklines:');
    });

    it('should output grouped text', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess({
        series: [
          {
            timestamp: '2025-01-15T10:00:00Z',
            dimensions: { httpStatus: '200' },
            values: { value: 4520 },
          },
          {
            timestamp: '2025-01-15T10:00:00Z',
            dimensions: { httpStatus: '500' },
            values: { value: 89 },
          },
        ],
        summary: [],
      });
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--group-by',
        'httpStatus'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      const output = client.stdout.getFullOutput();
      expect(output).toContain('httpStatus');
      expect(output).toContain('sparklines:');
      expect(output).toContain('> Groups:');
    });

    it('should output no-data message for empty data', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess({ series: [], summary: [] });
      client.setArgv('metrics', 'vercel.request.count');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      const output = client.stdout.getFullOutput();
      expect(output).toContain('> Metric:');
      expect(output).toContain('No data');
      expect(output).not.toContain('sparklines:');
    });

    it('should hide ordering metadata for ungrouped text output', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess({ series: [], summary: [] });
      client.setArgv('metrics', 'vercel.request.count');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      const output = client.stdout.getFullOutput();
      expect(output).not.toContain('> Order By:');
      expect(output).not.toContain('> Order Direction:');
      expect(postedBody?.seriesSelection).toBeUndefined();
    });

    it('should show default count ordering metadata for grouped text output', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess({ series: [], summary: [] });
      client.setArgv('metrics', 'vercel.request.count', '--group-by', 'route');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      const output = client.stdout.getFullOutput();
      expect(output).toContain('> Order By:');
      expect(output).toContain('count desc (default)');
      expect(output).not.toContain('> Order Direction:');
    });

    it('should show event count default ordering metadata for non-count aggregations', async () => {
      mockMetricCatalog('vercel.request.route_cpu_duration_ms', {
        description: 'Request Duration',
        unit: 'milliseconds',
        aggregations: ['count', 'p95'],
        dimensions: ['route'],
      });
      mockCanonicalApiSuccess({ series: [], summary: [] });
      client.setArgv(
        'metrics',
        'vercel.request.route_cpu_duration_ms',
        '--aggregation',
        'p95',
        '--group-by',
        'route'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      const output = client.stdout.getFullOutput();
      expect(output).toContain('> Order By:');
      expect(output).toContain('count desc (default)');
      expect(postedBody?.seriesSelection).toMatchObject({
        rankBy: [{ metric: '__seriesCount', direction: 'desc' }],
      });
    });

    it('should show value ordering metadata when ordering by value', async () => {
      mockMetricCatalog('vercel.speed_insights.lcp_ms', {
        description: 'Largest Contentful Paint',
        unit: 'milliseconds',
        aggregations: ['count', 'p75'],
        dimensions: ['route'],
      });
      mockCanonicalApiSuccess({ series: [], summary: [] });
      client.setArgv(
        'metrics',
        'vercel.speed_insights.lcp_ms',
        '--aggregation',
        'p75',
        '--group-by',
        'route',
        '--order-by',
        'value'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      const output = client.stdout.getFullOutput();
      expect(output).toContain('> Order By:');
      expect(output).toContain('value desc');
      expect(output).not.toContain('(default)');
      expect(output).not.toContain('> Order Direction:');
    });
  });

  describe('JSON output', () => {
    it('should output the query and results with --format=json', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv('metrics', 'vercel.request.count', '--format=json');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.query.metric).toBe('vercel.request.count');
      expect(parsed.data).toHaveLength(1);
      expect(parsed.summary).toHaveLength(1);
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it('should stay quiet on stderr when JSON output adjusts granularity', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--format=json',
        '--since',
        '2025-01-01T00:00:00Z',
        '--until',
        '2025-01-10T00:00:00Z',
        '--granularity',
        '1m'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.query.granularity).toEqual({ hours: 4 });
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it('should include default ordering metadata for grouped queries', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--group-by',
        'route',
        '--format=json'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.orderBy).toBe('count');
      expect(parsed.orderDirection).toBe('desc');
      expect(parsed.query.orderBy).toBe('count');
    });
  });

  describe('--limit flag', () => {
    it('should send custom limit to API as the series limit', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--group-by',
        'route',
        '--limit',
        '50'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody?.seriesSelection).toMatchObject({ limit: 50 });
    });
  });

  describe('--order-by and --order flags', () => {
    it('should pass value ordering to the API and JSON metadata', async () => {
      mockMetricCatalog('vercel.speed_insights.lcp_ms', {
        unit: 'milliseconds',
        aggregations: ['count', 'p75'],
        dimensions: ['route'],
      });
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.speed_insights.lcp_ms',
        '--aggregation',
        'p75',
        '--group-by',
        'route',
        '--order-by',
        'value',
        '--order',
        'DESC',
        '--format=json'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody?.seriesSelection).toMatchObject({
        rankBy: [{ metric: 'value', direction: 'desc' }],
      });
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.query.orderBy).toBe('value');
      expect(parsed.query.orderDirection).toBe('desc');
      expect(parsed.orderBy).toBe('value');
      expect(parsed.orderDirection).toBe('desc');
    });

    it('should support shorthand aliases for limit and time bounds', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--group-by',
        'route',
        '--order',
        'asc',
        '-l',
        '5',
        '-s',
        '2025-01-15T00:00:00Z',
        '-u',
        '2025-01-15T01:00:00Z'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody?.seriesSelection).toEqual({
        limit: 5,
        mode: 'exact',
        rankBy: [{ metric: 'value', direction: 'asc' }],
      });
      expect(postedBody?.timeRange).toEqual({
        start: '2025-01-15T00:00:00.000Z',
        end: '2025-01-15T01:00:00.000Z',
      });
    });

    it('should rank by event count when ordering a non-count aggregation by count', async () => {
      mockMetricCatalog('vercel.request.route_cpu_duration_ms', {
        unit: 'milliseconds',
        aggregations: ['count', 'p95'],
        dimensions: ['route'],
      });
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.route_cpu_duration_ms',
        '--aggregation',
        'p95',
        '--group-by',
        'route',
        '--order-by',
        'count',
        '--order',
        'asc',
        '--format=json'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody?.seriesSelection).toMatchObject({
        rankBy: [{ metric: '__seriesCount', direction: 'asc' }],
      });
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.orderBy).toBe('count');
      expect(parsed.orderDirection).toBe('asc');
    });

    it('should reject invalid order values', async () => {
      client.setArgv('metrics', 'vercel.request.count', '--order', 'ascending');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(postedBody).toBeUndefined();
      expect(client.stderr.getFullOutput()).toContain(
        'Invalid order "ascending"'
      );
    });

    it('should reject invalid order-by values', async () => {
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--order-by',
        'latency'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(postedBody).toBeUndefined();
      const error = client.stderr.getFullOutput();
      expect(error).toContain('Invalid order-by "latency"');
      expect(error).toContain('value');
      expect(error).toContain('count');
    });
  });

  describe('--filter flag', () => {
    it('should pass filter string to API', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--filter',
        'httpStatus >= 500'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody?.filter).toBe('httpStatus >= 500');
      expect(client.stderr.getFullOutput()).not.toContain('OData');
    });

    it('should AND repeated OData filters with OData syntax and warn', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--filter',
        'http_status ge 500',
        '-f',
        "contains(request_path, '/api')"
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody?.filter).toBe(
        "(http_status ge 500) and (contains(request_path, '/api'))"
      );
      expect(stripAnsi(client.stderr.getFullOutput())).toContain(
        '! OData support in --query is deprecated'
      );
    });

    it('should pass production filter to API with --prod', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv('metrics', 'vercel.request.count', '--prod');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody?.filter).toBe('environment:production');
    });

    it('keeps --prod working with a deprecation warning', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv('metrics', 'vercel.request.count', '--prod');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(client.stderr.getFullOutput()).toContain(
        '--prod is deprecated. Use --environment production.'
      );
    });

    it.each([
      ['--environment', 'preview', 'environment:preview'],
      ['-e', 'production', 'environment:production'],
      ['--environment', 'staging-2', 'environment:staging-2'],
    ])('should pass %s %s to the API as a filter', async (flag, value, filter) => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv('metrics', 'vercel.request.count', flag, value);

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody?.filter).toBe(filter);
      expect(client.stderr.getFullOutput()).not.toContain('deprecated');
    });

    it('should pass --environment as a KQL filter on the canonical endpoint', async () => {
      mockSystemMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--filter',
        'httpStatus >= 500',
        '--environment',
        'preview',
        '--since',
        '2026-07-29T09:00:42.123Z',
        '--until',
        '2026-07-29T10:00:42.123Z',
        '--json'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody?.filter).toBe(
        '(httpStatus >= 500) AND (environment:preview)'
      );
    });

    it('should reject --prod together with --environment', async () => {
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--prod',
        '--environment',
        'preview'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(2);
      expect(postedBody).toBeUndefined();
      expect(client.stderr.getFullOutput()).toContain(
        "Can't use --prod with --environment. Use --environment."
      );
    });

    it.each([
      [['--prod', '--environment', 'preview'], 'CONFLICTING_OPTIONS'],
      [['--environment', 'pre view'], 'INVALID_ENVIRONMENT'],
    ])('should report %j as a JSON error with --json', async (args, code) => {
      client.setArgv('metrics', 'vercel.request.count', ...args, '--json');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(2);
      expect(postedBody).toBeUndefined();
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        error: { code },
      });
    });

    it.each([
      "prod'uction",
      'pre view',
      '',
    ])('should reject the environment %j before querying', async environment => {
      client.setArgv(
        'metrics',
        'vercel.request.count',
        `--environment=${environment}`
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(2);
      expect(postedBody).toBeUndefined();
      expect(client.stderr.getFullOutput()).toContain(
        'Environments use letters, numbers, and hyphens'
      );
    });

    it('should AND production filter with OData filters using OData syntax', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--filter',
        'http_status ge 500',
        '--prod'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody?.filter).toBe(
        "(http_status ge 500) and (environment eq 'production')"
      );
    });
  });

  describe('API errors', () => {
    it('should handle 402 payment required', async () => {
      mockMetricCatalog();
      client.scenario.post('/metrics/v1', (_req, res) => {
        res.status(402).json({
          error: {
            code: 'PAYMENT_REQUIRED',
            message:
              'This feature requires an Observability Plus subscription. Upgrade at https://vercel.com/dashboard/settings/billing',
          },
        });
      });
      client.setArgv('metrics', 'vercel.request.count');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'Observability Plus subscription'
      );
    });

    it('should point a 402 at the command that buys the add-on', async () => {
      mockMetricCatalog();
      client.scenario.post('/metrics/v1', (_req, res) => {
        res.status(402).json({
          error: {
            code: 'PAYMENT_REQUIRED',
            message: 'Observability Plus is required to run this query',
          },
        });
      });
      client.setArgv('metrics', 'vercel.request.count');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      // The CLI can complete the purchase itself, so the billing dashboard is
      // a detour.
      expect(client.stderr.getFullOutput()).toContain(
        'buy addon observability-plus'
      );
    });

    it('pins a linked-team 402 to that team plan, not the selected team', async () => {
      const hobby = {
        id: 'team_hobby',
        slug: 'hobby-team',
        billing: { plan: 'hobby' },
      } as Team;
      const pro = {
        id: 'team_pro',
        slug: 'pro-team',
        billing: { plan: 'pro' },
      } as Team;
      for (const team of [hobby, pro]) {
        teamCache.set(team.id, team);
        teamCache.set(team.slug, team);
      }
      const previousTeam = client.config.currentTeam;
      client.config.currentTeam = pro.id;
      mockedGetLinkedProject.mockResolvedValue({
        status: 'linked',
        project: {
          id: 'prj_linked',
          name: 'linked-app',
          accountId: hobby.id,
          updatedAt: Date.now(),
          createdAt: Date.now(),
        },
        org: { id: hobby.id, slug: hobby.slug, type: 'team' },
      });
      mockMetricCatalog();
      client.scenario.post('/metrics/v1', (_req, res) => {
        res.status(402).json({
          error: {
            code: 'PAYMENT_REQUIRED',
            message: 'Observability Plus is required to run this query',
          },
        });
      });
      client.setArgv('metrics', 'vercel.request.count');

      try {
        const exitCode = await query(client, new MockTelemetry());

        expect(exitCode).toBe(1);
        const printed = client.stderr.getFullOutput();
        expect(printed).toContain('buy pro --scope hobby-team');
        expect(printed).not.toContain('pro-team');
      } finally {
        client.config.currentTeam = previousTeam;
        for (const key of [hobby.id, hobby.slug, pro.id, pro.slug]) {
          teamCache.delete(key);
        }
      }
    });

    it('should include conditional subscription guidance in JSON output', async () => {
      mockMetricCatalog();
      client.scenario.post('/metrics/v1', (_req, res) => {
        res.status(402).json({
          error: {
            code: 'PAYMENT_REQUIRED',
            message: 'Observability Plus is required to run this query',
          },
        });
      });
      client.setArgv('metrics', 'vercel.request.count', '--format=json');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.error.code).toBe('PAYMENT_REQUIRED');
      expect(parsed.error.hint).toContain(
        'Check whether Observability Plus is disabled'
      );
      expect(parsed.error.retryable).toBe(false);
      expect(parsed.error.next[0].command).toContain(
        'buy addon observability-plus'
      );
      expect(parsed.error.next[0].when).toContain('approved');
    });

    it('should surface the API quota message for 402 responses', async () => {
      mockMetricCatalog();
      client.scenario.post('/metrics/v1', (_req, res) => {
        res.status(402).json({
          error: {
            code: 'payment_required',
            message:
              'You have reached the daily observability metrics query limit for your team. Request a higher usage limit from your Vercel account team.',
          },
        });
      });
      client.setArgv('metrics', 'vercel.request.count');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'You have reached the daily observability metrics query limit'
      );
      // A spent quota is not a missing subscription, and the team may well
      // already hold one. Buying a second does not raise the limit.
      expect(client.stderr.getFullOutput()).not.toContain('buy addon');
    });

    it("should keep the purchase hint off another product's 402", async () => {
      mockMetricCatalog();
      client.scenario.post('/metrics/v1', (_req, res) => {
        res.status(402).json({
          error: {
            code: 'payment_required',
            message:
              'Accessing Analytics custom events requires an Enterprise or Pro plan.',
          },
        });
      });
      client.setArgv('metrics', 'vercel.request.count');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      // Every paid product on this endpoint refuses with 402, so the status
      // alone would sell Observability Plus to answer a Web Analytics gate.
      expect(client.stderr.getFullOutput()).toContain('Enterprise or Pro plan');
      expect(client.stderr.getFullOutput()).not.toContain('buy addon');
    });

    it('should handle 403 forbidden', async () => {
      mockMetricCatalog();
      client.scenario.post('/metrics/v1', (_req, res) => {
        res.status(403).json({ error: { code: 'FORBIDDEN' } });
      });
      client.setArgv('metrics', 'vercel.request.count');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain('do not have permission');
    });

    it('should handle 500 internal error', async () => {
      mockMetricCatalog();
      client.scenario.post('/metrics/v1', (_req, res) => {
        res.status(500).json({ error: { code: 'INTERNAL_ERROR' } });
      });
      client.setArgv('metrics', 'vercel.request.count');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain('internal error');
    });

    it('should handle 400 bad request', async () => {
      mockMetricCatalog();
      client.scenario.post('/metrics/v1', (_req, res) => {
        res
          .status(400)
          .json({ error: { code: 'BAD_REQUEST', message: 'Invalid query' } });
      });
      client.setArgv('metrics', 'vercel.request.count');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain('Invalid query');
    });

    const unsupportedAggregation = {
      error: {
        code: 'invalid_request',
        message: 'Invalid metrics request',
        issues: [
          {
            path: 'metrics.value',
            message:
              'Metric "vercel.function_invocation.count" does not support aggregation "avg"; supported: count, unique',
          },
        ],
      },
    };

    it('shows the API validation issues for a 400', async () => {
      mockMetricCatalog('vercel.function_invocation.count');
      client.scenario.post('/metrics/v1', (_req, res) => {
        res.status(400).json(unsupportedAggregation);
      });
      client.setArgv(
        'metrics',
        'vercel.function_invocation.count',
        '--aggregation',
        'avg'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toContain(
        'Invalid metrics request\n  Metric "vercel.function_invocation.count" does not support aggregation "avg"; supported: count, unique\n'
      );
      expect(stderr).not.toContain('metrics.value');
      expect(client.stdout.getFullOutput()).toBe('');
    });

    it('adds the API validation issues to the JSON error', async () => {
      mockMetricCatalog('vercel.function_invocation.count');
      client.scenario.post('/metrics/v1', (_req, res) => {
        res.status(400).json(unsupportedAggregation);
      });
      client.setArgv(
        'metrics',
        'vercel.function_invocation.count',
        '--aggregation',
        'avg',
        '--json'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.error.code).toBe('invalid_request');
      expect(parsed.error.message).toBe('Invalid metrics request');
      expect(parsed.error.issues).toEqual(unsupportedAggregation.error.issues);
    });

    it('should show a friendly message for 429 responses', async () => {
      mockMetricCatalog();
      client.scenario.post('/metrics/v1', (_req, res) => {
        res.status(429).json({
          error: {
            code: 'rate_limited',
            message:
              'Too many requests. Please wait and try again. If you need a higher limit, request one from your Vercel account team.',
          },
        });
      });
      client.setArgv('metrics', 'vercel.request.count');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'Too many requests. Please wait and try again.'
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:metric-id', value: 'vercel.request.count' },
        { key: 'error_code', value: 'rate_limited' },
        { key: 'error_status', value: '429' },
      ]);
    });

    it('should handle API error in JSON mode', async () => {
      mockMetricCatalog();
      client.scenario.post('/metrics/v1', (_req, res) => {
        res.status(402).json({ error: { code: 'PAYMENT_REQUIRED' } });
      });
      client.setArgv('metrics', 'vercel.request.count', '--format=json');

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      const output = client.stdout.getFullOutput();
      const parsed = JSON.parse(output);
      expect(parsed.error.code).toBe('PAYMENT_REQUIRED');
    });
  });

  describe('telemetry', () => {
    it('should track metric argument', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv('metrics', 'vercel.request.count');

      await query(client, new MockTelemetry());

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:metric-id', value: 'vercel.request.count' },
      ]);
    });

    it('should track aggregation option', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv('metrics', 'vercel.request.count', '--aggregation', 'p95');

      await query(client, new MockTelemetry());

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:metric-id', value: 'vercel.request.count' },
        { key: 'option:aggregation', value: 'p95' },
      ]);
    });

    it('should track group-by option', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--group-by',
        'http_status'
      );

      await query(client, new MockTelemetry());

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:metric-id', value: 'vercel.request.count' },
        { key: 'option:group-by', value: 'http_status' },
      ]);
    });

    it('should track limit option as redacted', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv('metrics', 'vercel.request.count', '--limit', '50');

      await query(client, new MockTelemetry());

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:metric-id', value: 'vercel.request.count' },
        { key: 'option:limit', value: '[REDACTED]' },
      ]);
    });

    it('should track order options', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--order-by',
        'value',
        '--order',
        'desc'
      );

      await query(client, new MockTelemetry());

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:metric-id', value: 'vercel.request.count' },
        { key: 'option:order-by', value: 'value' },
        { key: 'option:order', value: 'desc' },
      ]);
    });

    it('should track options before invalid order-by returns', async () => {
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--order-by',
        'latency',
        '--filter',
        'http_status ge 500',
        '--prod'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:metric-id', value: 'vercel.request.count' },
        { key: 'option:order-by', value: 'latency' },
        { key: 'option:filter', value: '[REDACTED]' },
        { key: 'flag:prod', value: 'TRUE' },
        { key: 'error_code', value: 'INVALID_ORDER_BY' },
      ]);
    });

    it('should track filter option as redacted', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--filter',
        'http_status ge 500'
      );

      await query(client, new MockTelemetry());

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:metric-id', value: 'vercel.request.count' },
        { key: 'option:filter', value: '[REDACTED]' },
      ]);
    });

    it('should track --prod flag', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv('metrics', 'vercel.request.count', '--prod');

      await query(client, new MockTelemetry());

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:metric-id', value: 'vercel.request.count' },
        { key: 'flag:prod', value: 'TRUE' },
      ]);
    });

    it('should track --environment', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--environment',
        'preview'
      );

      await query(client, new MockTelemetry());

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:metric-id', value: 'vercel.request.count' },
        { key: 'option:environment', value: 'preview' },
      ]);
    });

    it('should track --all flag', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      mockTeamScope();
      client.setArgv('metrics', 'vercel.request.count', '--all');

      await query(client, new MockTelemetry());

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:metric-id', value: 'vercel.request.count' },
        { key: 'flag:all', value: 'TRUE' },
      ]);
    });

    it('should track format option', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv('metrics', 'vercel.request.count', '--format=json');

      await query(client, new MockTelemetry());

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:metric-id', value: 'vercel.request.count' },
        { key: 'option:format', value: 'json' },
      ]);
    });

    it('should track granularity option', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv('metrics', 'vercel.request.count', '--granularity', '5m');

      await query(client, new MockTelemetry());

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:metric-id', value: 'vercel.request.count' },
        { key: 'option:granularity', value: '5m' },
      ]);
    });

    it('should track bucket-timezone option', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--bucket-timezone',
        'Europe/Paris'
      );

      await query(client, new MockTelemetry());

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:metric-id', value: 'vercel.request.count' },
        { key: 'option:bucket-timezone', value: 'Europe/Paris' },
        { key: 'error_code', value: 'UNSUPPORTED_BUCKET_TIMEZONE' },
      ]);
    });

    it('should track project option as redacted', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess();
      mockTeamScope();
      mockProjectLookup('my-app', 'prj_my_app');
      client.setArgv('metrics', 'vercel.request.count', '--project', 'my-app');

      await query(client, new MockTelemetry());

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:metric-id', value: 'vercel.request.count' },
        { key: 'option:project', value: '[REDACTED]' },
      ]);
    });
  });

  describe('request body', () => {
    it('should send correct request structure', async () => {
      mockMetricCatalog('vercel.request.route_cpu_duration_ms', {
        description: 'Request Duration',
        unit: 'milliseconds',
        aggregations: ['count', 'avg', 'p95'],
      });
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.request.route_cpu_duration_ms',
        '--aggregation',
        'p95',
        '--group-by',
        'httpStatus',
        '--since',
        '2025-01-15T00:00:00Z',
        '--until',
        '2025-01-15T06:00:00Z',
        '--granularity',
        '15m'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody).toEqual({
        scope: { ownerId: 'team_dummy', projectIds: ['prj_metricstest'] },
        timeRange: {
          start: '2025-01-15T00:00:00.000Z',
          end: '2025-01-15T06:00:00.000Z',
        },
        bucketSeconds: 900,
        groupBy: ['httpStatus'],
        metrics: {
          value: {
            metric: 'vercel.request.route_cpu_duration_ms',
            aggregation: 'p95',
          },
          __seriesCount: {
            metric: 'vercel.request.route_cpu_duration_ms',
            aggregation: 'count',
          },
        },
        outputs: ['value'],
        seriesSelection: {
          limit: 10,
          mode: 'exact',
          rankBy: [{ metric: '__seriesCount', direction: 'desc' }],
        },
      });
    });

    it('reports the API-aligned range for unaligned flag bounds', async () => {
      mockMetricCatalog();
      mockCanonicalApiSuccess({
        effectiveTimeRange: {
          start: '2025-01-15T10:00:00.000Z',
          end: '2025-01-15T11:00:00.000Z',
        },
      });
      client.setArgv(
        'metrics',
        'vercel.request.count',
        '--since',
        '2025-01-15T10:03:00Z',
        '--until',
        '2025-01-15T10:58:00Z',
        '--granularity',
        '15m'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(postedBody?.timeRange).toEqual({
        start: '2025-01-15T10:00:00.000Z',
        end: '2025-01-15T11:00:00.000Z',
      });
      expect(stripAnsi(client.stdout.getFullOutput())).toContain(
        '> Period: 2025-01-15 10:00 to 2025-01-15 11:00 (UTC)'
      );
    });

    it('should reject --bucket-timezone before querying', async () => {
      mockMetricCatalog('vercel.analytics.page_view.count');
      mockCanonicalApiSuccess();
      client.setArgv(
        'metrics',
        'vercel.analytics.page_view.count',
        '--since',
        '2026-05-28',
        '--until',
        '2026-05-29',
        '--granularity',
        '1d',
        '--bucket-timezone',
        'Europe/Paris'
      );

      const exitCode = await query(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(postedBody).toBeUndefined();
      expect(client.stderr.getFullOutput()).toContain(
        '--bucket-timezone is not supported by the new Observability query API yet.'
      );
    });
  });
});

describe('metrics --query', () => {
  // Runs a metrics query with a fresh client, recording the query body.
  async function run(...args: string[]) {
    client.reset();
    vi.clearAllMocks();
    postedBody = undefined;
    mockedGetProjectByNameOrId.mockReset();
    mockLinkedProject();
    mockTeamScope();
    mockSystemMetricCatalog();
    mockCanonicalApiSuccess();
    client.setArgv(
      'metrics',
      'vercel.request.count',
      '--since',
      '2026-07-29T09:00:42.123Z',
      '--until',
      '2026-07-29T10:00:42.123Z',
      ...args
    );
    const exitCode = await query(client, new MockTelemetry());
    return {
      exitCode,
      body: postedBody,
      stdout: client.stdout.getFullOutput(),
      stderr: client.stderr.getFullOutput(),
    };
  }

  const twoFilters = ['httpStatus >= 500', 'route:"/api"'];

  it('ANDs repeated --query expressions together', async () => {
    const result = await run(
      '--query',
      twoFilters[0],
      '--query',
      twoFilters[1]
    );

    expect(result.exitCode).toBe(0);
    expect(result.body).toMatchObject({
      filter: '(httpStatus >= 500) AND (route:"/api")',
    });
    expect(result.stderr).not.toContain('deprecated');
  });

  it.each([
    ['--filter', ['--filter', twoFilters[0], '--filter', twoFilters[1]]],
    ['-f', ['-f', twoFilters[0], '-f', twoFilters[1]]],
    ['-f', ['-f', twoFilters[0], '--filter', twoFilters[1]]],
  ])('still accepts %s, with one warning that names --query', async (typed, oldArgs) => {
    const now = await run('--query', twoFilters[0], '--query', twoFilters[1]);
    const before = await run(...oldArgs);

    expect(before.exitCode).toBe(now.exitCode);
    expect(before.body).toEqual(now.body);
    expect(before.stdout).toBe(now.stdout);
    expect(before.stderr.match(/deprecated/g)).toHaveLength(1);
    expect(before.stderr).toContain(`! ${typed} is deprecated. Use --query.\n`);
  });

  it('puts the warning in the JSON result with --json', async () => {
    const now = await run('--query', twoFilters[0], '--json');
    const before = await run('--filter', twoFilters[0], '--json');

    expect(before.exitCode).toBe(0);
    expectDeprecationInJson(
      before.stdout,
      now.stdout,
      '--filter is deprecated. Use --query.'
    );
    expect(before.stderr).not.toContain('deprecated');
  });

  it.each([
    [['--query', 'a:1', '--filter', 'b:2'], "Can't use --query with --filter."],
    [['--query', 'a:1', '-f', 'b:2'], "Can't use --query with -f."],
  ])('rejects %j before any query', async (args, message) => {
    const result = await run(...args);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(message);
    expect(result.body).toBeUndefined();
  });
});
