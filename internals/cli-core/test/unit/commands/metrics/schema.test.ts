import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import output from '../../../../src/output-manager';
import schema from '../../../../src/commands/metrics/schema';
import { MetricsTelemetryClient } from '../../../../src/util/telemetry/commands/metrics';
import getScope from '../../../../src/util/get-scope';
import getProjectByNameOrId from '../../../../src/util/projects/get-project-by-id-or-name';
import { APIError, ProjectNotFound } from '../../../../src/util/errors-ts';

vi.mock('../../../../src/util/get-scope');
vi.mock('../../../../src/util/projects/get-project-by-id-or-name');
const mockedGetScope = vi.mocked(getScope);
const mockedGetProjectByNameOrId = vi.mocked(getProjectByNameOrId);
type ScopeResult = Awaited<ReturnType<typeof getScope>>;
type ProjectLookupResult = Awaited<ReturnType<typeof getProjectByNameOrId>>;

class MockTelemetry extends MetricsTelemetryClient {
  constructor() {
    super({ opts: { store: client.telemetryEventStore } });
  }
}

describe('metrics schema', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.reset();
    mockedGetScope.mockResolvedValue({
      contextName: 'my-team',
      team: { id: 'team_dummy', slug: 'my-team' },
      user: { id: 'user_dummy' },
    } as ScopeResult);
  });

  it('lists system and custom metrics from v1', async () => {
    client.scenario.get('/metrics/v1', (req, res) => {
      expect(req.query).toEqual({
        kind: 'all',
        limit: '250',
        teamId: 'team_dummy',
      });
      res.json({
        metrics: [
          {
            id: 'vercel.request.count',
            description: 'Request Count',
            dimensions: ['route'],
            unit: 'count',
            aggregations: ['count', 'unique'],
          },
          {
            id: 'checkout.duration',
            description: 'Checkout duration',
            dimensions: ['source'],
            unit: 'milliseconds',
            aggregations: ['count', 'sum', 'avg'],
          },
        ],
        pagination: { hasMore: false, nextCursor: null },
      });
    });
    client.setArgv('metrics', 'schema', '--format=json');

    const exitCode = await schema(client, new MockTelemetry());

    expect(exitCode).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual([
      {
        id: 'checkout.duration',
        description: 'Checkout duration',
      },
      {
        id: 'vercel.request.count',
        description: 'Request Count',
      },
    ]);
  });

  it('surfaces v1 catalog rate limits without retrying', async () => {
    let requestCount = 0;
    client.scenario.get('/metrics/v1', (_req, res) => {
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
    client.setArgv('metrics', 'schema', '--format=json');

    const exitCode = await schema(client, new MockTelemetry());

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
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('reads system metric details from v1', async () => {
    client.scenario.get('/metrics/v1', (req, res) => {
      expect(req.query).toEqual({
        kind: 'system',
        limit: '250',
        search: 'vercel.request.count',
        teamId: 'team_dummy',
      });
      res.json({
        metrics: [
          {
            id: 'vercel.request.count',
            description: 'Request Count',
            dimensions: ['route'],
            unit: 'count',
            aggregations: ['count', 'unique'],
          },
        ],
        pagination: { hasMore: false, nextCursor: null },
      });
    });
    client.setArgv(
      'metrics',
      'schema',
      'vercel.request.count',
      '--format=json'
    );

    const exitCode = await schema(client, new MockTelemetry());

    expect(exitCode).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual([
      {
        id: 'vercel.request.count',
        description: 'Request Count',
        dimensions: ['route'],
        unit: 'count',
        aggregations: ['count', 'unique'],
      },
    ]);
  });

  it('follows metric catalog pagination', async () => {
    client.scenario.get('/metrics/v1', (req, res) => {
      if (req.query.cursor === 'next_page') {
        expect(req.query).toEqual({
          kind: 'all',
          limit: '250',
          cursor: 'next_page',
          teamId: 'team_dummy',
        });
        res.json({
          metrics: [
            {
              id: 'checkout.revenue',
              description: 'Checkout revenue',
              dimensions: ['source'],
              unit: 'count',
              aggregations: ['count', 'sum'],
            },
          ],
          pagination: { hasMore: false, nextCursor: null },
        });
        return;
      }

      res.json({
        metrics: [
          {
            id: 'checkout.duration',
            description: 'Checkout duration',
            dimensions: ['source'],
            unit: 'count',
            aggregations: ['count', 'unique'],
          },
        ],
        pagination: { hasMore: true, nextCursor: 'next_page' },
      });
    });
    client.setArgv('metrics', 'schema');

    const exitCode = await schema(client, new MockTelemetry());

    expect(exitCode).toBe(0);
    const output = client.stderr.getFullOutput();
    expect(output).toContain('2 Metrics found');
    expect(output).toContain('checkout.duration');
    expect(output).toContain('checkout.revenue');
  });

  it('reports an unknown metric prefix', async () => {
    client.scenario.get('/metrics/v1', (_req, res) => {
      res.json({
        metrics: [],
        pagination: { hasMore: false, nextCursor: null },
      });
    });
    client.setArgv('metrics', 'schema', 'checkout.unknown');

    const exitCode = await schema(client, new MockTelemetry());

    expect(exitCode).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      'No metrics match "checkout.unknown". Run `vercel metrics schema` to see available metrics.'
    );
  });

  it('reports an unknown metric prefix as JSON', async () => {
    client.scenario.get('/metrics/v1', (_req, res) => {
      res.json({
        metrics: [],
        pagination: { hasMore: false, nextCursor: null },
      });
    });
    client.setArgv('metrics', 'schema', 'checkout.unknown', '--format=json');

    const exitCode = await schema(client, new MockTelemetry());

    expect(exitCode).toBe(1);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      error: {
        code: 'METRIC_NOT_FOUND',
        message:
          'No metrics match "checkout.unknown". Run `vercel metrics schema` to see available metrics.',
      },
    });
  });

  it('shows prefix detail with a positional metric', async () => {
    client.scenario.get('/metrics/v1', (req, res) => {
      expect(req.query).toEqual({
        kind: 'system',
        limit: '250',
        search: 'vercel.request',
        teamId: 'team_dummy',
      });
      res.json({
        metrics: [
          {
            id: 'vercel.request.count',
            description: 'Count',
            dimensions: ['route', 'httpStatus'],
            unit: 'count',
            aggregations: ['count', 'sum'],
          },
          {
            id: 'vercel.request.route_cpu_duration_ms',
            description: 'Request Duration',
            dimensions: ['route', 'httpStatus', 'cacheResult'],
            unit: 'milliseconds',
            aggregations: ['avg', 'p95'],
          },
        ],
        pagination: { hasMore: false, nextCursor: null },
      });
    });
    client.setArgv('metrics', 'schema', 'vercel.request');

    const exitCode = await schema(client, new MockTelemetry());

    expect(exitCode).toBe(0);
    const output = client.stderr.getFullOutput();
    expect(output).toContain('Shared dimensions:');
    expect(output).toContain('route, httpStatus');
    expect(output).toContain('Metric');
    expect(output).toContain('Description');
    expect(output).toContain('Unit');
    expect(output).toContain('Aggregations');
    expect(output).toContain('Dimensions');
    expect(output).toContain('vercel.request.count');
    expect(output).toContain('Count');
    expect(output).toContain('count, sum');
    expect(output).toContain('vercel.request.route_cpu_duration_ms');
    expect(output).toContain('Request Duration');
    expect(output).toContain('milliseconds');
    expect(output).toContain('avg, p95');
    expect(output).not.toContain('(default)');
    expect(output).toContain('+cacheResult');
    expect(output).toContain('—');
  });

  it('reads custom metric dimensions from the v1 catalog', async () => {
    client.scenario.get('/metrics/v1', (req, res) => {
      expect(req.query).toEqual({
        kind: 'custom',
        limit: '250',
        search: 'checkout.duration',
        teamId: 'team_dummy',
      });
      res.json({
        metrics: [
          {
            id: 'checkout.duration',
            description: 'Checkout duration',
            dimensions: ['source', 'functionRegion', 'event', 'operation'],
            unit: 'milliseconds',
            aggregations: ['count', 'sum', 'avg', 'p95'],
          },
        ],
        pagination: { hasMore: false, nextCursor: null },
      });
    });
    client.setArgv('metrics', 'schema', 'checkout.duration');

    const exitCode = await schema(client, new MockTelemetry());

    expect(exitCode).toBe(0);
    const output = client.stderr.getFullOutput();
    expect(output).toContain('checkout.duration');
    expect(output).toContain('Checkout duration');
    expect(output).toContain('count, sum, avg, p95');
    expect(output).toContain('Dimensions:');
    expect(output).toContain('source, functionRegion, event, operation');
  });

  it('returns custom metric dimensions as JSON', async () => {
    client.scenario.get('/metrics/v1', (_req, res) => {
      res.json({
        metrics: [
          {
            id: 'checkout.duration',
            description: 'Checkout duration',
            dimensions: ['source', "customer's-region", 'event'],
            unit: 'milliseconds',
            aggregations: ['sum', 'avg'],
          },
        ],
        pagination: { hasMore: false, nextCursor: null },
      });
    });
    client.setArgv('metrics', 'schema', 'checkout.duration', '--format=json');

    const exitCode = await schema(client, new MockTelemetry());

    expect(exitCode).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual([
      {
        id: 'checkout.duration',
        description: 'Checkout duration',
        dimensions: ['source', "customer's-region", 'event'],
        unit: 'milliseconds',
        aggregations: ['sum', 'avg'],
      },
    ]);
  });

  it('omits the dimensions column when no metric has extra dimensions', async () => {
    client.scenario.get('/metrics/v1', (_req, res) => {
      res.json({
        metrics: [
          {
            id: 'vercel.request.count',
            description: 'Count',
            dimensions: ['route', 'httpStatus'],
            unit: 'count',
            aggregations: ['count', 'sum'],
          },
          {
            id: 'vercel.request.route_cpu_duration_ms',
            description: 'Request Duration',
            dimensions: ['route', 'httpStatus'],
            unit: 'milliseconds',
            aggregations: ['avg', 'p95'],
          },
        ],
        pagination: { hasMore: false, nextCursor: null },
      });
    });
    client.setArgv('metrics', 'schema', 'vercel.request');

    const exitCode = await schema(client, new MockTelemetry());

    expect(exitCode).toBe(0);
    const output = client.stderr.getFullOutput();
    expect(output).toContain('Shared dimensions:');
    expect(output).toContain('route, httpStatus');
    expect(output).toContain('Metric');
    expect(output).toContain('Description');
    expect(output).toContain('Unit');
    expect(output).toContain('Aggregations');
    expect(output).not.toContain('Dimensions');
    expect(output).toContain('Count');
    expect(output).toContain('Request Duration');
    expect(output).toContain('count');
    expect(output).toContain('milliseconds');
    expect(output).not.toContain('—');
  });

  describe('telemetry', () => {
    it('should track metric argument', async () => {
      client.scenario.get('/metrics/v1', (_req, res) => {
        res.json({
          metrics: [
            {
              id: 'vercel.request.count',
              description: 'Count',
              dimensions: ['route'],
              unit: 'count',
              aggregations: ['count'],
            },
          ],
          pagination: { hasMore: false, nextCursor: null },
        });
      });
      client.setArgv('metrics', 'schema', 'vercel.request.count');

      await schema(client, new MockTelemetry());

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:metric-id', value: 'vercel.request.count' },
      ]);
    });

    it('should track format option', async () => {
      client.scenario.get('/metrics/v1', (_req, res) => {
        res.json({
          metrics: [],
          pagination: { hasMore: false, nextCursor: null },
        });
      });
      client.setArgv('metrics', 'schema', '--format=json');

      await schema(client, new MockTelemetry());

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'option:format', value: 'json' },
      ]);
    });

    it('should track redacted project option', async () => {
      mockedGetProjectByNameOrId.mockResolvedValue({
        id: 'prj_my_app',
        name: 'my-app',
        accountId: 'team_dummy',
      } as ProjectLookupResult);
      client.scenario.get('/metrics/v1', (_req, res) => {
        res.json({
          metrics: [],
          pagination: { hasMore: false, nextCursor: null },
        });
      });
      client.setArgv('metrics', 'schema', '--project', 'my-app');

      await schema(client, new MockTelemetry());

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'option:project', value: '[REDACTED]' },
      ]);
    });
  });

  describe('--project', () => {
    it('filters listed metrics by project name', async () => {
      mockedGetProjectByNameOrId.mockResolvedValue({
        id: 'prj_my_app',
        name: 'my-app',
        accountId: 'team_dummy',
      } as ProjectLookupResult);
      client.scenario.get('/metrics/v1', (req, res) => {
        expect(req.query).toEqual({
          kind: 'all',
          limit: '250',
          projectId: 'prj_my_app',
          teamId: 'team_dummy',
        });
        res.json({
          metrics: [
            {
              id: 'checkout.duration',
              description: 'Checkout duration',
              dimensions: ['source'],
              unit: 'milliseconds',
              aggregations: ['count', 'sum', 'avg'],
            },
          ],
          pagination: { hasMore: false, nextCursor: null },
        });
      });
      client.setArgv('metrics', 'schema', '--project', 'my-app', '--json');

      const exitCode = await schema(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(mockedGetProjectByNameOrId).toHaveBeenCalledWith(
        client,
        'my-app',
        'team_dummy',
        undefined,
        { redactUrl: true }
      );
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual([
        {
          id: 'checkout.duration',
          description: 'Checkout duration',
        },
      ]);
    });

    it('filters custom metric details with -p shorthand', async () => {
      mockedGetProjectByNameOrId.mockResolvedValue({
        id: 'prj_my_app',
        name: 'my-app',
        accountId: 'team_dummy',
      } as ProjectLookupResult);
      client.scenario.get('/metrics/v1', (req, res) => {
        expect(req.query).toEqual({
          kind: 'custom',
          limit: '250',
          projectId: 'prj_my_app',
          search: 'checkout.duration',
          teamId: 'team_dummy',
        });
        res.json({
          metrics: [
            {
              id: 'checkout.duration',
              description: 'Checkout duration',
              dimensions: ['source', 'region'],
              unit: 'milliseconds',
              aggregations: ['count', 'sum', 'avg'],
            },
          ],
          pagination: { hasMore: false, nextCursor: null },
        });
      });
      client.setArgv(
        'metrics',
        'schema',
        'checkout.duration',
        '-p',
        'prj_my_app',
        '--json'
      );

      const exitCode = await schema(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      expect(mockedGetProjectByNameOrId).toHaveBeenCalledWith(
        client,
        'prj_my_app',
        'team_dummy',
        undefined,
        { redactUrl: true }
      );
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual([
        {
          id: 'checkout.duration',
          description: 'Checkout duration',
          dimensions: ['source', 'region'],
          unit: 'milliseconds',
          aggregations: ['count', 'sum', 'avg'],
        },
      ]);
    });

    it('preserves projectId across paginated catalog requests', async () => {
      mockedGetProjectByNameOrId.mockResolvedValue({
        id: 'prj_my_app',
        name: 'my-app',
        accountId: 'team_dummy',
      } as ProjectLookupResult);
      client.scenario.get('/metrics/v1', (req, res) => {
        if (req.query.cursor === 'next_page') {
          expect(req.query).toEqual({
            kind: 'all',
            limit: '250',
            projectId: 'prj_my_app',
            cursor: 'next_page',
            teamId: 'team_dummy',
          });
          res.json({
            metrics: [
              {
                id: 'checkout.revenue',
                description: 'Checkout revenue',
                dimensions: ['source'],
                unit: 'count',
                aggregations: ['count', 'sum'],
              },
            ],
            pagination: { hasMore: false, nextCursor: null },
          });
          return;
        }

        expect(req.query).toEqual({
          kind: 'all',
          limit: '250',
          projectId: 'prj_my_app',
          teamId: 'team_dummy',
        });
        res.json({
          metrics: [
            {
              id: 'checkout.duration',
              description: 'Checkout duration',
              dimensions: ['source'],
              unit: 'count',
              aggregations: ['count'],
            },
          ],
          pagination: { hasMore: true, nextCursor: 'next_page' },
        });
      });
      client.setArgv('metrics', 'schema', '--project=my-app');

      const exitCode = await schema(client, new MockTelemetry());

      expect(exitCode).toBe(0);
      const output = client.stderr.getFullOutput();
      expect(output).toContain('2 Metrics found');
      expect(output).toContain('checkout.duration');
      expect(output).toContain('checkout.revenue');
    });

    it('reports project not found in human mode', async () => {
      mockedGetProjectByNameOrId.mockResolvedValue(
        new ProjectNotFound('missing-app')
      );
      client.setArgv('metrics', 'schema', '--project', 'missing-app');

      const exitCode = await schema(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'Project "missing-app" was not found in team "my-team".'
      );
    });

    it('reports project not found as JSON', async () => {
      mockedGetProjectByNameOrId.mockResolvedValue(
        new ProjectNotFound('missing-app')
      );
      client.setArgv('metrics', 'schema', '--project', 'missing-app', '--json');

      const exitCode = await schema(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toBe('');
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        error: {
          code: 'PROJECT_NOT_FOUND',
          message: 'Project "missing-app" was not found in team "my-team".',
        },
      });
    });

    it('handles API errors during project lookup', async () => {
      mockedGetProjectByNameOrId.mockRejectedValue(
        new APIError(
          'Not allowed to read project',
          {
            status: 403,
            headers: new Headers(),
          } as Response,
          {
            code: 'forbidden',
            message: 'Not allowed to read project',
          }
        )
      );
      client.setArgv('metrics', 'schema', '--project', 'secret-app', '--json');

      const exitCode = await schema(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        error: {
          code: 'FORBIDDEN',
          message: 'Not allowed to read project',
        },
      });
    });

    it('rejects empty --project values before making API calls', async () => {
      client.setArgv('metrics', 'schema', '--project', '   ', '--json');

      const exitCode = await schema(client, new MockTelemetry());

      expect(exitCode).toBe(2);
      expect(mockedGetScope).not.toHaveBeenCalled();
      expect(mockedGetProjectByNameOrId).not.toHaveBeenCalled();
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        error: {
          code: 'INVALID_ARGUMENTS',
          message: 'Invalid --project value. Provide a project name or ID.',
        },
      });
    });

    it('names the project when no custom metrics match for it', async () => {
      mockedGetProjectByNameOrId.mockResolvedValue({
        id: 'prj_my_app',
        name: 'my-app',
        accountId: 'team_dummy',
      } as ProjectLookupResult);
      client.scenario.get('/metrics/v1', (_req, res) => {
        res.json({
          metrics: [],
          pagination: { hasMore: false, nextCursor: null },
        });
      });
      client.setArgv(
        'metrics',
        'schema',
        'checkout.unknown',
        '--project',
        'my-app',
        '--json'
      );

      const exitCode = await schema(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        error: {
          code: 'METRIC_NOT_FOUND',
          message:
            'No metrics match "checkout.unknown" for project "my-app". Run `vercel metrics schema` to see available metrics.',
        },
      });
    });

    it('does not scope the not-found message to a project for system metrics', async () => {
      mockedGetProjectByNameOrId.mockResolvedValue({
        id: 'prj_my_app',
        name: 'my-app',
        accountId: 'team_dummy',
      } as ProjectLookupResult);
      client.scenario.get('/metrics/v1', (_req, res) => {
        res.json({
          metrics: [],
          pagination: { hasMore: false, nextCursor: null },
        });
      });
      client.setArgv(
        'metrics',
        'schema',
        'vercel.unknown.metric',
        '--project',
        'my-app',
        '--json'
      );

      const exitCode = await schema(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        error: {
          code: 'METRIC_NOT_FOUND',
          message:
            'No metrics match "vercel.unknown.metric". Run `vercel metrics schema` to see available metrics.',
        },
      });
    });

    it('reports a project-scoped permission error when the catalog returns 403 for a project', async () => {
      mockedGetProjectByNameOrId.mockResolvedValue({
        id: 'prj_my_app',
        name: 'my-app',
        accountId: 'team_dummy',
      } as ProjectLookupResult);
      client.scenario.get('/metrics/v1', (_req, res) => {
        res.status(403).json({
          error: {
            code: 'forbidden',
            message: 'Forbidden',
          },
        });
      });
      client.setArgv('metrics', 'schema', '--project', 'my-app', '--json');

      const exitCode = await schema(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed).toMatchObject({
        error: {
          code: 'FORBIDDEN',
          message:
            'You do not have permission to read custom metrics for project "my-app".',
        },
      });
      expect(parsed.error.message).not.toContain('vercel login');
      expect(parsed.error.message).not.toContain('vercel switch');
    });

    it('reports an authorization error when the catalog returns 403 without a project', async () => {
      client.scenario.get('/metrics/v1', (_req, res) => {
        res.status(403).json({
          error: {
            code: 'forbidden',
            message: 'Forbidden',
          },
        });
      });
      client.setArgv('metrics', 'schema', '--json');

      const exitCode = await schema(client, new MockTelemetry());

      expect(exitCode).toBe(1);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        error: {
          code: 'SCHEMA_UNAUTHORIZED',
          message:
            'The metrics schema API request was not authorized. Run `vercel login` to authenticate and `vercel switch` to select a team, then try again.',
        },
      });
    });

    it('redacts project identifiers from --debug HTTP logs', async () => {
      const actualGetProject = await vi.importActual<
        typeof import('../../../../src/util/projects/get-project-by-id-or-name')
      >('../../../../src/util/projects/get-project-by-id-or-name');
      mockedGetProjectByNameOrId.mockImplementationOnce(
        actualGetProject.default
      );
      client.scenario.get('/v9/projects/secret-app', (_req, res) => {
        res.json({
          id: 'prj_secret_app',
          name: 'secret-app',
          accountId: 'team_dummy',
        });
      });
      client.scenario.get('/metrics/v1', (req, res) => {
        expect(req.query).toEqual({
          kind: 'all',
          limit: '250',
          projectId: 'prj_secret_app',
          teamId: 'team_dummy',
        });
        res.json({
          metrics: [],
          pagination: { hasMore: false, nextCursor: null },
        });
      });
      const fetchSpy = vi.spyOn(client, 'fetch');
      client.setArgv('metrics', 'schema', '--project', 'secret-app', '--json');
      output.initialize({ debug: true });

      try {
        const exitCode = await schema(client, new MockTelemetry());
        expect(exitCode).toBe(0);
        expect(fetchSpy).toHaveBeenCalledWith(
          '/v9/projects/secret-app',
          expect.objectContaining({ redactUrl: true })
        );
        expect(fetchSpy).toHaveBeenCalledWith(
          expect.stringContaining('/metrics/v1?'),
          expect.objectContaining({ redactQuery: true })
        );
        const debugOutput = client.stderr.getFullOutput();
        expect(debugOutput).toContain('<redacted>');
        expect(debugOutput).toContain('/metrics/v1');
        expect(debugOutput).not.toContain('secret-app');
        expect(debugOutput).not.toContain('prj_secret_app');
      } finally {
        fetchSpy.mockRestore();
        output.initialize({ debug: false });
      }
    });
  });
});
