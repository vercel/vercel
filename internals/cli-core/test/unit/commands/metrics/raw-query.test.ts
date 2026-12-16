import stripAnsi from 'strip-ansi';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import metrics from '../../../../src/commands/metrics';
import * as linkModule from '../../../../src/util/projects/link';
import getScope from '../../../../src/util/get-scope';
import getProjectByNameOrId from '../../../../src/util/projects/get-project-by-id-or-name';

vi.mock('../../../../src/util/projects/link');
vi.mock('../../../../src/util/get-scope');
vi.mock('../../../../src/util/projects/get-project-by-id-or-name');

const mockedGetLinkedProject = vi.mocked(linkModule.getLinkedProject);
const mockedGetScope = vi.mocked(getScope);
const mockedGetProjectByNameOrId = vi.mocked(getProjectByNameOrId);

const errorRateBody = {
  metrics: {
    errors: {
      metric: 'vercel.function_invocation.count',
      aggregation: 'count',
      filter: 'httpStatus >= 500',
    },
    total: { metric: 'vercel.function_invocation.count', aggregation: 'count' },
  },
  formulas: { errorRate: 'errors / total * 100' },
  outputs: ['errorRate'],
  groupBy: ['route'],
  bucketSeconds: 3600,
};

const errorRateResponse = {
  series: [
    {
      timestamp: '2026-07-29T09:00:00.000Z',
      dimensions: { route: '/api/checkout' },
      values: { errorRate: 2.5 },
    },
    {
      timestamp: '2026-07-29T10:00:00.000Z',
      dimensions: { route: '/api/checkout' },
      values: { errorRate: 5 },
    },
  ],
  summary: [
    { dimensions: { route: '/api/checkout' }, values: { errorRate: 3.75 } },
    { dimensions: { route: '/api/cart' }, values: { errorRate: null } },
  ],
  queryId: 'query_raw',
  meta: {
    effectiveTimeRange: {
      start: '2026-07-29T09:00:00.000Z',
      end: '2026-07-29T11:00:00.000Z',
    },
    outputs: {
      errorRate: {
        kind: 'formula',
        dependsOn: ['errors', 'total'],
        source: { id: 'functions-v1', kind: 'raw' },
      },
    },
    sources: [{ id: 'functions-v1' }],
    statistics: {
      elapsedMs: 10,
      databaseElapsedMs: 8,
      rowsRead: 100,
      bytesRead: 2048,
    },
  },
};

let postedBody: Record<string, unknown> | undefined;
let postedQuery: Record<string, unknown> | undefined;

function mockMetricsApi(response: object = errorRateResponse) {
  client.scenario.post('/metrics/v1', (req, res) => {
    postedBody = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    postedQuery = req.query as Record<string, unknown>;
    res.json(response);
  });
}

const sinceUntil = [
  '--since',
  '2026-07-29T09:00:42.123Z',
  '--until',
  '2026-07-29T10:00:42.123Z',
];

