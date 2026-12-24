import stripAnsi from 'strip-ansi';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import metrics from '../../../../src/commands/metrics';

const { mockQuery, mockSchema } = vi.hoisted(() => ({
  mockQuery: vi.fn().mockResolvedValue(0),
  mockSchema: vi.fn().mockResolvedValue(0),
}));

vi.mock('../../../../src/commands/metrics/query', () => ({
  default: mockQuery,
}));

vi.mock('../../../../src/commands/metrics/schema', () => ({
  default: mockSchema,
}));

describe('metrics', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.reset();
  });

  describe('--help', () => {
    it('should show KQL support', async () => {
      client.setArgv('metrics', '--help');

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      const output = stripAnsi(client.stderr.getFullOutput());
      // Shows schema subcommand
      expect(output).toContain('schema');
      // Shows positional metric examples
      expect(output).toContain('metrics vercel.function_invocation.count');
      // Shows the environment filter, and hides the deprecated --prod
      expect(output).toContain('-e, --environment <ENVIRONMENT>');
      expect(output).not.toContain('--prod');
      expect(output).toContain('KQL filter expression');
      expect(output).toContain(
        '--query "httpStatus >= 500" --group-by errorCode'
      );
      expect(output).toContain('Order grouped results by value or count');
      // Wider option names can move the wrap point, so compare one line of text.
      expect(output.replace(/\s+/g, ' ')).toContain(
        'count, or value when count is unsupported'
      );
      expect(output).toContain(
        'vercel metrics vercel.ai_gateway.request.cost --aggregation sum --group-by aiProvider --since 7d'
      );
      expect(output).toContain(
        'vercel metrics vercel.analytics.page_view.count --since 7d --granularity 1d'
      );
      expect(output).toContain(
        'vercel metrics vercel.analytics.page_view.count --aggregation unique/visitorId --group-by country --since 1d --granularity 1h --limit 5'
      );
      expect(output).toContain(
        'vercel metrics vercel.analytics.page_view.count --aggregation singleton/visitorId --since 7d --granularity 1d'
      );
      expect(output).not.toContain('vercel.ai_gateway_request.cost');
      expect(output).not.toContain('vercel.analytics_pageview.count');
      expect(output).not.toContain('OData');
      expect(output).not.toContain('--bucket-timezone Europe/Paris');
      expect(output).not.toContain('2026-05-28');
    });

    it('should track telemetry for help', async () => {
      client.setArgv('metrics', '--help');

      await metrics(client);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'flag:help', value: 'metrics' },
      ]);
    });

    it('should show --project option in schema help', async () => {
      client.setArgv('metrics', 'schema', '--help');

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      const output = stripAnsi(client.stderr.getFullOutput());
      expect(output).toContain('-p, --project <NAME_OR_ID>');
      expect(output.replace(/\s+/g, ' ')).toContain(
        'Filter custom metrics and their dimensions by project name or ID (default: all team projects)'
      );
      expect(output).toContain('vercel metrics schema --project my-app');
    });
  });

  describe('subcommand routing', () => {
    it('should route to schema subcommand', async () => {
      client.setArgv('metrics', 'schema');

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      expect(mockSchema).toHaveBeenCalledWith(
        client,
        expect.objectContaining({
          trackCliSubcommandSchema: expect.any(Function),
        })
      );
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it.each([
      ['before', ['metrics', '--project', 'my-app', 'schema']],
      ['after', ['metrics', 'schema', '--project', 'my-app']],
    ])('should route to schema subcommand with --project %s schema', async (_position, argv) => {
      client.setArgv(...argv);

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      expect(mockSchema).toHaveBeenCalledOnce();
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('should route to query as default subcommand', async () => {
      client.setArgv('metrics', 'vercel.request.count');

      const exitCode = await metrics(client);

      expect(exitCode).toBe(0);
      expect(mockQuery).toHaveBeenCalledWith(
        client,
        expect.objectContaining({
          trackCliSubcommandSchema: expect.any(Function),
        })
      );
      expect(mockSchema).not.toHaveBeenCalled();
    });

    it('should track schema subcommand telemetry', async () => {
      client.setArgv('metrics', 'schema');

      await metrics(client);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:schema', value: 'schema' },
      ]);
    });
  });

  it('shows help when no metric is provided for query', async () => {
    client.setArgv('metrics');

    const exitCode = await metrics(client);

    expect(exitCode).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'metrics vercel.function_invocation.count'
    );
  });
});