describe('metrics --data', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.reset();
    postedBody = undefined;
    postedQuery = undefined;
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
    mockedGetScope.mockResolvedValue({
      contextName: 'my-team',
      team: { id: 'team_dummy', slug: 'my-team' },
      user: { id: 'user_dummy' },
    } as Awaited<ReturnType<typeof getScope>>);
  });

  describe('relative time bounds', () => {
    it.each([
      {
        bucketSeconds: 60,
        start: '2026-07-29T09:50:00.000Z',
        end: '2026-07-29T10:01:00.000Z',
      },
      {
        bucketSeconds: undefined,
        start: '2026-07-29T09:50:42.000Z',
        end: '2026-07-29T10:00:43.000Z',
      },
    ])('queries a second-precision metric with bucketSeconds=$bucketSeconds', async ({
      bucketSeconds,
      start,
      end,
    }) => {
      const now = vi
        .spyOn(Date, 'now')
        .mockReturnValue(new Date('2026-07-29T10:00:42.123Z').getTime());
      try {
        mockMetricsApi({
          summary: [{ dimensions: {}, values: { requests: 125 } }],
          meta: { effectiveTimeRange: { start, end } },
        });
        client.setArgv(
          'metrics',
          '--data',
          JSON.stringify({
            metrics: {
              requests: {
                metric: 'vercel.request.count',
                aggregation: 'count',
              },
            },
            bucketSeconds,
          }),
          '--since',
          '10m',
          '--json'
        );

        expect(await metrics(client)).toBe(0);
        expect(postedBody?.timeRange).toEqual({ start, end });
        const result = JSON.parse(client.stdout.getFullOutput());
        expect(result.meta.effectiveTimeRange).toEqual({ start, end });
        expect(result.summary).toEqual([{ requests: 125 }]);
      } finally {
        now.mockRestore();
      }
    });
  });

  describe('request', () => {
    beforeEach(() => mockMetricsApi());

    it('sends inline JSON with scope and a bucket-aligned time range filled in', async () => {
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify(errorRateBody),
        ...sinceUntil,
        '--json'
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      expect(postedQuery).toMatchObject({ teamId: 'team_dummy' });
      expect(postedBody).toEqual({
        ...errorRateBody,
        scope: { ownerId: 'team_dummy', projectIds: ['prj_metricstest'] },
        timeRange: {
          start: '2026-07-29T09:00:00.000Z',
          end: '2026-07-29T11:00:00.000Z',
        },
      });
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'option:data', value: '[REDACTED]' },
        { key: 'option:since', value: '[REDACTED]' },
        { key: 'option:until', value: '[REDACTED]' },
      ]);
    });

    it('rounds flag bounds outward to whole seconds without bucketSeconds', async () => {
      const { bucketSeconds: _bucketSeconds, ...summaryBody } = errorRateBody;
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify(summaryBody),
        ...sinceUntil,
        '--json'
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      expect(postedBody?.timeRange).toEqual({
        start: '2026-07-29T09:00:42.000Z',
        end: '2026-07-29T10:00:43.000Z',
      });
    });

    it('keeps a scope and time range the query sets', async () => {
      const body = {
        ...errorRateBody,
        scope: { ownerId: 'team_other' },
        timeRange: {
          start: '2026-07-01T00:00:00.000Z',
          end: '2026-07-02T00:00:00.000Z',
        },
      };
      client.setArgv('metrics', '--data', JSON.stringify(body), '--json');

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      expect(postedBody).toEqual(body);
      expect(postedQuery).toMatchObject({ teamId: 'team_other' });
      expect(mockedGetLinkedProject).not.toHaveBeenCalled();
    });

    it('reads the query from stdin with - and scopes it to --project', async () => {
      mockedGetProjectByNameOrId.mockResolvedValue({
        id: 'prj_other',
        name: 'other-app',
        accountId: 'team_dummy',
      } as Awaited<ReturnType<typeof getProjectByNameOrId>>);
      client.stdin.isTTY = false;
      client.stdin.end(JSON.stringify(errorRateBody));
      client.setArgv(
        'metrics',
        '--data',
        '-',
        '--project',
        'other-app',
        '--json'
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      expect(postedBody?.scope).toEqual({
        ownerId: 'team_dummy',
        projectIds: ['prj_other'],
      });
    });

    it('prints flat rows like the metric query, with public metadata', async () => {
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify(errorRateBody),
        ...sinceUntil,
        '--json'
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.query).toEqual(postedBody);
      expect(json.queryId).toBe('query_raw');
      expect(json).not.toHaveProperty('series');
      expect(json.data).toEqual([
        {
          timestamp: '2026-07-29T09:00:00.000Z',
          route: '/api/checkout',
          errorRate: 2.5,
        },
        {
          timestamp: '2026-07-29T10:00:00.000Z',
          route: '/api/checkout',
          errorRate: 5,
        },
      ]);
      expect(json.summary).toEqual([
        { route: '/api/checkout', errorRate: 3.75 },
        { route: '/api/cart', errorRate: null },
      ]);
      expect(json.meta).toEqual({
        effectiveTimeRange: errorRateResponse.meta.effectiveTimeRange,
        outputs: {
          errorRate: { kind: 'formula', dependsOn: ['errors', 'total'] },
        },
      });
      const serialized = client.stdout.getFullOutput();
      expect(serialized).not.toContain('functions-v1');
      expect(serialized).not.toContain('bytesRead');
    });
  });

  describe('effective time range', () => {
    it.each([
      { json: true, empty: false },
      { json: false, empty: false },
      { json: true, empty: true },
      { json: false, empty: true },
    ])('reports the API range with json=$json and empty=$empty', async ({
      json,
      empty,
    }) => {
      const timeRange = {
        start: '2026-07-29T09:30:00Z',
        end: '2026-07-29T10:30:00Z',
      };
      mockMetricsApi({
        ...errorRateResponse,
        ...(empty ? { summary: [], series: [] } : {}),
      });
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify({ ...errorRateBody, timeRange }),
        ...(json ? ['--json'] : [])
      );

      expect(await metrics(client)).toBe(0);
      expect(postedBody?.timeRange).toEqual(timeRange);
      const out = client.stdout.getFullOutput();
      if (json) {
        const result = JSON.parse(out);
        expect(result.query.timeRange).toEqual(timeRange);
        expect(result.meta.effectiveTimeRange).toEqual(
          errorRateResponse.meta.effectiveTimeRange
        );
        expect(result.summary).toHaveLength(empty ? 0 : 2);
        expect(client.stderr.getFullOutput()).toBe('');
      } else {
        expect(stripAnsi(out)).toContain(
          '> Period: 2026-07-29 09:00 to 2026-07-29 11:00 (UTC)'
        );
        if (empty) {
          expect(client.stderr.getFullOutput()).toContain('No data found');
        } else {
          expect(stripAnsi(out)).toMatch(/\/api\/checkout\s+▁█/);
        }
      }
    });

    it('uses requested bounds when an older response omits the effective range', async () => {
      mockMetricsApi({ summary: [], meta: {} });
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify({ ...errorRateBody, bucketSeconds: 1 }),
        '--since',
        '2026-07-29T09:00:05Z',
        '--until',
        '2026-07-29T09:00:10Z'
      );

      expect(await metrics(client)).toBe(0);
      expect(stripAnsi(client.stdout.getFullOutput())).toContain(
        '> Period: 2026-07-29 09:00:05 to 2026-07-29 09:00:10 (UTC)'
      );
    });
  });

  describe('json output', () => {
    it('prints an empty data list and a null query ID for totals without one', async () => {
      mockMetricsApi({
        summary: [
          {
            dimensions: { route: null },
            values: { errorRate: 1.2 },
            isRemainder: true,
          },
        ],
      });
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify({ ...errorRateBody, bucketSeconds: undefined }),
        '--json'
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.data).toEqual([]);
      expect(json.queryId).toBeNull();
      expect(json.meta).toEqual({});
      expect(json.summary).toEqual([
        { route: null, isRemainder: true, errorRate: 1.2 },
      ]);
    });
  });

  describe('text output', () => {
    it('prints the query header, a column per output, and sparklines', async () => {
      mockMetricsApi();
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify(errorRateBody),
        ...sinceUntil
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      const out = stripAnsi(client.stdout.getFullOutput());
      expect(out).toContain(
        '> Metric: errors = vercel.function_invocation.count count, httpStatus >= 500'
      );
      expect(out).toContain(
        '> Metric: total = vercel.function_invocation.count count'
      );
      expect(out).toContain('> Formula: errorRate = errors / total * 100');
      expect(out).toContain(
        '> Period: 2026-07-29 09:00 to 2026-07-29 11:00 (UTC)'
      );
      expect(out).toContain('> Interval: 1h');
      expect(out).toContain('> Project: my-project (my-team)');
      expect(out).toContain('> Groups: 2');
      expect(out).toMatch(/route\s+errorRate/);
      expect(out).toMatch(/\/api\/checkout\s+3\.8/);
      expect(out).toMatch(/\/api\/cart\s+-/);
      expect(out).toContain('sparklines:');
      expect(out).toMatch(/\/api\/checkout\s+▁█/);
      expect(out).not.toContain('Showing totals');
    });

    it('formats each output with its own unit and shows project names', async () => {
      mockMetricsApi({
        summary: [
          {
            dimensions: { projectId: 'prj_web' },
            values: { requests: 12480, cpuP95: 142 },
          },
          {
            dimensions: { projectId: 'prj_api' },
            values: { requests: 914, cpuP95: 1240 },
          },
        ],
        queryId: 'query_units',
        meta: {
          outputs: {
            requests: {
              kind: 'metric',
              metric: 'vercel.request.count',
              aggregation: 'count',
              unit: 'count',
            },
            cpuP95: {
              kind: 'metric',
              metric: 'vercel.request.route_cpu_duration_ms',
              aggregation: 'p95',
              unit: 'milliseconds',
            },
          },
          projects: [
            { id: 'prj_web', name: 'acme-web' },
            { id: 'prj_api', name: 'acme-api' },
          ],
        },
      });
      client.setArgv(
        'metrics',
        '--all',
        '--since',
        '1h',
        '--data',
        JSON.stringify({
          metrics: {
            requests: { metric: 'vercel.request.count', aggregation: 'count' },
            cpuP95: {
              metric: 'vercel.request.route_cpu_duration_ms',
              aggregation: 'p95',
            },
          },
          groupBy: ['projectId'],
        })
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      const out = stripAnsi(client.stdout.getFullOutput());
      expect(out).toContain('> Team: my-team (all projects)');
      expect(out).not.toContain('> Interval:');
      expect(out).toMatch(/projectId\s+requests\s+cpuP95/);
      expect(out).toMatch(/acme-web\s+12,480\s+142ms/);
      expect(out).toMatch(/acme-api\s+914\s+1\.24s/);
      expect(out).not.toContain('sparklines:');
    });

    it.each<[string, number, RegExp]>([
      ['count', 2.5, /\/api\s+2\.5%/],
      ['sum', 40, /\/api\s+40%/],
    ])('formats a normalized %s as a percentage', async (aggregation, value, expected) => {
      mockMetricsApi({
        summary: [{ dimensions: { route: '/api' }, values: { share: value } }],
        queryId: 'query_share',
        meta: {
          outputs: {
            share: {
              kind: 'metric',
              metric: 'vercel.request.count',
              aggregation,
              normalize: 'percent',
              unit: 'percent',
            },
          },
        },
      });
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify({
          metrics: {
            share: {
              metric: 'vercel.request.count',
              aggregation,
              normalize: 'percent',
            },
          },
          groupBy: ['route'],
        })
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      const out = stripAnsi(client.stdout.getFullOutput());
      expect(out).toMatch(/route\s+share/);
      expect(out).toMatch(expected);
    });

    it('formats per-second and normalized metrics when the API omits their meta', async () => {
      mockMetricsApi({
        summary: [
          { dimensions: { route: '/api' }, values: { rate: 3, share: 2.5 } },
        ],
        queryId: 'query_no_meta',
      });
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify({
          metrics: {
            rate: {
              metric: 'vercel.request.count',
              aggregation: 'count',
              per: 'second',
            },
            share: {
              metric: 'vercel.request.count',
              aggregation: 'count',
              normalize: 'percent',
            },
          },
          groupBy: ['route'],
        })
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      const out = stripAnsi(client.stdout.getFullOutput());
      expect(out).toMatch(/route\s+rate\s+share/);
      expect(out).toMatch(/\/api\s+3\/s\s+2\.5%/);
    });

    it('shows the API unit of a per-second metric and names per and normalize in the header', async () => {
      mockMetricsApi({
        summary: [
          {
            dimensions: { route: '/api' },
            values: { rate: 1483.13, share: 72.08 },
          },
        ],
        queryId: 'query_rate_meta',
        meta: {
          outputs: {
            rate: {
              kind: 'metric',
              metric: 'vercel.request.count',
              aggregation: 'count',
              unit: 'count/second',
              per: 'second',
            },
            share: {
              kind: 'metric',
              metric: 'vercel.request.count',
              aggregation: 'count',
              unit: 'percent',
              normalize: 'percent',
            },
          },
        },
      });
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify({
          metrics: {
            rate: {
              metric: 'vercel.request.count',
              aggregation: 'count',
              per: 'second',
            },
            share: {
              metric: 'vercel.request.count',
              aggregation: 'count',
              normalize: 'percent',
            },
          },
          groupBy: ['route'],
        })
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      const out = stripAnsi(client.stdout.getFullOutput());
      expect(out).toContain(
        '> Metric: rate = vercel.request.count count per second'
      );
      expect(out).toContain(
        '> Metric: share = vercel.request.count count as percent'
      );
      expect(out).toMatch(/\/api\s+1\.5K count\/second\s+72\.1%/);
      expect(out).not.toContain('/second/s');
    });

    it('prints unitless formulas with full digits, like counts', async () => {
      mockMetricsApi({
        summary: [
          {
            dimensions: { route: '/api' },
            values: { total: 13980, sum: 14004, half: 6990.5, ratio: 0.042 },
          },
        ],
        queryId: 'query_formulas',
        meta: {
          outputs: {
            total: {
              kind: 'metric',
              metric: 'vercel.function_invocation.count',
              aggregation: 'count',
              unit: 'count',
            },
            sum: { kind: 'formula', dependsOn: ['errors', 'total'] },
            half: { kind: 'formula', dependsOn: ['total'] },
            ratio: { kind: 'formula', dependsOn: ['errors', 'total'] },
          },
        },
      });
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify({
          ...errorRateBody,
          formulas: {
            sum: 'errors + total',
            half: 'total / 2',
            ratio: 'errors / total',
          },
          outputs: ['total', 'sum', 'half', 'ratio'],
          bucketSeconds: undefined,
        })
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      const out = stripAnsi(client.stdout.getFullOutput());
      expect(out).toMatch(/\/api\s+13,980\s+14,004\s+6,990\.5\s+0\.042/);
      expect(out).not.toContain('14K');
    });

    it.each<[number, string]>([
      [30, '30s'],
      [90, '90s'],
      [120, '2m'],
    ])('labels a %ds bucket as %s', async (bucketSeconds, label) => {
      mockMetricsApi();
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify({ ...errorRateBody, bucketSeconds }),
        ...sinceUntil
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      const out = stripAnsi(client.stdout.getFullOutput());
      expect(out).toContain(`> Interval: ${label}\n`);
      expect(out).not.toMatch(/Interval: \d+\.\d+m/);
    });

    it('counts groups without the (other) remainder row', async () => {
      mockMetricsApi({
        summary: [
          { dimensions: { route: '/api/checkout' }, values: { errorRate: 3 } },
          { dimensions: { route: '/api/cart' }, values: { errorRate: 1 } },
          {
            dimensions: { route: null },
            values: { errorRate: 0.5 },
            isRemainder: true,
          },
        ],
        queryId: 'query_remainder',
      });
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify({ ...errorRateBody, bucketSeconds: undefined })
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      const out = stripAnsi(client.stdout.getFullOutput());
      expect(out).toContain('> Groups: 2');
      expect(out).not.toContain('> Groups: 3');
      expect(out).toMatch(/\(other\)\s+0\.5/);
    });

    it('keeps a real (other) group apart from the remainder in sparklines', async () => {
      const hours = ['09', '10', '11'];
      mockMetricsApi({
        series: [
          ...hours.map((hour, index) => ({
            timestamp: `2026-07-29T${hour}:00:00.000Z`,
            dimensions: { route: '(other)' },
            values: { errorRate: index + 1 },
          })),
          ...hours.map((hour, index) => ({
            timestamp: `2026-07-29T${hour}:00:00.000Z`,
            dimensions: { route: null },
            values: { errorRate: 3 - index },
            isRemainder: true,
          })),
        ],
        summary: [
          { dimensions: { route: '(other)' }, values: { errorRate: 6 } },
          {
            dimensions: { route: null },
            values: { errorRate: 5 },
            isRemainder: true,
          },
        ],
        queryId: 'query_other_collision',
      });
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify(errorRateBody),
        '--since',
        '2026-07-29T09:00:00.000Z',
        '--until',
        '2026-07-29T12:00:00.000Z'
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      const out = stripAnsi(client.stdout.getFullOutput());
      expect(out).toContain('> Groups: 1');
      const sparklines = out.slice(out.indexOf('sparklines:'));
      expect(sparklines).toMatch(/\(other\)\s+▁▅█/);
      expect(sparklines).toMatch(/\(other\)\s+█▅▁/);
    });

    it('keeps a real (not set) value apart from a missing one in sparklines', async () => {
      mockMetricsApi({
        series: [
          {
            timestamp: '2026-07-29T09:00:00.000Z',
            dimensions: { route: '(not set)' },
            values: { errorRate: 1 },
          },
          {
            timestamp: '2026-07-29T10:00:00.000Z',
            dimensions: { route: '(not set)' },
            values: { errorRate: 2 },
          },
          {
            timestamp: '2026-07-29T09:00:00.000Z',
            dimensions: { route: null },
            values: { errorRate: 2 },
          },
          {
            timestamp: '2026-07-29T10:00:00.000Z',
            dimensions: { route: null },
            values: { errorRate: 1 },
          },
        ],
        summary: [
          { dimensions: { route: '(not set)' }, values: { errorRate: 3 } },
          { dimensions: { route: null }, values: { errorRate: 3 } },
        ],
        queryId: 'query_not_set_collision',
      });
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify(errorRateBody),
        ...sinceUntil
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      const out = stripAnsi(client.stdout.getFullOutput());
      const sparklines = out.slice(out.indexOf('sparklines:'));
      expect(sparklines).toMatch(/\(not set\)\s+▁█/);
      expect(sparklines).toMatch(/\(not set\)\s+█▁/);
    });

    it('shows remote dimension values and project names on one line, without escape sequences', async () => {
      mockMetricsApi({
        series: [
          {
            timestamp: '2026-07-29T09:00:00.000Z',
            dimensions: { route: '/a\nFAKE ROW\u001b[31m' },
            values: { errorRate: 1 },
          },
          {
            timestamp: '2026-07-29T10:00:00.000Z',
            dimensions: { route: '/a\nFAKE ROW\u001b[31m' },
            values: { errorRate: 2 },
          },
        ],
        summary: [
          {
            dimensions: { route: '/a\nFAKE ROW\u001b[31m' },
            values: { errorRate: 3 },
          },
          { dimensions: { route: '/b\u0007' }, values: { errorRate: 1 } },
        ],
        queryId: 'query_remote_text',
        meta: {
          projects: [
            { id: 'prj_metricstest', name: 'web\u001b]0;pwned\u0007' },
          ],
        },
      });
      mockedGetLinkedProject.mockResolvedValue({
        status: 'linked',
        project: {
          id: 'prj_metricstest',
          name: '',
          accountId: 'team_dummy',
          updatedAt: Date.now(),
          createdAt: Date.now(),
        },
        org: { id: 'team_dummy', slug: 'my-team', type: 'team' },
      });
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify(errorRateBody),
        ...sinceUntil
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      const raw = client.stdout.getFullOutput();
      const out = stripAnsi(raw);
      expect(out).toContain('> Project: web (my-team)\n');
      expect(out).toMatch(/^ +\/a\\nFAKE ROW +3 *$/m);
      expect(out).toMatch(/^ +\/a\\nFAKE ROW +▁█/m);
      expect(out).toMatch(/^ +\/b +1 *$/m);
      expect(out).not.toMatch(/^\s*FAKE ROW/m);
      expect(raw).not.toContain('\u001b[31m');
      expect(raw).not.toContain('\u001b]0;');
      expect(raw).not.toContain('\u0007');
    });

    it('draws one sparkline per output for a time series without groupBy', async () => {
      mockMetricsApi({
        series: [
          {
            timestamp: '2026-07-29T09:00:00.000Z',
            dimensions: {},
            values: { errors: 1, total: 10 },
          },
          {
            timestamp: '2026-07-29T10:00:00.000Z',
            dimensions: {},
            values: { errors: 4, total: 20 },
          },
        ],
        summary: [{ dimensions: {}, values: { errors: 5, total: 30 } }],
        queryId: 'query_ungrouped',
      });
      const { groupBy: _groupBy, ...ungroupedBody } = errorRateBody;
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify({ ...ungroupedBody, outputs: ['errors', 'total'] }),
        ...sinceUntil
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      const out = stripAnsi(client.stdout.getFullOutput());
      expect(out).not.toContain('> Groups:');
      expect(out).toMatch(/errors\s+total/);
      expect(out).toMatch(/^\s+5\s+30\s*$/m);
      expect(out).toContain('sparklines:');
      expect(out).toMatch(/^\s+errors\s+▁█/m);
      expect(out).toMatch(/^\s+total\s+▁█/m);
    });

    it('shows a single project from the query scope by name, with the team slug', async () => {
      mockMetricsApi({
        summary: [{ dimensions: { route: '/api' }, values: { requests: 10 } }],
        queryId: 'query_one_project',
        meta: { projects: [{ id: 'prj_a', name: 'acme-web' }] },
      });
      client.scenario.get('/teams/team_multi', (_req, res) => {
        res.json({ id: 'team_multi', slug: 'acme' });
      });
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify({
          scope: { ownerId: 'team_multi', projectIds: ['prj_a'] },
          timeRange: {
            start: '2026-07-29T09:00:00.000Z',
            end: '2026-07-29T10:00:00.000Z',
          },
          metrics: {
            requests: { metric: 'vercel.request.count', aggregation: 'count' },
          },
          groupBy: ['route'],
        })
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      expect(postedQuery).toMatchObject({ teamId: 'team_multi' });
      expect(mockedGetLinkedProject).not.toHaveBeenCalled();
      const out = stripAnsi(client.stdout.getFullOutput());
      expect(out).toContain('> Project: acme-web (acme)');
      expect(out).not.toContain('> Projects:');
    });

    it('lists the projects of a multi-project scope by name, with the team slug', async () => {
      mockMetricsApi({
        summary: [
          { dimensions: { projectId: 'prj_a' }, values: { requests: 10 } },
          { dimensions: { projectId: 'prj_b' }, values: { requests: 20 } },
        ],
        queryId: 'query_projects',
        meta: { projects: [{ id: 'prj_a', name: 'acme-web' }] },
      });
      client.scenario.get('/teams/team_multi', (_req, res) => {
        res.json({ id: 'team_multi', slug: 'acme' });
      });
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify({
          scope: { ownerId: 'team_multi', projectIds: ['prj_a', 'prj_b'] },
          timeRange: {
            start: '2026-07-29T09:00:00.000Z',
            end: '2026-07-29T10:00:00.000Z',
          },
          metrics: {
            requests: { metric: 'vercel.request.count', aggregation: 'count' },
          },
          groupBy: ['projectId'],
        })
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      const out = stripAnsi(client.stdout.getFullOutput());
      expect(out).toContain('> Projects: acme-web, prj_b (acme)');
      expect(out).not.toContain('all projects');
    });

    it('prints the header on stdout and the empty state on stderr', async () => {
      mockMetricsApi({ summary: [], queryId: 'query_empty', meta: {} });
      client.setArgv('metrics', '--data', JSON.stringify(errorRateBody));

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      expect(stripAnsi(client.stdout.getFullOutput())).toContain(
        '> Formula: errorRate = errors / total * 100'
      );
      expect(client.stdout.getFullOutput()).not.toContain('No data');
      expect(client.stderr.getFullOutput()).toContain(
        'No data found for this period.'
      );
    });
  });

  describe('errors', () => {
    it.each<[Record<string, unknown>, string]>([
      [{ groupBy: ['errorRate'] }, '"errorRate"'],
      [{ groupBy: ['timestamp'] }, '"timestamp"'],
      [
        {
          formulas: { isRemainder: 'errors / total' },
          outputs: ['isRemainder'],
        },
        '"isRemainder"',
      ],
      [{ outputs: undefined, groupBy: ['errors'] }, '"errors"'],
      [{ formulas: { total: 'errors * 2' }, outputs: ['total'] }, '"total"'],
      [{ outputs: ['errorRate', 'errorRate'] }, '"errorRate"'],
    ])('rejects names that would clash in a result row: %j', async (override, name) => {
      mockMetricsApi();
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify({ ...errorRateBody, ...override }),
        '--json'
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(2);
      const { error } = JSON.parse(client.stdout.getFullOutput());
      expect(error.code).toBe('INVALID_ARGUMENTS');
      expect(error.message).toContain(name);
      expect(postedBody).toBeUndefined();
    });

    it('allows a name clash on an alias that outputs leaves out', async () => {
      mockMetricsApi();
      const body = {
        ...errorRateBody,
        metrics: {
          ...errorRateBody.metrics,
          route: errorRateBody.metrics.total,
        },
        formulas: { errorRate: 'errors / route * 100' },
      };
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify(body),
        ...sinceUntil,
        '--json'
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      expect(postedBody).toMatchObject({
        outputs: ['errorRate'],
        groupBy: ['route'],
      });
    });

    it.each([
      [['vercel.request.count'], 'metric argument'],
      [['--group-by', 'route'], '--group-by'],
      [['--query', 'httpStatus >= 500'], '--query'],
      [['--environment', 'production'], '--environment'],
      [['--granularity', '1h'], '--granularity'],
      [['--all', '--project', 'web'], '--all and --project'],
    ])('rejects %j with --data', async (args, message) => {
      mockMetricsApi();
      client.setArgv(
        'metrics',
        ...args,
        '--data',
        JSON.stringify(errorRateBody)
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(2);
      expect(client.stderr.getFullOutput()).toContain(message);
      expect(postedBody).toBeUndefined();
    });

    it.each([
      [['--scope', 'my-team'], '--scope'],
      [['-S', 'my-team'], '--scope'],
      [['--team', 'my-team'], '--team'],
      [['--project', 'web'], '--project'],
      [['--all'], '--all'],
    ])('rejects %j when the query sets scope', async (args, flag) => {
      mockMetricsApi();
      client.setArgv(
        'metrics',
        ...args,
        '--data',
        JSON.stringify({
          ...errorRateBody,
          scope: { ownerId: 'team_other' },
        })
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(2);
      expect(client.stderr.getFullOutput()).toContain(
        `Can't use ${flag} when the query sets "scope".`
      );
      expect(postedBody).toBeUndefined();
    });

    it('lets the query scope win over VERCEL_ORG_ID', async () => {
      mockMetricsApi();
      vi.stubEnv('VERCEL_ORG_ID', 'team_dummy');
      try {
        client.setArgv(
          'metrics',
          '--data',
          JSON.stringify({
            ...errorRateBody,
            scope: { ownerId: 'team_other' },
          }),
          ...sinceUntil,
          '--json'
        );

        const exitCode = await metrics(client);

        expect(exitCode).toBe(0);
        expect(postedQuery).toMatchObject({ teamId: 'team_other' });
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('rejects --since when the query sets timeRange', async () => {
      mockMetricsApi();
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify({
          ...errorRateBody,
          timeRange: { start: 'a', end: 'b' },
        }),
        '--since',
        '1h'
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(2);
      expect(client.stderr.getFullOutput()).toContain(
        'when the query sets "timeRange"'
      );
      expect(postedBody).toBeUndefined();
    });

    it('rejects an @path value and points to stdin', async () => {
      mockMetricsApi();
      client.setArgv('metrics', '--data', '@query.json', '--json');

      const exitCode = await metrics(client);

      expect(exitCode).toBe(2);
      const { error } = JSON.parse(client.stdout.getFullOutput());
      expect(error.code).toBe('INVALID_ARGUMENTS');
      expect(error.message).toContain('--data -');
      expect(postedBody).toBeUndefined();
    });

    it('reports invalid JSON as a JSON error', async () => {
      mockMetricsApi();
      client.setArgv('metrics', '--data', '{not json', '--json');

      const exitCode = await metrics(client);

      expect(exitCode).toBe(2);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json.error.code).toBe('INVALID_ARGUMENTS');
      expect(postedBody).toBeUndefined();
    });

    const issues = [
      { path: 'outputs.0', message: 'Unknown alias "errRate"' },
      { path: 'metrics.a.aggregation', message: 'Unsupported p95' },
      { path: 'metrics.b.metric', message: 'Unknown metric' },
      { path: 'groupBy.0', message: 'Unknown dimension "foo"' },
      { path: 'filter', message: 'Invalid KQL' },
      { path: 'timeRange', message: 'timeRange cannot exceed 7 days' },
    ];

    function mockValidationError() {
      client.scenario.post('/metrics/v1', (_req, res) => {
        res.status(400).json({
          error: {
            code: 'invalid_request',
            message: 'Invalid metrics request',
            issues,
          },
        });
      });
    }

    it('lists every API validation issue in JSON', async () => {
      mockValidationError();
      client.setArgv(
        'metrics',
        '--data',
        JSON.stringify(errorRateBody),
        '--json'
      );

      const exitCode = await metrics(client);

      expect(exitCode).toBe(1);
      const { error } = JSON.parse(client.stdout.getFullOutput());
      expect(error.code).toBe('invalid_request');
      expect(error.issues).toEqual(issues);
    });

    it('shows up to five API validation issues in human output', async () => {
      mockValidationError();
      client.setArgv('metrics', '--data', JSON.stringify(errorRateBody));

      const exitCode = await metrics(client);

      expect(exitCode).toBe(1);
      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toContain('Invalid metrics request');
      expect(stderr).toContain('Unknown alias "errRate"');
      expect(stderr).toContain('Invalid KQL');
      expect(stderr).not.toContain('outputs.0');
      expect(stderr).not.toContain('timeRange cannot exceed 7 days');
      expect(stderr).toContain('and 1 more');
    });
  });

  describe('help', () => {
    it('documents the query fields and a runnable example', async () => {
      client.setArgv('metrics', '--help');

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      const out = stripAnsi(client.stderr.getFullOutput());
      expect(out).toContain('--data <JSON>');
      expect(out).toContain('Query (--data)');
      expect(out).toContain('metrics.<alias>');
      expect(out).toContain('seriesSelection');
      expect(out).toContain('vercel metrics schema <metric>');
      expect(out).toContain(
        'cat query.json | vercel metrics --since 24h --data -'
      );
      expect(out).not.toContain('--body');
      expect(out).not.toContain('With --json, rows have');
      // Query sections sit with the options, before the examples.
      expect(out.indexOf('Query (--data)')).toBeLessThan(
        out.indexOf('Global Options')
      );

      const lines = out.split('\n').map(line => line.trimEnd());
      const start = lines.indexOf('  {');
      const end = lines.indexOf('  }', start);
      const example = JSON.parse(lines.slice(start, end + 1).join('\n'));
      expect(example).toMatchObject({
        formulas: { errorRate: 'errors / total * 100' },
        outputs: ['errorRate'],
        // Without a top-N, a grouped time series on a busy project is too
        // large for the API.
        seriesSelection: {
          limit: 5,
          rankBy: [{ metric: 'total', direction: 'desc' }],
        },
      });
      expect(example).not.toHaveProperty('scope');
      expect(example).not.toHaveProperty('timeRange');
    });

    it('documents unique metrics, scope IDs, and the flags that still apply', async () => {
      client.setArgv('metrics', '--help');

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      const out = stripAnsi(client.stderr.getFullOutput());
      // Descriptions wrap, so compare prose with whitespace collapsed.
      const prose = out.replace(/\s+/g, ' ');
      expect(prose).toContain(
        'Replaces the metric argument and query-shape options; --project, --all, --since, and --until still apply.'
      );
      expect(prose).not.toContain(
        'Replaces the metric argument and query options;'
      );
      expect(prose).toContain(
        'Set "aggregation": "unique" with "dimensions", such as ["visitorId"]. The unique/<DIM> form works only with --aggregation.'
      );
      expect(prose).toContain('{ ownerId, projectIds? } with IDs, not names');

      // The unique example runs as written and names its dimension.
      const exampleLine = out
        .split('\n')
        .find(line => line.includes("--data '{"));
      expect(exampleLine).toContain(
        'vercel metrics --project acme-web --since 7d --data'
      );
      const query = JSON.parse(
        exampleLine!.trimEnd().split("--data '")[1].slice(0, -1)
      );
      expect(query).toMatchObject({
        metrics: {
          views: { aggregation: 'count' },
          visitors: { aggregation: 'unique', dimensions: ['visitorId'] },
        },
        formulas: { viewsPerVisitor: 'views / visitors' },
      });
      expect(query).not.toHaveProperty('scope');
      expect(query).not.toHaveProperty('timeRange');
    });
  });
});
