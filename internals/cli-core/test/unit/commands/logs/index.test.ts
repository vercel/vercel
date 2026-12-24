import { join } from 'path';
import retry from 'async-retry';
import { mkdirp, outputJSON } from 'fs-extra';
import stripAnsi from 'strip-ansi';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { createTeam, useTeams } from '../../../mocks/team';
import {
  defaultProject,
  useProject,
  useUnknownProject,
} from '../../../mocks/project';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import logs from '../../../../src/commands/logs';
import Client, { TEAM_NOT_CHOSEN } from '../../../../src/util/client';
import * as introspectTokenModule from '../../../../src/util/introspect-token';

const NOW = Date.parse('2026-10-07T14:00:00.000Z');
const linkedFixture = join(
  __dirname,
  '../../../fixtures/unit/commands/logs/linked-project'
);

const logsProject = {
  ...defaultProject,
  id: 'prj_logstest',
  name: 'logs-test-project',
  accountId: 'team_dummy',
};

const runtimeEvent = {
  timestamp: '2026-10-07T13:59:00.123Z',
  projectId: 'prj_logstest',
  requestId: 'iad1::abcde-1791381540123-0123456789ab',
  deploymentId: 'dpl_123',
  environment: 'production',
  source: 'serverless',
  service: null,
  level: 'error',
  message: 'Error: boom\n    at handler (index.js:1:1)',
  truncated: false,
};

const requestEvent = {
  timestamp: '2026-10-07T13:58:00.000Z',
  requestId: 'abcde-1791381480000-0123456789ab',
  requestHostname: 'logs-test.vercel.app',
  requestPath: '/api/checkout',
  requestMethod: 'POST',
  httpStatus: 502,
  cacheResult: 'MISS',
};

const invocationEvent = {
  timestamp: '2026-10-07T13:57:00.000Z',
  projectId: 'prj_logstest',
  requestId: 'abcde-1791381480000-0123456789ab',
  invocationId: 'inv_123',
  deploymentId: 'dpl_123',
  environment: 'preview',
  requestHostname: 'logs-test.vercel.app',
  requestPath: '/',
  requestMethod: 'GET',
  httpStatus: 504,
  route: '/',
  pathType: 'background_func',
  errorCode: 'timeout',
  functionDurationMs: 26000,
  functionCpuTimeMs: 1234,
  peakMemoryMb: 180,
};

interface EventsCall {
  query: Request['query'];
  headers: Request['headers'];
  body: Record<string, any>;
}

type PageResponder = (
  call: EventsCall,
  index: number,
  res: Response
) => void | Record<string, unknown>;

function page(
  events: Record<string, unknown>[],
  nextCursor: string | null = null,
  meta: Record<string, unknown> = {}
) {
  return {
    queryId: 'q_1',
    events,
    pagination: { hasMore: nextCursor !== null, nextCursor },
    meta,
  };
}

function useEvents(...responders: Array<PageResponder | object>) {
  const calls: EventsCall[] = [];
  client.scenario.post('/v1/observability/events', (req, res) => {
    const call = { query: req.query, headers: req.headers, body: req.body };
    calls.push(call);
    const index = calls.length - 1;
    const responder = responders[Math.min(index, responders.length - 1)];
    const result =
      typeof responder === 'function'
        ? (responder as PageResponder)(call, index, res)
        : responder;
    if (result && !res.headersSent) {
      res.json(result);
    }
  });
  return calls;
}

function apiError(
  res: Response,
  status: number,
  error: Record<string, unknown>
) {
  res.status(status).json({ error });
}

function stdout() {
  return client.stdout.getFullOutput();
}

function stderr() {
  return client.stderr.getFullOutput();
}

/** Parses stdout as JSON Lines. */
function jsonLines(): Array<Record<string, any>> {
  return stdout()
    .split('\n')
    .filter(line => line.trim() !== '')
    .map(line => JSON.parse(line));
}

function summaryOf(lines: Array<Record<string, any>>) {
  const summaries = lines.filter(line => line.type === 'summary');
  expect(summaries).toHaveLength(1);
  expect(lines[lines.length - 1].type).toBe('summary');
  return summaries[0];
}

/** Parses the single JSON error document on stderr. */
function jsonError(): Record<string, any> {
  const lines = stderr()
    .split('\n')
    .filter(line => line.trim() !== '');
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0]);
}

function decodeToken(token: string): Record<string, any> {
  return JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
}

describe('logs', () => {
  let user: ReturnType<typeof useUser>;

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    user = useUser();
    useTeams('team_dummy');
    useProject(logsProject);
    client.cwd = linkedFixture;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.VERCEL_ORG_ID;
    delete process.env.VERCEL_PROJECT_ID;
  });

  describe('help', () => {
    it('shows generic help with data sources and common filter fields', async () => {
      client.setArgv('logs', '--help');
      expect(await logs(client)).toBe(0);

      const output = stderr();
      expect(output).toContain('Display logs.');
      expect(output).toContain('Data sources');
      expect(output).toContain('Display runtime log entries');
      expect(output).toContain('(default)');
      expect(output).toContain('Display CDN request records');
      expect(output).toContain('Display function invocations');
      expect(output).toContain('Common --query fields');
      expect(output).toContain('runtime (default)');
      expect(output).toContain('requestHostname');
      expect(output).toContain('functionDurationMs');
      expect(output).toContain('Background function executions are excluded.');
      expect(output).toContain('Use function-invocations to display them.');
      expect(output).toContain(
        'Additional public fields supported by the API are accepted.'
      );
      expect(output).toContain('Start time (inclusive)');
      expect(output).toContain('End time (exclusive)');
      expect(output).toContain('[since, until)');
      expect(output).toContain('--query \'requestId:"<request-id>"\'');
      expect(output).toContain('module\\:\\:fn');
      expect(output).not.toContain('--follow');
      expect(output).not.toContain('--search');
      expect(output).not.toContain('--branch');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'flag:help', value: 'logs' },
      ]);
    });

    it('shows runtime help with field types and bare-text syntax', async () => {
      client.setArgv('logs', 'runtime', '--help');
      expect(await logs(client)).toBe(0);

      const output = stderr();
      expect(output).toContain('Display runtime log entries');
      expect(output).toMatch(
        /isSystemLog\s+boolean; example: isSystemLog:false/
      );
      expect(output).toMatch(
        /requestId\s+string; example: requestId:"<request-id>"/
      );
      expect(output).toContain('Search message tokens, ignoring case');
      expect(output).toContain('unexpected token equals unexpected AND token.');
      expect(output).toContain(
        'Search messages with unquoted words; bare "unexpected token" is rejected.'
      );
      expect(output).toContain('module\\:\\:fn');
      expect(output).toContain('module fn');
      expect(output).toContain(
        'Each request caps at 256 log lines / 1 MiB at runtime (independent of hasMore).'
      );
      expect(output).toContain('json AND (parse OR (unexpected AND token)).');
      expect(output).toContain('Quotes work only in field values.');
      expect(output).not.toContain('bare quoted phrase searches');
      expect(output).toContain('Common values:');
      expect(output).toContain(
        'source: function, middleware, ci, edge, daemon'
      );
      expect(output).not.toContain('httpStatus');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'flag:help', value: 'logs:runtime' },
      ]);
    });

    it('shows requests help with numeric comparisons and the exclusion', async () => {
      client.setArgv('logs', 'requests', '--help');
      expect(await logs(client)).toBe(0);

      const output = stderr();
      expect(output).toMatch(/httpStatus\s+number; example: httpStatus >= 500/);
      expect(output).toContain('Compare numeric fields');
      expect(output).toContain('bare-text search is unavailable for requests');
      expect(output).toContain('Quotes work only in field values.');
      expect(output).not.toContain('unexpected token');
      expect(output).toContain(
        'Background function executions are always excluded'
      );
    });
  });

  describe('runtime', () => {
    it('queries the last 30 minutes of runtime logs for the linked project', async () => {
      const calls = useEvents(page([runtimeEvent]));
      client.setArgv('logs');

      expect(await logs(client)).toBe(0);
      expect(calls).toHaveLength(1);
      expect(calls[0].query).toEqual({ teamId: 'team_dummy' });
      expect(calls[0].headers['x-vercel-observability-query-reason']).toBe(
        'cli/logs-runtime'
      );
      expect(calls[0].body).toEqual({
        event: 'vercel.log',
        scope: { ownerId: 'team_dummy', projectIds: ['prj_logstest'] },
        timeRange: {
          start: '2026-10-07T13:30:00.000Z',
          end: '2026-10-07T14:00:00.000Z',
        },
        select: expect.arrayContaining([
          'message',
          'level',
          'attributes',
          'branch',
          'projectId',
        ]),
        order: 'desc',
        limit: 100,
      });
      expect(calls[0].body.select).not.toContain('timestamp');
    });

    it('returns the same query for implicit and explicit runtime', async () => {
      const calls = useEvents(page([]));
      client.setArgv('logs', '--query', 'level:error');
      expect(await logs(client)).toBe(0);
      client.setArgv('logs', 'runtime', '--query', 'level:error');
      expect(await logs(client)).toBe(0);

      expect(calls).toHaveLength(2);
      expect(calls[1].body).toEqual(calls[0].body);
      expect(calls[0].body.filter).toBe('(level:error)');
    });

    it('prints full multiline messages and the producer on stdout', async () => {
      useEvents(
        page([
          runtimeEvent,
          {
            ...runtimeEvent,
            level: 'info',
            service: 'api',
            message: 'hello',
            truncated: true,
          },
        ])
      );
      client.setArgv('logs');

      expect(await logs(client)).toBe(0);
      const lines = stdout().split('\n');
      expect(lines[0]).toMatch(/TIME\s+LEVEL\s+SERVICE\/SOURCE\s+MESSAGE/);
      expect(lines[1]).toMatch(/error\s+serverless\s+Error: boom/);
      expect(lines[2]).toMatch(/^\s+at handler \(index\.js:1:1\)$/);
      expect(lines[3]).toMatch(/info\s+api\s+hello/);
      expect(lines[4]).toContain('[message truncated]');
      expect(stderr()).toMatch(
        /Runtime logs for \S+\/logs-test-project, 2026-10-0\d/
      );
    });

    it('emits typed JSON Lines with unchanged API events and a summary', async () => {
      const events = [
        runtimeEvent,
        { ...runtimeEvent, message: 'same' },
        { ...runtimeEvent, message: 'same' },
      ];
      useEvents(page(events));
      client.setArgv('logs', '--json');

      expect(await logs(client)).toBe(0);
      const lines = jsonLines();
      expect(lines.slice(0, 3)).toEqual(
        events.map(event => ({ type: 'log', data: event }))
      );
      expect(summaryOf(lines)).toEqual({
        type: 'summary',
        recordsReturned: 3,
        timeRange: {
          start: '2026-10-07T13:30:00.000Z',
          end: '2026-10-07T14:00:00.000Z',
        },
        pagination: { hasMore: false, next: null },
        excludedIntervals: [],
      });
      expect(stderr()).toBe('');
    });

    it.each([
      [['--format', 'json']],
      [['--format=json']],
      [['-F', 'json']],
    ])('prints the same JSON Lines with %j', async args => {
      useEvents(page([runtimeEvent]));
      client.setArgv('logs', ...args);

      expect(await logs(client)).toBe(0);
      const lines = jsonLines();
      expect(lines[0]).toEqual({ type: 'log', data: runtimeEvent });
      expect(summaryOf(lines).recordsReturned).toBe(1);
      expect(stderr()).toBe('');
    });

    it('reports an unsupported --format as JSON when --json is also given', async () => {
      const calls = useEvents(page([]));
      client.setArgv('logs', '--json', '--format', 'yaml');

      expect(await logs(client)).toBe(2);
      expect(stdout()).toBe('');
      expect(jsonError()).toMatchObject({
        reason: 'invalid_arguments',
        message: expect.stringContaining('Invalid output format: "yaml"'),
      });
      expect(calls).toHaveLength(0);
    });

    it('rejects an unsupported --format before querying', async () => {
      const calls = useEvents(page([]));
      client.setArgv('logs', '--format', 'yaml');

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain('Invalid output format: "yaml"');
      expect(calls).toHaveLength(0);
    });

    it.each([
      [['-j']],
      [['-jf']],
    ])('explains that -j was removed for %j', async args => {
      const calls = useEvents(page([]));
      client.setArgv('logs', ...args);

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain('-j was removed. Use --json.');
      expect(calls).toHaveLength(0);
    });

    it('reports the removed -j as JSON in non-interactive mode', async () => {
      client.nonInteractive = true;
      client.setArgv('logs', '-jf');

      expect(await logs(client)).toBe(2);
      expect(stdout()).toBe('');
      expect(jsonError()).toMatchObject({
        reason: 'invalid_arguments',
        message: '-j was removed. Use --json.',
      });
    });

    it('treats --json=true as JSON for parse errors', async () => {
      client.setArgv('logs', '--json=true', '--unknown-flag');

      expect(await logs(client)).toBe(2);
      expect(stdout()).toBe('');
      expect(jsonError()).toMatchObject({ reason: 'invalid_arguments' });
    });

    it('prints JSON Lines in non-interactive mode without --json', async () => {
      useEvents(page([runtimeEvent]));
      client.nonInteractive = true;
      client.setArgv('logs');

      expect(await logs(client)).toBe(0);
      const lines = jsonLines();
      expect(lines[0]).toEqual({ type: 'log', data: runtimeEvent });
      expect(summaryOf(lines).recordsReturned).toBe(1);
      expect(stderr()).toBe('');
    });

    it('stops quietly with exit 0 when stdout is closed', async () => {
      useEvents(page([runtimeEvent], 'cursor_1'));
      client.stdout.destroy();
      client.setArgv('logs', '--json');

      expect(await logs(client)).toBe(0);
      expect(stderr()).toBe('');
    });

    it('prints an empty-result hint and exits 0', async () => {
      useEvents(page([]));
      client.setArgv('logs');

      expect(await logs(client)).toBe(0);
      expect(stdout()).toBe('');
      expect(stderr().match(/Fetching runtime log entries…/g)).toHaveLength(1);
      expect(stderr()).toContain('No runtime log entries found in this window');
      expect(stderr()).toContain('Use an earlier --since');
    });

    it('prints only a summary for an empty JSON result', async () => {
      useEvents(page([]));
      client.setArgv('logs', '--json');

      expect(await logs(client)).toBe(0);
      expect(jsonLines()).toEqual([
        {
          type: 'summary',
          recordsReturned: 0,
          timeRange: {
            start: '2026-10-07T13:30:00.000Z',
            end: '2026-10-07T14:00:00.000Z',
          },
          pagination: { hasMore: false, next: null },
          excludedIntervals: [],
        },
      ]);
      expect(stderr()).toBe('');
    });
  });

  describe('requests', () => {
    it('queries CDN requests with the background function exclusion and millisecond bounds', async () => {
      vi.spyOn(Date, 'now').mockReturnValue(NOW + 456);
      const calls = useEvents(page([requestEvent]));
      client.setArgv('logs', 'requests', '--query', 'httpStatus >= 500');

      expect(await logs(client)).toBe(0);
      expect(calls[0].headers['x-vercel-observability-query-reason']).toBe(
        'cli/logs-requests'
      );
      expect(calls[0].body).toMatchObject({
        event: 'vercel.proxy_response',
        timeRange: {
          start: '2026-10-07T13:30:00.456Z',
          end: '2026-10-07T14:00:00.456Z',
        },
        filter: '(NOT pathType:"background_func") AND (httpStatus >= 500)',
      });
      expect(stdout()).toMatch(
        /STATUS\s+METHOD\s+CACHE\s+REQUEST ID\s+HOST AND PATH/
      );
      expect(stdout()).toMatch(
        /502\s+POST\s+MISS\s+abcde-1791381480000-0123456789ab\s+logs-test\.vercel\.app\/api\/checkout/
      );
    });

    it('preserves fractional millisecond --since/--until bounds including same-second windows', async () => {
      const calls = useEvents(page([requestEvent]));
      client.setArgv(
        'logs',
        'requests',
        '--since',
        '2026-10-07T13:30:40.123Z',
        '--until',
        '2026-10-07T13:30:40.600Z'
      );

      expect(await logs(client)).toBe(0);
      expect(calls[0].body.timeRange).toEqual({
        start: '2026-10-07T13:30:40.123Z',
        end: '2026-10-07T13:30:40.600Z',
      });
      expect(stderr()).toMatch(/:40\.123 to .*:40\.600/);
    });

    it('keeps the exclusion when a filter selects background functions', async () => {
      const calls = useEvents(page([]));
      client.setArgv('logs', 'requests', '--query', 'pathType:background_func');

      expect(await logs(client)).toBe(0);
      expect(calls[0].body.filter).toBe(
        '(NOT pathType:"background_func") AND (pathType:background_func)'
      );
      expect(stderr()).toContain(
        'Background function executions are always excluded. Use vercel logs function-invocations to display them.'
      );
    });

    it('explains API rejections of bare text with source-specific help', async () => {
      useEvents((_call, _index, res) =>
        apiError(res, 400, {
          code: 'invalid_request',
          message: 'Invalid events request',
          issues: [
            {
              path: 'filter',
              message:
                'Text search is not supported by event "vercel.proxy_response"',
            },
          ],
        })
      );
      client.setArgv('logs', 'requests', '--query', 'checkout');

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain(
        'requests: Text search is not supported by event "vercel.proxy_response"'
      );
      expect(stderr()).toContain('logs requests --help');
      expect(stdout()).toBe('');
    });

    it('reports API validation issues as one JSON error document', async () => {
      useEvents((_call, _index, res) =>
        apiError(res, 400, {
          code: 'invalid_request',
          message: 'Invalid events request',
          issues: [{ path: 'filter', message: 'Expected a value after ":"' }],
        })
      );
      client.setArgv('logs', 'requests', '--query', 'foo::', '--json');

      expect(await logs(client)).toBe(2);
      expect(stdout()).toBe('');
      expect(jsonError()).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
        message: 'The requests query was rejected.',
        data: {
          httpStatus: 400,
          issues: [
            {
              field: 'filter',
              reason: 'invalid',
              message: 'Expected a value after ":"',
            },
          ],
        },
      });
    });

    it('explains CDN request access requirements', async () => {
      useEvents((_call, _index, res) =>
        apiError(res, 402, {
          code: 'payment_required',
          message: 'Observability Plus is required for this query.',
        })
      );
      client.setArgv('logs', 'requests');

      expect(await logs(client)).toBe(1);
      expect(stderr()).toContain(
        'CDN request logs require Observability Plus, a Priority project, or the Enterprise Agents & Apps entitlement.'
      );
    });

    it('warns about excluded intervals on stderr and still succeeds', async () => {
      useEvents(
        page([], null, {
          excludedIntervals: [
            {
              start: '2026-10-07T13:30:00.000Z',
              end: '2026-10-07T13:40:00.000Z',
            },
          ],
        })
      );
      client.setArgv('logs', 'requests');

      expect(await logs(client)).toBe(0);
      expect(stderr()).toContain(
        'Results omit 2026-10-07T13:30:00.000Z to 2026-10-07T13:40:00.000Z'
      );
    });

    it('reports excluded intervals as stream_gap lines and in the summary of an empty result', async () => {
      const interval = {
        start: '2026-10-07T13:30:00.000Z',
        end: '2026-10-07T13:40:00.000Z',
      };
      useEvents(page([], null, { excludedIntervals: [interval] }));
      client.setArgv('logs', 'requests', '--json');

      expect(await logs(client)).toBe(0);
      const lines = jsonLines();
      expect(lines).toHaveLength(2);
      expect(lines[0]).toEqual({
        type: 'warning',
        reason: 'stream_gap',
        message:
          'Results omit 2026-10-07T13:30:00.000Z to 2026-10-07T13:40:00.000Z: data for this period is unavailable to this query.',
        data: interval,
      });
      expect(summaryOf(lines)).toMatchObject({
        recordsReturned: 0,
        pagination: { hasMore: false, next: null },
        excludedIntervals: [interval],
      });
      expect(stderr()).toBe('');
    });

    it('deduplicates and sorts excluded intervals across pages', async () => {
      const early = {
        start: '2026-10-07T13:30:00.000Z',
        end: '2026-10-07T13:31:00.000Z',
      };
      const late = {
        start: '2026-10-07T13:50:00.000Z',
        end: '2026-10-07T13:51:00.000Z',
      };
      useEvents(
        page([requestEvent], 'cursor_1', { excludedIntervals: [late] }),
        page([requestEvent], null, { excludedIntervals: [early, late] })
      );
      client.setArgv('logs', 'requests', '--limit', '2', '--json');

      expect(await logs(client)).toBe(0);
      const lines = jsonLines();
      const gaps = lines.filter(line => line.type === 'warning');
      expect(gaps.map(line => line.data)).toEqual([early, late]);
      expect(lines.slice(0, 2).map(line => line.type)).toEqual([
        'request',
        'request',
      ]);
      expect(summaryOf(lines).excludedIntervals).toEqual([early, late]);
    });
  });

  describe('function-invocations', () => {
    it('queries function invocations, including background executions, with millisecond bounds', async () => {
      vi.spyOn(Date, 'now').mockReturnValue(NOW + 456);
      const calls = useEvents(page([invocationEvent]));
      client.setArgv(
        'logs',
        'function-invocations',
        '--query',
        'pathType:background_func'
      );

      expect(await logs(client)).toBe(0);
      expect(calls[0].headers['x-vercel-observability-query-reason']).toBe(
        'cli/logs-function-invocations'
      );
      expect(calls[0].body).toMatchObject({
        event: 'vercel.function_invocation',
        scope: { ownerId: 'team_dummy', projectIds: ['prj_logstest'] },
        timeRange: {
          start: '2026-10-07T13:30:00.456Z',
          end: '2026-10-07T14:00:00.456Z',
        },
        filter: '(cause:"function") AND (pathType:background_func)',
        order: 'desc',
        limit: 100,
      });
      // Text output selects only the fields its table shows.
      expect(calls[0].body.select).toEqual([
        'requestId',
        'requestHostname',
        'requestPath',
        'requestMethod',
        'httpStatus',
        'pathType',
        'errorCode',
        'functionDurationMs',
      ]);
      // Default Date.now() bounds omit noisy .SSS in the human window header.
      expect(stderr()).not.toContain('.456');
    });

    it('preserves fractional millisecond --since/--until bounds including same-second windows', async () => {
      const calls = useEvents(page([invocationEvent]));
      client.setArgv(
        'logs',
        'function-invocations',
        '--since',
        '2026-10-07T13:30:40.123Z',
        '--until',
        '2026-10-07T13:30:40.600Z'
      );

      expect(await logs(client)).toBe(0);
      expect(calls[0].body.timeRange).toEqual({
        start: '2026-10-07T13:30:40.123Z',
        end: '2026-10-07T13:30:40.600Z',
      });
      expect(stderr()).toMatch(/:40\.123 to .*:40\.600/);
    });

    it('selects every invocation field for JSON output', async () => {
      const calls = useEvents(page([invocationEvent]));
      client.setArgv('logs', 'function-invocations', '--json');

      expect(await logs(client)).toBe(0);
      expect(calls[0].body.select).toEqual([
        'projectId',
        'requestId',
        'invocationId',
        'deploymentId',
        'environment',
        'requestHostname',
        'requestPath',
        'requestMethod',
        'httpStatus',
        'route',
        'pathType',
        'runtime',
        'functionRegion',
        'functionStartType',
        'edgeNetworkRegion',
        'errorCode',
        'clientUserAgent',
        'workflowRunId',
        'workflowStepId',
        'functionDurationMs',
        'ttfbMs',
        'billedDurationMs',
        'functionCpuTimeMs',
        'peakMemoryMb',
        'provisionedMemoryMb',
        'coldStartDurationMs',
      ]);
    });

    it('continues a cursor from text output with the JSON fields', async () => {
      const calls = useEvents(
        page([invocationEvent], 'cursor_1'),
        page([invocationEvent])
      );
      client.setArgv('logs', 'function-invocations', '--limit', '1');
      expect(await logs(client)).toBe(0);
      expect(calls[0].body.select).not.toContain('invocationId');
      const next = /logs --next (\S+)/.exec(stderr())?.[1];
      expect(next).toBeDefined();

      const textOutputLength = stdout().length;
      client.setArgv('logs', '--next', next!, '--json');
      expect(await logs(client)).toBe(0);
      expect(calls[1].body).toMatchObject({
        timeRange: calls[0].body.timeRange,
        filter: calls[0].body.filter,
        cursor: 'cursor_1',
      });
      expect(calls[1].body.select).toContain('invocationId');
      const firstJsonLine = stdout().slice(textOutputLength).split('\n')[0];
      expect(JSON.parse(firstJsonLine)).toEqual({
        type: 'invocation',
        data: invocationEvent,
      });
    });

    it('prints status, method, duration, error, path type, and request ID', async () => {
      const events: Record<string, unknown>[] = [
        invocationEvent,
        {
          ...invocationEvent,
          pathType: 'func',
          requestMethod: 'OPTIONS',
          errorCode: '',
          httpStatus: 200,
          functionDurationMs: 850.4,
        },
      ];
      // Like the API, return only the selected fields, so every column must
      // be in the text output's selection.
      useEvents(call => {
        const fields = ['timestamp', ...call.body.select];
        return page(
          events.map(event =>
            Object.fromEntries(
              Object.entries(event).filter(([key]) => fields.includes(key))
            )
          )
        );
      });
      client.setArgv('logs', 'function-invocations');

      expect(await logs(client)).toBe(0);
      const lines = stdout().split('\n');
      expect(lines[0]).toMatch(
        /TIME\s+STATUS\s+METHOD\s+DURATION\s+PATH TYPE\s+REQUEST ID\s+HOST AND PATH/
      );
      // The error code follows the path; a row without one ends at the path.
      expect(lines[1]).toMatch(
        /504\s+GET\s+26\.0s\s+background_func\s+abcde-1791381480000-0123456789ab\s+logs-test\.vercel\.app\/ \[timeout\]$/
      );
      expect(lines[2]).toMatch(
        /200\s+OPTIONS\s+850ms\s+func\s+abcde-1791381480000-0123456789ab\s+logs-test\.vercel\.app\/$/
      );
      // The longest common method keeps the next columns aligned.
      expect(lines[2].indexOf('850ms')).toBe(lines[1].indexOf('26.0s'));
    });

    it('prints a request path from the request on one row', async () => {
      useEvents(
        page([
          {
            ...invocationEvent,
            errorCode: '',
            requestPath: '/a\n12:00:00.000  200  fake-row\u202E',
          },
        ])
      );
      client.setArgv('logs', 'function-invocations');

      expect(await logs(client)).toBe(0);
      const rows = stdout().trimEnd().split('\n');
      expect(rows).toHaveLength(2);
      expect(rows[1]).toMatch(
        /logs-test\.vercel\.app\/a\\n12:00:00\.000 {2}200 {2}fake-row$/
      );
    });

    it('keeps the columns aligned across path types and error codes', async () => {
      const pathTypes = [
        'func',
        'edge',
        'edge-function',
        'streaming_func',
        'background_func',
        'partial_prerender',
      ];
      const errorCodes = ['', 'general', 'system_startup'];
      useEvents(
        page([
          ...pathTypes.map(pathType => ({ ...invocationEvent, pathType })),
          ...errorCodes.map(errorCode => ({ ...invocationEvent, errorCode })),
        ])
      );
      client.setArgv('logs', 'function-invocations');

      expect(await logs(client)).toBe(0);
      const [header, ...rows] = stdout().trimEnd().split('\n');
      const column = header.indexOf('REQUEST ID');
      expect(rows).toHaveLength(pathTypes.length + errorCodes.length);
      for (const row of rows) {
        expect(row.indexOf(invocationEvent.requestId)).toBe(column);
      }
      const errorRows = rows.slice(pathTypes.length);
      expect(errorRows[0]).toMatch(/logs-test\.vercel\.app\/$/);
      expect(errorRows[1]).toMatch(/logs-test\.vercel\.app\/ \[general\]$/);
      expect(errorRows[2]).toMatch(
        /logs-test\.vercel\.app\/ \[system_startup\]$/
      );
      expect(stderr()).toMatch(
        /Function invocations for \S+\/logs-test-project, 2026-10-0\d/
      );
    });

    it('emits invocation JSON Lines with unchanged API events', async () => {
      useEvents(page([invocationEvent]));
      client.setArgv('logs', 'function-invocations', '--json');

      expect(await logs(client)).toBe(0);
      const lines = jsonLines();
      expect(lines[0]).toEqual({ type: 'invocation', data: invocationEvent });
      expect(summaryOf(lines).recordsReturned).toBe(1);
      expect(stderr()).toBe('');
    });

    const freeWindowError = {
      code: 'payment_required',
      message:
        'Observability Plus is required for function invocations that start more than 30 minutes ago.',
      reason: 'observability_plus_required',
      availableFrom: '2026-10-07T13:30:00.000Z',
    };

    it("shows the API's free window message for a window that starts too early", async () => {
      useEvents((_call, _index, res) => apiError(res, 402, freeWindowError));
      client.setArgv('logs', 'function-invocations', '--since', '2h');

      expect(await logs(client)).toBe(1);
      expect(stderr()).toContain(`Error: ${freeWindowError.message}`);
      expect(client.telemetryEventStore.readonlyEvents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: 'error_code',
            value: 'OUTSIDE_FREE_WINDOW',
          }),
          expect.objectContaining({ key: 'error_status', value: '402' }),
        ])
      );
    });

    it('shows only the API message when a later page leaves the free window', async () => {
      useEvents(page([invocationEvent], 'cursor_1'), (_call, _index, res) =>
        apiError(res, 402, freeWindowError)
      );
      client.setArgv('logs', 'function-invocations', '--limit', '2');

      expect(await logs(client)).toBe(1);
      expect(stderr()).toContain(
        `Error: ${freeWindowError.message}\nError: Output is incomplete: 1 function invocations were printed before the failure.`
      );
    });

    it('reports a window that starts too early as a JSON error', async () => {
      useEvents((_call, _index, res) => apiError(res, 402, freeWindowError));
      client.setArgv('logs', 'function-invocations', '--since', '2h', '--json');

      expect(await logs(client)).toBe(1);
      expect(stdout()).toBe('');
      expect(jsonError()).toMatchObject({
        reason: 'plan_upgrade_required',
        message:
          'Function invocations in this window require Observability Plus.',
        hint: expect.stringContaining('vercel buy addon observability-plus'),
        data: { httpStatus: 402, serverMessage: freeWindowError.message },
      });
    });

    it('says to run a new query when a cursor window leaves the free window', async () => {
      useEvents(page([invocationEvent], 'cursor_1'), (_call, _index, res) =>
        apiError(res, 402, freeWindowError)
      );
      client.setArgv('logs', 'function-invocations', '--limit', '1', '--json');
      expect(await logs(client)).toBe(0);
      const next = summaryOf(jsonLines()).pagination.next;

      const stderrLength = stderr().length;
      client.setArgv('logs', '--next', next);
      expect(await logs(client)).toBe(1);
      const output = stderr().slice(stderrLength);
      expect(output).toContain(freeWindowError.message);
      expect(output).toContain(
        "This cursor's window now starts too long ago to search without Observability Plus. Run the query again without --next, and use a larger --limit to get more invocations in one run."
      );
      expect(output).not.toContain('--since');
    });

    it('reports a cursor window outside the free window as a JSON error', async () => {
      useEvents(page([invocationEvent], 'cursor_1'), (_call, _index, res) =>
        apiError(res, 402, freeWindowError)
      );
      client.setArgv('logs', 'function-invocations', '--limit', '1', '--json');
      expect(await logs(client)).toBe(0);
      const next = summaryOf(jsonLines()).pagination.next;

      const stderrLength = stderr().length;
      client.setArgv('logs', '--next', next, '--json');
      expect(await logs(client)).toBe(1);
      const error = JSON.parse(stderr().slice(stderrLength).trim());
      expect(error).toMatchObject({
        reason: 'plan_upgrade_required',
        message:
          'Function invocations in this window require Observability Plus.',
      });
      expect(error.hint).toContain('Run the query again without --next');
      expect(error.hint).not.toContain('--since');
      // The shared plan-upgrade recovery follows the rerun step.
      expect(error.hint).toContain('vercel buy addon observability-plus');
    });

    it('names the window only when the API refuses the window', async () => {
      useEvents((_call, _index, res) =>
        apiError(res, 402, {
          code: 'payment_required',
          message: 'Observability Plus is required for this query.',
        })
      );
      client.setArgv('logs', 'function-invocations', '--json');

      expect(await logs(client)).toBe(1);
      expect(jsonError()).toMatchObject({
        reason: 'plan_upgrade_required',
        message: 'Function invocations require Observability Plus.',
      });
    });

    it('names function invocations in shared error messages', async () => {
      useEvents((_call, _index, res) =>
        apiError(res, 403, { code: 'forbidden', message: 'Not allowed.' })
      );
      client.setArgv('logs', 'function-invocations', '--json');

      expect(await logs(client)).toBe(1);
      expect(jsonError().message).toBe(
        "You don't have access to function invocations for this project."
      );
    });

    it('rounds a duration just under one second to 1.0s', async () => {
      useEvents(
        page([{ ...invocationEvent, errorCode: '', functionDurationMs: 999.6 }])
      );
      client.setArgv('logs', 'function-invocations');

      expect(await logs(client)).toBe(0);
      expect(stdout().split('\n')[1]).toMatch(/504\s+GET\s+1\.0s\s+/);
    });

    it.each([
      [['--status-code', '5xx'], 'httpStatus >= 500 AND httpStatus < 600'],
      [['--request-id', 'abc-123'], 'requestId:"abc-123"'],
    ])('runs the removed %j as a function-invocations --query', async (legacyArgs, filter) => {
      const calls = useEvents(page([]));
      client.setArgv('logs', 'function-invocations', ...legacyArgs, '--json');

      expect(await logs(client)).toBe(0);
      expect(calls[0].body.event).toBe('vercel.function_invocation');
      expect(calls[0].body.filter).toBe(`(cause:"function") AND (${filter})`);
      const warning = jsonLines()[0];
      expect(warning).toMatchObject({
        type: 'warning',
        reason: 'deprecated',
      });
      expect(warning.message).toContain(
        `vercel logs function-invocations --json --query '${filter}'`
      );
    });

    it('offers no retry when a later page leaves the free window', async () => {
      useEvents(page([invocationEvent], 'cursor_1'), (_call, _index, res) =>
        apiError(res, 402, freeWindowError)
      );
      client.setArgv('logs', 'function-invocations', '--limit', '2');

      expect(await logs(client)).toBe(1);
      expect(stderr()).toContain(
        'Output is incomplete: 1 function invocations'
      );
      expect(stderr()).not.toContain('Retry the failed page');
    });

    it('reports no next cursor when a later JSON page leaves the free window', async () => {
      useEvents(page([invocationEvent], 'cursor_1'), (_call, _index, res) =>
        apiError(res, 402, freeWindowError)
      );
      client.setArgv('logs', 'function-invocations', '--limit', '2', '--json');

      expect(await logs(client)).toBe(1);
      expect(jsonError().data).toMatchObject({
        recordsReturned: 1,
        outputIncomplete: true,
        pagination: { hasMore: true, next: null },
      });
    });

    it('shows function-invocations help with measures and background executions', async () => {
      client.setArgv('logs', 'function-invocations', '--help');
      expect(await logs(client)).toBe(0);

      const output = stderr();
      expect(output).toContain('Display function invocations');
      expect(output).toContain(
        'Background function executions, such as ISR revalidations, are included.'
      );
      expect(output).toMatch(
        /functionDurationMs\s+number; example: functionDurationMs >= 10000/
      );
      expect(output).toMatch(/errorCode\s+string; example: errorCode:timeout/);
      expect(output).toContain('edge-function, partial_prerender, prerender');
      expect(output).toContain(
        'general, timeout, system, system_startup, throttle'
      );
      expect(output).toContain(
        'Use errorCode != "" to find invocations that reported an error.'
      );
      expect(output).toContain('so neither ID identifies a record.');
      expect(output).toContain(
        'An error code, such as [timeout], follows the path when one was reported.'
      );
      expect(output).toContain(
        'Use --json for Active CPU, memory, and the other measures.'
      );
      expect(output).toContain('Older windows may require Observability Plus.');
      expect(output).not.toContain('30 minutes');
      expect(output).toContain('Compare numeric fields');
      expect(output).not.toContain('unexpected token');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'flag:help', value: 'logs:function-invocations' },
      ]);
    });

    it('rejects the removed --level option', async () => {
      const calls = useEvents(page([]));
      client.setArgv('logs', 'function-invocations', '--level', 'error');

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain('--level was removed.');
      expect(calls).toHaveLength(0);
    });

    it('continues a function-invocations query from its summary token', async () => {
      const calls = useEvents(
        page([invocationEvent], 'cursor_1'),
        page([invocationEvent])
      );
      client.setArgv('logs', 'function-invocations', '--limit', '1', '--json');
      expect(await logs(client)).toBe(0);
      const next = summaryOf(jsonLines()).pagination.next;

      client.setArgv('logs', '--next', next, '--json');
      expect(await logs(client)).toBe(0);
      expect(calls[1].body).toEqual({
        ...calls[0].body,
        limit: 100,
        cursor: 'cursor_1',
      });
      expect(calls[1].body.event).toBe('vercel.function_invocation');
    });
  });

  describe('filters', () => {
    it('combines deployment, environment, and user filters so OR cannot bypass them', async () => {
      client.scenario.get('/v13/deployments/:id', (req, res) => {
        expect(req.params.id).toBe('dpl_123');
        res.json({ id: 'dpl_123', projectId: 'prj_logstest' });
      });
      const calls = useEvents(page([]));
      client.setArgv(
        'logs',
        'requests',
        '--deployment',
        'dpl_123',
        '--environment',
        'staging',
        '--query',
        'httpStatus >= 500 OR cacheResult:MISS'
      );

      expect(await logs(client)).toBe(0);
      expect(calls[0].body.filter).toBe(
        '(deploymentId:"dpl_123") AND (environment:"staging") AND (NOT pathType:"background_func") AND (httpStatus >= 500 OR cacheResult:MISS)'
      );
    });

    it('accepts the -q shorthand', async () => {
      const calls = useEvents(page([]));
      client.setArgv('logs', '-q', 'level:error');

      expect(await logs(client)).toBe(0);
      expect(calls[0].body.filter).toBe('(level:error)');
    });

    it.each([
      [''],
      ['   '],
    ])('rejects an empty --project %j instead of using the link', async value => {
      const calls = useEvents(page([]));
      client.setArgv('logs', '--project', value);

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain('--project must not be empty.');
      expect(calls).toHaveLength(0);
    });

    it('rejects an empty filter before querying', async () => {
      const calls = useEvents(page([]));
      client.setArgv('logs', '--query', '  ');

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain('--query must not be empty.');
      expect(calls).toHaveLength(0);
    });
  });

  describe('time range', () => {
    it.each([
      [
        ['--since', '1h'],
        '2026-10-07T13:00:00.000Z',
        '2026-10-07T14:00:00.000Z',
      ],
      [
        ['--until', '10m'],
        '2026-10-07T13:20:00.000Z',
        '2026-10-07T13:50:00.000Z',
      ],
      [
        ['--until', '1h'],
        '2026-10-07T12:30:00.000Z',
        '2026-10-07T13:00:00.000Z',
      ],
      [
        ['--since', '2h', '--until', '1h'],
        '2026-10-07T12:00:00.000Z',
        '2026-10-07T13:00:00.000Z',
      ],
      [
        ['--since', '2026-10-07T12:00:00Z', '--until', 'now'],
        '2026-10-07T12:00:00.000Z',
        '2026-10-07T14:00:00.000Z',
      ],
    ])('resolves %j from command start', async (args, start, end) => {
      const calls = useEvents(page([]));
      client.setArgv('logs', ...args);

      expect(await logs(client)).toBe(0);
      expect(calls[0].body.timeRange).toEqual({ start, end });
    });

    it.each([
      [
        ['--since', '1h', '--until', '2h'],
        'Use --since to set an earlier start',
      ],
      [['--since', '30m', '--until', '30m'], 'must be before the end'],
      [['--since', 'yesterday-ish'], 'Invalid time format'],
    ])('rejects %j before querying', async (args, message) => {
      const calls = useEvents(page([]));
      client.setArgv('logs', ...args);

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain(message);
      expect(stdout()).toBe('');
      expect(calls).toHaveLength(0);
    });
  });

  describe('pagination', () => {
    it('pages with the cursor and a fixed window, and reports a continuation', async () => {
      vi.spyOn(Date, 'now')
        .mockReturnValueOnce(NOW)
        .mockReturnValue(NOW + 60_000);
      const calls = useEvents(
        page([runtimeEvent, runtimeEvent], 'cursor_1'),
        page([runtimeEvent], 'cursor_2')
      );
      client.setArgv('logs', '--limit', '3', '--json');

      expect(await logs(client)).toBe(0);
      expect(calls.map(call => [call.body.limit, call.body.cursor])).toEqual([
        [3, undefined],
        [1, 'cursor_1'],
      ]);
      expect(calls[1].body.timeRange).toEqual(calls[0].body.timeRange);
      const lines = jsonLines();
      expect(lines.filter(line => line.type === 'log')).toHaveLength(3);
      const summary = summaryOf(lines);
      expect(summary.recordsReturned).toBe(3);
      expect(summary.pagination.hasMore).toBe(true);
      expect(decodeToken(summary.pagination.next)).toEqual({
        v: 1,
        event: 'vercel.log',
        ownerId: 'team_dummy',
        projectIds: ['prj_logstest'],
        timeRange: calls[0].body.timeRange,
        order: 'desc',
        cursor: 'cursor_2',
      });
      expect(stderr()).toBe('');
    });

    it('prints the next page command in human output', async () => {
      useEvents(page([runtimeEvent], 'cursor_1'));
      client.setArgv('logs', '--limit', '1');

      expect(await logs(client)).toBe(0);
      expect(stderr()).toContain('More runtime log entries matched.');
      expect(stderr()).toMatch(/Next page:\n\s+`?vercel logs --next [\w-]+/);
      expect(stderr()).not.toContain('Increase --limit');
    });

    it('reports hasMore false when the limit equals the matching records', async () => {
      useEvents(page([runtimeEvent, runtimeEvent]));
      client.setArgv('logs', '--limit', '2', '--json');

      expect(await logs(client)).toBe(0);
      expect(summaryOf(jsonLines()).pagination).toEqual({
        hasMore: false,
        next: null,
      });
    });

    it('requests pages of at most 1000 records', async () => {
      const calls = useEvents(page([]));
      client.setArgv('logs', '--limit', '5000');

      expect(await logs(client)).toBe(0);
      expect(calls[0].body.limit).toBe(1000);
    });

    it('retries the same cursor with a smaller page when the result is too large', async () => {
      const calls = useEvents(
        (_call, _index, res) =>
          apiError(res, 413, {
            code: 'result_too_large',
            message: 'Result too large',
          }),
        page([runtimeEvent], 'cursor_1'),
        page([runtimeEvent])
      );
      client.setArgv('logs', '--limit', '1000', '--json');

      expect(await logs(client)).toBe(0);
      expect(calls.map(call => [call.body.limit, call.body.cursor])).toEqual([
        [1000, undefined],
        [500, undefined],
        [500, 'cursor_1'],
      ]);
    });

    it('fails clearly when a single record is too large', async () => {
      useEvents((_call, _index, res) =>
        apiError(res, 413, {
          code: 'result_too_large',
          message: 'Result too large',
        })
      );
      client.setArgv('logs', '--limit', '1');

      expect(await logs(client)).toBe(1);
      expect(stderr()).toContain('A single record exceeds the API response');
    });

    it('keeps partial output and exits 1 when a later page fails', async () => {
      useEvents(page([runtimeEvent], 'cursor_1'), (_call, _index, res) =>
        apiError(res, 400, { code: 'bad_request', message: 'Cursor expired' })
      );
      client.setArgv('logs');

      expect(await logs(client)).toBe(1);
      expect(stdout()).toMatch(/error\s+serverless\s+Error: boom/);
      expect(stderr()).toContain('Cursor expired');
      expect(stderr()).toContain('Output is incomplete: 1 runtime log entries');
      expect(stderr()).toMatch(
        /Retry the failed page:\n\s+`?vercel logs --next/
      );
    });

    it('reports a later page failure as a JSON error with a resume token', async () => {
      useEvents(page([runtimeEvent], 'cursor_1'), (_call, _index, res) =>
        apiError(res, 403, { code: 'forbidden', message: 'Not allowed' })
      );
      client.setArgv('logs', '--json');

      expect(await logs(client)).toBe(1);
      const lines = jsonLines();
      expect(lines).toEqual([{ type: 'log', data: runtimeEvent }]);
      const error = jsonError();
      expect(error).toMatchObject({
        status: 'error',
        reason: 'permission_denied',
        data: {
          recordsReturned: 1,
          outputIncomplete: true,
          pagination: { hasMore: true },
          excludedIntervals: [],
        },
      });
      expect(decodeToken(error.data.pagination.next).cursor).toBe('cursor_1');
    });

    it('clamps --limit above the maximum with a warning', async () => {
      const calls = useEvents(page([]));
      client.setArgv('logs', '--limit', '20000', '--json');

      expect(await logs(client)).toBe(0);
      expect(calls[0].body.limit).toBe(1000);
      const lines = jsonLines();
      expect(lines[0]).toEqual({
        type: 'warning',
        reason: 'limit_clamped',
        message: '--limit 20000 is above the maximum of 10000. Using 10000.',
        data: { requested: 20000, limit: 10000 },
      });
      expect(summaryOf(lines).recordsReturned).toBe(0);
    });

    it.each([0, 1.5])('rejects --limit %s', async limit => {
      client.setArgv('logs', '--limit', String(limit));

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain(
        '`--limit` must be an integer between 1 and 10000'
      );
    });
  });

  describe('API errors', () => {
    it('adds a time-range hint to retention errors', async () => {
      useEvents((_call, _index, res) =>
        apiError(res, 400, {
          code: 'bad_request',
          message:
            'The hobby plan does not retain runtime logs for the requested time range.',
        })
      );
      client.setArgv('logs', '--since', '2h');

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain('does not retain runtime logs');
      expect(stderr()).toContain('Use a later --since');
    });

    describe('gateway timeouts', () => {
      beforeEach(() => {
        // The mock client turns retries off; these tests need the CLI's.
        vi.spyOn(client, 'fetch').mockImplementation((url, opts) =>
          Client.prototype.fetch.call(client, url, opts)
        );
        // Keeps the retry backoff short; the retry count is unchanged.
        vi.spyOn(client, 'retry').mockImplementation((fn, opts) =>
          retry(fn, { retries: opts?.retries ?? 3, minTimeout: 1, factor: 1 })
        );
      });

      function timeouts() {
        return useEvents((_call, _index, res) =>
          apiError(res, 504, {
            code: 'gateway_timeout',
            message: 'Gateway Timeout',
          })
        );
      }

      it('retries a 504 once, then reports it as JSON', async () => {
        const calls = timeouts();
        client.setArgv('logs', '--json');

        expect(await logs(client)).toBe(1);
        expect(calls).toHaveLength(2);
        expect(stdout()).toBe('');
        expect(jsonError()).toMatchObject({
          status: 'error',
          reason: 'api_error',
          message: "Couldn't retrieve runtime logs: the query timed out.",
          hint: 'Narrow --query, --since, or --until, then try again.',
          data: { httpStatus: 504, retries: 1 },
        });
      });

      it('reports a 504 with the retry count in human output', async () => {
        timeouts();
        client.setArgv('logs');

        expect(await logs(client)).toBe(1);
        expect(stderr()).toContain(
          "Couldn't retrieve runtime logs: the query timed out."
        );
        expect(stderr()).toContain('Retries: 1');
        expect(stderr()).toContain(
          'Narrow --query, --since, or --until, then try again.'
        );
        expect(stderr()).not.toContain('Gateway Timeout');
      });

      it('returns the logs when the retry succeeds', async () => {
        const calls = useEvents(
          (_call, _index, res) =>
            apiError(res, 504, { code: 'gateway_timeout', message: 'Timeout' }),
          page([runtimeEvent])
        );
        client.setArgv('logs', '--json');

        expect(await logs(client)).toBe(0);
        expect(calls).toHaveLength(2);
        expect(jsonLines()[0]).toEqual({ type: 'log', data: runtimeEvent });
      });

      it('keeps the usual retries for other server errors', async () => {
        const calls = useEvents((_call, _index, res) =>
          apiError(res, 502, { code: 'bad_gateway', message: 'Bad Gateway' })
        );
        client.setArgv('logs', '--json');

        expect(await logs(client)).toBe(1);
        expect(calls).toHaveLength(4);
      });
    });
  });

  describe('continuation', () => {
    function token(overrides: Record<string, unknown> = {}): string {
      return Buffer.from(
        JSON.stringify({
          v: 1,
          event: 'vercel.proxy_response',
          ownerId: 'team_dummy',
          projectIds: ['prj_logstest'],
          timeRange: {
            start: '2026-10-07T12:00:00.000Z',
            end: '2026-10-07T13:00:00.000Z',
          },
          filter: '(NOT pathType:"background_func") AND (httpStatus >= 500)',
          order: 'desc',
          cursor: 'cursor_9',
          ...overrides,
        })
      ).toString('base64url');
    }

    it('continues with the identity from the cursor and a new limit', async () => {
      const calls = useEvents(page([requestEvent]));
      client.setArgv('logs', '--next', token(), '--limit', '5', '--json');

      expect(await logs(client)).toBe(0);
      expect(calls).toHaveLength(1);
      expect(calls[0].headers['x-vercel-observability-query-reason']).toBe(
        'cli/logs-requests'
      );
      expect(calls[0].query).toEqual({ teamId: 'team_dummy' });
      expect(calls[0].body).toMatchObject({
        event: 'vercel.proxy_response',
        scope: { ownerId: 'team_dummy', projectIds: ['prj_logstest'] },
        timeRange: {
          start: '2026-10-07T12:00:00.000Z',
          end: '2026-10-07T13:00:00.000Z',
        },
        filter: '(NOT pathType:"background_func") AND (httpStatus >= 500)',
        order: 'desc',
        limit: 5,
        cursor: 'cursor_9',
      });
      const lines = jsonLines();
      expect(lines[0]).toEqual({ type: 'request', data: requestEvent });
      expect(summaryOf(lines).timeRange).toEqual({
        start: '2026-10-07T12:00:00.000Z',
        end: '2026-10-07T13:00:00.000Z',
      });
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:requests', value: 'default' },
        { key: 'option:limit', value: '[REDACTED]' },
        { key: 'option:next', value: '[REDACTED]' },
        { key: 'flag:json', value: 'TRUE' },
      ]);
    });

    it('round-trips the summary token into the next request', async () => {
      const calls = useEvents(
        page([runtimeEvent], 'cursor_1'),
        page([runtimeEvent])
      );
      client.setArgv(
        'logs',
        '--query',
        'level:error',
        '--limit',
        '1',
        '--json'
      );
      expect(await logs(client)).toBe(0);
      const next = summaryOf(jsonLines()).pagination.next;

      client.setArgv('logs', '--next', next, '--json');
      expect(await logs(client)).toBe(0);
      expect(calls[1].body).toEqual({
        ...calls[0].body,
        limit: 100,
        cursor: 'cursor_1',
      });
    });

    it('preserves fractional millisecond bounds across --next continuation replay', async () => {
      const calls = useEvents(
        page([requestEvent], 'cursor_ms_1'),
        page([requestEvent])
      );
      client.setArgv(
        'logs',
        'requests',
        '--since',
        '2026-10-07T13:30:40.123Z',
        '--until',
        '2026-10-07T13:30:40.600Z',
        '--limit',
        '1',
        '--json'
      );
      expect(await logs(client)).toBe(0);
      const next = summaryOf(jsonLines()).pagination.next;

      client.setArgv('logs', '--next', next);
      expect(await logs(client)).toBe(0);
      expect(calls[0].body.timeRange).toEqual({
        start: '2026-10-07T13:30:40.123Z',
        end: '2026-10-07T13:30:40.600Z',
      });
      expect(calls[1].body.timeRange).toEqual({
        start: '2026-10-07T13:30:40.123Z',
        end: '2026-10-07T13:30:40.600Z',
      });
      expect(calls[1].body.cursor).toBe('cursor_ms_1');
      expect(stderr()).toMatch(/:40\.123 to .*:40\.600/);
    });

    it('uses the team in the cursor regardless of the link and current team', async () => {
      useProject({
        ...logsProject,
        id: 'prj_other',
        name: 'other-project',
        accountId: 'team_other',
      });
      const calls = useEvents(page([]));
      client.cwd = setupTmpDir();
      client.config.currentTeam = 'team_dummy';
      client.setArgv(
        'logs',
        '--next',
        token({ ownerId: 'team_other', projectIds: ['prj_other'] }),
        '--json'
      );

      expect(await logs(client)).toBe(0);
      expect(calls[0].query).toEqual({ teamId: 'team_other' });
      expect(calls[0].body.scope).toEqual({
        ownerId: 'team_other',
        projectIds: ['prj_other'],
      });
    });

    it('rejects an explicit --scope for a different team before the events query', async () => {
      const calls = useEvents(page([]));
      client.config.currentTeam = 'team_dummy';
      client.setArgv(
        'logs',
        '--scope',
        'dummy',
        '--next',
        token({ ownerId: 'team_other' })
      );

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain('belongs to a different team than --scope');
      expect(calls).toHaveLength(0);
    });

    it('accepts an explicit --scope that matches the cursor team', async () => {
      const calls = useEvents(page([]));
      client.config.currentTeam = 'team_dummy';
      client.setArgv('logs', '--scope', 'dummy', '--next', token(), '--json');

      expect(await logs(client)).toBe(0);
      expect(calls).toHaveLength(1);
    });

    it.each([
      ['--project', 'logs-test-project'],
      ['--deployment', 'dpl_123'],
      ['--environment', 'production'],
      ['--query', 'httpStatus:500'],
      ['--since', '1h'],
      ['--until', '10m'],
    ])('rejects %s with --next', async (flag, value) => {
      const calls = useEvents(page([]));
      client.setArgv('logs', '--next', token(), flag, value);

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain(`${flag} can't be combined with --next`);
      expect(calls).toHaveLength(0);
    });

    it('rejects a data source that does not match the cursor', async () => {
      const calls = useEvents(page([]));
      client.setArgv('logs', 'runtime', '--next', token());

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain('continues a requests query');
      expect(calls).toHaveLength(0);
    });

    it.each([
      ['null'],
      ['not-a-token'],
      [token({ v: 2 })],
      [token({ event: 'vercel.span' })],
      [token({ projectIds: [] })],
      [token({ timeRange: { start: 'soon', end: 'later' } })],
    ])('rejects malformed cursor %s as a JSON usage error', async value => {
      const calls = useEvents(page([]));
      client.setArgv('logs', '--next', value, '--json');

      expect(await logs(client)).toBe(2);
      expect(stdout()).toBe('');
      expect(jsonError()).toMatchObject({
        reason: 'invalid_arguments',
        message: expect.stringContaining('--next is not a valid cursor'),
      });
      expect(calls).toHaveLength(0);
    });

    it('rejects an empty --next', async () => {
      client.setArgv('logs', '--next', ' ');

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain('--next must not be empty.');
    });
  });

  describe('target selection', () => {
    it('resolves an explicit project within the linked team', async () => {
      const calls = useEvents(page([]));
      client.setArgv('logs', '--project', 'logs-test-project');

      expect(await logs(client)).toBe(0);
      expect(calls[0].body.scope).toEqual({
        ownerId: 'team_dummy',
        projectIds: ['prj_logstest'],
      });
    });

    it('fails when an explicit team conflicts with the linked team', async () => {
      const calls = useEvents(page([]));
      client.config.currentTeam = 'team_other';
      client.setArgv('logs', '--scope', 'other');

      expect(await logs(client)).toBe(1);
      expect(stderr()).toContain(
        'This directory is linked to a project in team'
      );
      expect(stderr()).toContain('--project <name>');
      expect(calls).toHaveLength(0);
    });

    it('allows a fully explicit target in another team', async () => {
      useProject({ ...logsProject, id: 'prj_other', name: 'other-project' });
      const calls = useEvents(page([]));
      client.config.currentTeam = 'team_other';
      client.setArgv('logs', '--scope', 'other', '--project', 'other-project');

      expect(await logs(client)).toBe(0);
      expect(calls[0].query).toEqual({ teamId: 'team_other' });
      expect(calls[0].body.scope).toEqual({
        ownerId: 'team_other',
        projectIds: ['prj_other'],
      });
    });

    it('explains how to select a target when unlinked', async () => {
      client.cwd = setupTmpDir();
      client.setArgv('logs', '--project', 'logs-test-project');

      expect(await logs(client)).toBe(1);
      const err = stderr();
      expect(err).toContain("Your codebase isn't linked to a project");
      expect(err).toContain('--scope <team> --project <name>');
      expect(err).toContain('--scope <team> --all');
    });

    it('rejects projects owned by a personal account', async () => {
      const cwd = setupTmpDir();
      await outputJSON(join(cwd, '.vercel/project.json'), {
        orgId: 'user_123',
        projectId: 'prj_logstest',
      });
      client.cwd = cwd;
      client.setArgv('logs');

      expect(await logs(client)).toBe(1);
      expect(stderr()).toContain('team-owned projects only');
    });

    it.each([
      false,
      true,
    ])('selects the explicit project from a multi-project repository link (non-interactive=%s)', async nonInteractive => {
      const cwd = setupTmpDir();
      await outputJSON(join(cwd, '.vercel/repo.json'), {
        remoteName: 'origin',
        projects: [
          {
            id: 'prj_a',
            name: 'app-a',
            directory: 'apps/a',
            orgId: 'team_dummy',
          },
          {
            id: 'prj_b',
            name: 'app-b',
            directory: 'apps/b',
            orgId: 'team_dummy',
          },
        ],
      });
      useProject({ ...logsProject, id: 'prj_b', name: 'app-b' });
      const select = vi.spyOn(client.input, 'select');
      const calls = useEvents(page([]));
      client.cwd = cwd;
      client.nonInteractive = nonInteractive;
      client.setArgv('logs', '--project', 'app-b', '--json');

      expect(await logs(client)).toBe(0);
      expect(select).not.toHaveBeenCalled();
      expect(calls[0].body.scope).toEqual({
        ownerId: 'team_dummy',
        projectIds: ['prj_b'],
      });
    });

    it('uses VERCEL_ORG_ID and VERCEL_PROJECT_ID as a link', async () => {
      process.env.VERCEL_ORG_ID = 'team_dummy';
      process.env.VERCEL_PROJECT_ID = 'prj_logstest';
      client.cwd = setupTmpDir();
      const calls = useEvents(page([]));
      client.setArgv('logs');

      expect(await logs(client)).toBe(0);
      expect(calls[0].body.scope.projectIds).toEqual(['prj_logstest']);
    });

    it('reports an incomplete environment link', async () => {
      process.env.VERCEL_ORG_ID = 'team_dummy';
      client.setArgv('logs');

      expect(await logs(client)).toBe(1);
      expect(stderr()).toContain('you forgot to specify `VERCEL_PROJECT_ID`');
    });

    it('rejects a deployment from another project', async () => {
      client.scenario.get('/v13/deployments/:id', (_req, res) => {
        res.json({ id: 'dpl_123', projectId: 'prj_elsewhere' });
      });
      useProject({ ...logsProject, id: 'prj_elsewhere', name: 'elsewhere' });
      client.setArgv(
        'logs',
        '--deployment',
        'dpl_123',
        '--project',
        'logs-test-project'
      );

      expect(await logs(client)).toBe(1);
      expect(stderr()).toContain(
        'Deployment dpl_123 does not belong to project logs-test-project'
      );
    });
  });

  describe('lookups', () => {
    /** Records each API path the command requests, in order. */
    function trackRequests() {
      const paths: string[] = [];
      const fetch = client.fetch.bind(client);
      vi.spyOn(client, 'fetch').mockImplementation((url, opts) => {
        paths.push(new URL(url, 'https://api.test').pathname);
        return fetch(url, opts);
      });
      return paths;
    }

    function useDeployment(projectId = 'prj_logstest') {
      client.scenario.get('/v13/deployments/:id', (_req, res) => {
        res.json({ id: 'dpl_123', projectId });
      });
    }

    function linkTo(projectId: string) {
      useUnknownProject();
      const cwd = setupTmpDir();
      return outputJSON(join(cwd, '.vercel/project.json'), {
        orgId: 'team_dummy',
        projectId,
      }).then(() => {
        client.cwd = cwd;
      });
    }

    it('sends only the query for a linked project with JSON output', async () => {
      const paths = trackRequests();
      const calls = useEvents(page([runtimeEvent]));
      client.setArgv('logs', '--json');

      expect(await logs(client)).toBe(0);
      expect(paths).toEqual(['/v1/observability/events']);
      expect(calls[0].body.scope).toEqual({
        ownerId: 'team_dummy',
        projectIds: ['prj_logstest'],
      });
    });

    it('sends only the deployment lookup and the query for --deployment with JSON output', async () => {
      useDeployment();
      const paths = trackRequests();
      const calls = useEvents(page([]));
      client.setArgv('logs', '--deployment', 'dpl_123', '--json');

      expect(await logs(client)).toBe(0);
      expect(paths).toEqual([
        '/v13/deployments/dpl_123',
        '/v1/observability/events',
      ]);
      expect(calls[0].body.scope.projectIds).toEqual(['prj_logstest']);
      expect(calls[0].body.filter).toBe('(deploymentId:"dpl_123")');
    });

    it('looks up a project name before the query', async () => {
      const paths = trackRequests();
      useEvents(page([]));
      client.setArgv('logs', '--project', 'logs-test-project', '--json');

      expect(await logs(client)).toBe(0);
      expect(paths).toEqual([
        '/v9/projects/logs-test-project',
        '/v1/observability/events',
      ]);
    });

    it('reports a missing linked project when the query is rejected', async () => {
      await linkTo('prj_deleted');
      const paths = trackRequests();
      useEvents((_call, _index, res) =>
        apiError(res, 403, { code: 'forbidden', message: 'Forbidden' })
      );
      client.setArgv('logs', '--json', '--follow');

      expect(await logs(client)).toBe(1);
      expect(stdout()).toBe('');
      expect(jsonError()).toMatchObject({
        reason: 'project_not_found',
        message: expect.stringContaining(
          'The linked project prj_deleted was not found under'
        ),
      });
      expect(paths.slice(0, 2)).toEqual([
        '/v1/observability/events',
        '/v9/projects/prj_deleted',
      ]);
    });

    it('reports the query error when the project exists', async () => {
      useEvents((_call, _index, res) =>
        apiError(res, 400, {
          code: 'bad_request',
          message: 'Invalid events request',
        })
      );
      client.setArgv('logs', '--json', '--follow');

      expect(await logs(client)).toBe(1);
      const lines = jsonLines();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ type: 'warning', reason: 'deprecated' });
      expect(jsonError()).toMatchObject({ reason: 'api_error' });
    });

    it('prints the team and project names for human output', async () => {
      useEvents(page([runtimeEvent]));
      client.setArgv('logs');

      expect(await logs(client)).toBe(0);
      expect(stderr()).toMatch(/Runtime logs for \S+\/logs-test-project/);
    });

    it('checks the project before the query in human output', async () => {
      await linkTo('prj_deleted');
      const paths = trackRequests();
      const calls = useEvents(page([]));
      client.setArgv('logs');

      expect(await logs(client)).toBe(1);
      expect(stderr()).toContain(
        'The linked project prj_deleted was not found under'
      );
      // No query is left running, retry backoff included.
      expect(calls).toHaveLength(0);
      expect(paths).not.toContain('/v1/observability/events');
    });

    it('reports a missing deployment with the team slug', async () => {
      client.scenario.get('/v13/deployments/:id', (_req, res) => {
        res.status(404).json({ error: { code: 'not_found' } });
      });
      const calls = useEvents(page([]));
      client.setArgv('logs', '--deployment', 'dpl_missing', '--json');

      expect(await logs(client)).toBe(1);
      expect(jsonError()).toMatchObject({
        reason: 'not_found',
        message: expect.stringMatching(
          /^Deployment not found: dpl_missing under (?!team_)\S+$/
        ),
      });
      expect(calls).toHaveLength(0);
    });
  });

  describe('arguments and migration', () => {
    /** Resolves any deployment ID or host to `dpl_123` in the logs project. */
    function useDeployment() {
      const requested: string[] = [];
      client.scenario.get('/v13/deployments/:id', (req, res) => {
        requested.push(req.params.id);
        res.json({ id: 'dpl_123', projectId: 'prj_logstest' });
      });
      return requested;
    }

    it.each<[string[], string, string]>([
      [['dpl_123'], 'dpl_123', '--deployment dpl_123'],
      [
        ['https://my-app.vercel.app'],
        'my-app.vercel.app',
        '--deployment my-app.vercel.app',
      ],
      [['-d', 'dpl_123'], 'dpl_123', '--deployment dpl_123'],
      [['requests', 'dpl_123'], 'dpl_123', '--deployment dpl_123'],
    ])('runs deployment positional %j as --deployment with a deprecation warning', async (args, lookup, flag) => {
      const requested = useDeployment();
      const calls = useEvents(page([]));
      client.setArgv('logs', ...args);

      expect(await logs(client)).toBe(0);
      expect(requested).toEqual([lookup]);
      expect(calls).toHaveLength(1);
      expect(calls[0].body.filter).toContain('(deploymentId:"dpl_123")');
      expect(stderr()).toContain(
        `Passing a deployment as an argument is deprecated. Use ${flag}.`
      );
      expect(stderr()).not.toContain(`vercel logs ${flag}`);
    });

    it('prints the positional deployment deprecation as a JSON warning line', async () => {
      useDeployment();
      useEvents(page([runtimeEvent]));
      client.setArgv('logs', 'dpl_123', '--json');

      expect(await logs(client)).toBe(0);
      const lines = jsonLines();
      expect(lines.map(line => line.type)).toEqual([
        'warning',
        'log',
        'summary',
      ]);
      expect(lines[0]).toMatchObject({
        reason: 'deprecated',
        message:
          'Passing a deployment as an argument is deprecated. Use --deployment dpl_123.',
      });
      expect(stderr()).toBe('');
    });

    it('warns for both --follow and a positional deployment', async () => {
      useDeployment();
      const calls = useEvents(page([runtimeEvent]));
      client.setArgv('logs', 'my-app.vercel.app', '--follow');

      expect(await logs(client)).toBe(0);
      expect(calls).toHaveLength(1);
      expect(stderr()).toContain('--follow is deprecated');
      expect(stderr()).toContain(
        'Passing a deployment as an argument is deprecated.'
      );
    });

    it('rejects a positional deployment combined with --deployment', async () => {
      const calls = useEvents(page([]));
      client.setArgv('logs', 'dpl_123', '--deployment', 'dpl_456');

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain(
        'Pass the deployment once, with --deployment.'
      );
      expect(calls).toHaveLength(0);
    });

    it('rejects a positional deployment combined with --next', async () => {
      const calls = useEvents(page([]));
      client.setArgv('logs', 'dpl_123', '--next', 'cursor');

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain(
        "A deployment argument can't be combined with --next"
      );
      expect(calls).toHaveLength(0);
    });

    it('names the deployment argument when it belongs to another project', async () => {
      client.scenario.get('/v13/deployments/:id', (_req, res) => {
        res.json({ id: 'dpl_123', projectId: 'prj_elsewhere' });
      });
      useProject({ ...logsProject, id: 'prj_elsewhere', name: 'elsewhere' });
      client.setArgv('logs', 'dpl_123', '--project', 'logs-test-project');

      expect(await logs(client)).toBe(1);
      expect(stderr()).toContain(
        'Deployment dpl_123 does not belong to project logs-test-project. Remove the deployment argument or --project.'
      );
    });

    it('rejects more than one positional argument', async () => {
      const calls = useEvents(page([]));
      client.setArgv('logs', 'dpl_123', 'dpl_456');

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain('logs --deployment dpl_123');
      expect(stderr()).not.toContain('is deprecated');
      expect(calls).toHaveLength(0);
    });

    it('shell-quotes a positional deployment in the suggested command', async () => {
      useDeployment();
      useEvents(page([]));
      client.setArgv('logs', 'dpl_x;touch /tmp/marker');

      expect(await logs(client)).toBe(0);
      expect(stderr()).toContain("Use --deployment 'dpl_x;touch /tmp/marker'.");
      expect(stderr()).not.toContain('--deployment dpl_x;touch');
    });

    it('lists the data sources for an unknown source', async () => {
      client.setArgv('logs', 'runtiem');

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain(
        'Unknown data source "runtiem". Use runtime, requests, or function-invocations.'
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:runtime', value: 'default' },
        { key: 'argument:positional', value: 'unknown' },
      ]);
    });

    it('records the kind of a positional deployment without its value', async () => {
      useDeployment();
      useEvents(page([]));
      client.setArgv('logs', 'dpl_123');

      expect(await logs(client)).toBe(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:runtime', value: 'default' },
        { key: 'argument:positional', value: 'deployment' },
      ]);
    });

    it('records removed options by name only', async () => {
      useEvents(page([]));
      client.setArgv('logs', '--level', 'error', '--request-id', 'secret-id');

      expect(await logs(client)).toBe(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:runtime', value: 'default' },
        { key: 'option:request-id', value: 'removed' },
        { key: 'option:level', value: 'removed' },
      ]);
    });

    it('records the removed -j shorthand', async () => {
      client.setArgv('logs', '-j');

      expect(await logs(client)).toBe(2);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'option:j', value: 'removed' },
      ]);
    });

    it.each([
      [['--search', 'error'], '--search was replaced by --query'],
      [['--source', 'serverless'], "--query 'source:function'"],
      [['--source', 'requests'], "--query 'source:<value>'"],
      [['--source', 'static'], 'Static and CDN traffic is in'],
      [['--source', 'edge-middleware'], "--query 'source:<value>'"],
      [['--branch', 'main'], '--branch is no longer supported'],
      [['--expand'], 'Full runtime messages are shown by default'],
      // A removed option without an exact translation wins over the others.
      [
        ['--source', 'serverless', '--level', 'error', '--no-follow'],
        "--source was removed. Use `vercel logs --query 'source:function'`.",
      ],
      // Values that the old options didn't accept, or that can't be embedded
      // in a command.
      [['--level', 'verbose'], "--query 'level:verbose'"],
      [['--level', 'error;rm'], "--query 'level:error'"],
      [['--request-id', 'a b'], `--query 'requestId:"<request-id>"'`],
      [['--request-id', ''], `--query 'requestId:"<request-id>"'`],
      [['--status-code', '5XX0'], "logs requests --query 'httpStatus:500'"],
      [['--status-code', 'error'], "logs requests --query 'httpStatus:500'"],
      // Filters that the selected data source can't use.
      [['requests', '--level', 'error'], "logs --query 'level:error'"],
      [
        ['runtime', '--status-code', '500'],
        "logs requests --query 'httpStatus:500'",
      ],
      [
        ['--level', 'error', '--status-code', '500'],
        "logs --query 'level:error'",
      ],
    ])('explains the replacement for %j', async (args, message) => {
      const calls = useEvents(page([]));
      client.setArgv('logs', ...args);

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain(message);
      expect(stderr()).not.toContain('It was ignored.');
      expect(stderr()).not.toContain('instead. Use that command next time.');
      expect(calls).toHaveLength(0);
    });

    it.each([
      ['--no-follow'],
      ['--no-branch'],
    ])('ignores %s with a warning and runs the query', async flag => {
      const calls = useEvents(page([runtimeEvent]));
      client.setArgv('logs', flag);

      expect(await logs(client)).toBe(0);
      expect(calls).toHaveLength(1);
      expect(calls[0].body.event).toBe('vercel.log');
      expect(calls[0].body.filter).toBeUndefined();
      expect(stderr()).toContain(
        `${flag} was removed and has no effect. It was ignored.`
      );
      expect(stderr()).not.toContain('Remove it from the command.');
      expect(stdout()).toContain('Error: boom');
    });

    it.each([
      {
        args: ['--level', 'error'],
        event: 'vercel.log',
        filter: '(level:error)',
        warning:
          "--level was removed. Running `vercel logs --query 'level:error'` instead. Use that command next time.",
      },
      {
        args: ['--level', 'error', '--level', 'warning'],
        event: 'vercel.log',
        filter: '(level:(error OR warning))',
        warning: "`vercel logs --query 'level:(error OR warning)'`",
      },
      {
        args: ['--request-id', 'iad1::abc-123'],
        event: 'vercel.log',
        filter: '(requestId:"iad1::abc-123")',
        warning:
          '--request-id was removed. Running `vercel logs --query \'requestId:"iad1::abc-123"\'` instead.',
      },
      {
        args: ['requests', '--request-id', 'abc-123'],
        event: 'vercel.proxy_response',
        filter: '(NOT pathType:"background_func") AND (requestId:"abc-123")',
        warning: '`vercel logs requests --query \'requestId:"abc-123"\'`',
      },
      {
        args: ['--status-code', '5xx'],
        event: 'vercel.proxy_response',
        filter:
          '(NOT pathType:"background_func") AND (httpStatus >= 500 AND httpStatus < 600)',
        warning:
          "--status-code was removed. Running `vercel logs requests --query 'httpStatus >= 500 AND httpStatus < 600'` instead.",
      },
      {
        args: ['--status-code', '404'],
        event: 'vercel.proxy_response',
        filter: '(NOT pathType:"background_func") AND (httpStatus:404)',
        warning: "`vercel logs requests --query 'httpStatus:404'`",
      },
      {
        args: ['requests', '--status-code', '502', '--request-id', 'abc'],
        event: 'vercel.proxy_response',
        filter:
          '(NOT pathType:"background_func") AND ((requestId:"abc") AND (httpStatus:502))',
        warning:
          '--request-id and --status-code were removed. Running `vercel logs requests --query \'(requestId:"abc") AND (httpStatus:502)\'` instead.',
      },
    ])('runs $args as the equivalent --query', async ({
      args,
      event,
      filter,
      warning,
    }) => {
      const calls = useEvents(page([]));
      client.setArgv('logs', ...args);

      expect(await logs(client)).toBe(0);
      expect(calls).toHaveLength(1);
      expect(calls[0].body.event).toBe(event);
      expect(calls[0].body.filter).toBe(filter);
      expect(stderr()).toContain(warning);
      expect(stderr()).not.toContain('was removed. Use');
    });

    it('joins a removed filter option and --query with AND', async () => {
      const calls = useEvents(page([]));
      client.setArgv(
        'logs',
        '--level',
        'error',
        '--query',
        'service:api OR service:web'
      );

      expect(await logs(client)).toBe(0);
      expect(calls[0].body.filter).toBe(
        '((level:error) AND (service:api OR service:web))'
      );
      expect(stderr()).toContain(
        "Running `vercel logs --query '(level:error) AND (service:api OR service:web)'` instead."
      );
    });

    it('quotes a --query with single quotes in the suggested command', async () => {
      const calls = useEvents(page([]));
      client.setArgv('logs', '--level', 'error', '--query', "message:it's");

      expect(await logs(client)).toBe(0);
      expect(calls[0].body.filter).toBe("((level:error) AND (message:it's))");
      expect(stderr()).toContain(
        "`vercel logs --query '(level:error) AND (message:it'\\''s)'`"
      );
    });

    it('keeps the target, time, limit, and output options in the suggested command', async () => {
      const calls = useEvents(page([]));
      client.setArgv(
        'logs',
        '--project',
        'logs-test-project',
        '--environment',
        'production',
        '--since',
        '2h',
        '--level',
        'error',
        '--limit',
        '5',
        '--json'
      );

      expect(await logs(client)).toBe(0);
      expect(calls[0].body.filter).toBe(
        '(environment:"production") AND (level:error)'
      );
      expect(jsonLines()[0]).toMatchObject({
        type: 'warning',
        reason: 'deprecated',
        message:
          "--level was removed. Running `vercel logs --project logs-test-project --environment production --since 2h --limit 5 --json --query 'level:error'` instead. Use that command next time.",
      });
    });

    it('names a positional deployment with --deployment in the suggested command', async () => {
      useDeployment();
      const calls = useEvents(page([]));
      client.setArgv('logs', 'dpl_123', '--level', 'error');

      expect(await logs(client)).toBe(0);
      expect(calls[0].body.filter).toBe(
        '(deploymentId:"dpl_123") AND (level:error)'
      );
      expect(stderr()).toContain(
        "Running `vercel logs --deployment dpl_123 --query 'level:error'` instead."
      );
    });

    it('leaves the token and deprecated options out of the suggested command', async () => {
      useEvents(page([]));
      client.setArgv(
        'logs',
        'requests',
        '--token',
        'vca_secret_value',
        '--follow',
        '--status-code',
        '500',
        '--format',
        'json'
      );

      expect(await logs(client)).toBe(0);
      const warning = jsonLines().find(
        line =>
          line.type === 'warning' && line.message.includes('--status-code')
      );
      expect(warning?.message).toContain(
        "Running `vercel logs requests --format json --query 'httpStatus:500'` instead."
      );
      expect(stdout()).not.toContain('vca_secret_value');
      expect(stderr()).not.toContain('vca_secret_value');
    });

    it('runs the suggested command with the same filter', async () => {
      const calls = useEvents(page([]), page([]));
      client.setArgv('logs', '--status-code', '5xx', '--query', 'route:/api');
      expect(await logs(client)).toBe(0);

      client.setArgv(
        'logs',
        'requests',
        '--query',
        '(httpStatus >= 500 AND httpStatus < 600) AND (route:/api)'
      );
      expect(await logs(client)).toBe(0);

      expect(calls).toHaveLength(2);
      expect(calls[0].body.event).toBe(calls[1].body.event);
      expect(calls[0].body.filter).toBe(calls[1].body.filter);
    });

    it('keeps --query must not be empty with a removed filter option', async () => {
      const calls = useEvents(page([]));
      client.setArgv('logs', '--level', 'error', '--query', ' ');

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain('--query must not be empty.');
      expect(calls).toHaveLength(0);
    });

    it('rejects a removed filter option with --next', async () => {
      const calls = useEvents(page([]));
      client.setArgv('logs', '--level', 'error', '--next', 'abc');

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain(
        "--level can't be combined with --next. The cursor keeps the original target, filter, and time window."
      );
      expect(calls).toHaveLength(0);
    });

    it('prints removed-option warnings as JSON warning lines', async () => {
      const calls = useEvents(page([runtimeEvent]));
      client.setArgv('logs', '--level', 'error', '--no-follow', '--json');

      expect(await logs(client)).toBe(0);
      expect(calls[0].body.filter).toBe('(level:error)');
      const lines = jsonLines();
      expect(lines.map(line => line.type)).toEqual([
        'warning',
        'warning',
        'log',
        'summary',
      ]);
      expect(lines[0]).toEqual({
        type: 'warning',
        reason: 'deprecated',
        message: '--no-follow was removed and has no effect. It was ignored.',
      });
      expect(lines[1]).toMatchObject({
        type: 'warning',
        reason: 'deprecated',
        message: expect.stringContaining(
          "Running `vercel logs --json --query 'level:error'` instead."
        ),
      });
      expect(stderr()).toBe('');
    });

    it('reports a removed option without a translation as a JSON error', async () => {
      client.setArgv('logs', '--source', 'requests', '--json');

      expect(await logs(client)).toBe(2);
      expect(stdout()).toBe('');
      expect(jsonError()).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
        message: expect.stringContaining('--source was removed.'),
      });
    });

    it('warns for deprecated --follow and runs the bounded query', async () => {
      const calls = useEvents(page([runtimeEvent]));
      client.setArgv('logs', '--follow');

      expect(await logs(client)).toBe(0);
      expect(calls).toHaveLength(1);
      expect(stderr()).toContain('--follow is deprecated');
    });

    it('prints the --follow deprecation as a JSON warning line', async () => {
      useEvents(page([runtimeEvent]));
      client.setArgv('logs', '--follow', '--json');

      expect(await logs(client)).toBe(0);
      const lines = jsonLines();
      expect(lines.map(line => line.type)).toEqual([
        'warning',
        'log',
        'summary',
      ]);
      expect(lines[0]).toMatchObject({
        reason: 'deprecated',
        message: expect.stringContaining('--follow is deprecated'),
      });
      expect(stderr()).toBe('');
    });

    it('reports usage errors as one JSON error document', async () => {
      client.setArgv('logs', 'runtiem', '--json');

      expect(await logs(client)).toBe(2);
      expect(stdout()).toBe('');
      expect(jsonError()).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
        message: expect.stringContaining('Unknown data source "runtiem"'),
      });
    });

    it('reports parse errors as JSON when --format json is requested', async () => {
      client.setArgv('logs', '--unknown-flag', '--format', 'json');

      expect(await logs(client)).toBe(2);
      expect(stdout()).toBe('');
      expect(jsonError()).toMatchObject({ reason: 'invalid_arguments' });
    });

    it('reports unknown options as a JSON error document', async () => {
      client.setArgv('logs', '--unknown-flag', '--json');

      expect(await logs(client)).toBe(2);
      expect(stdout()).toBe('');
      expect(jsonError()).toMatchObject({ reason: 'invalid_arguments' });
    });

    it('reports target errors as JSON without progress on stderr', async () => {
      client.cwd = setupTmpDir();
      client.setArgv('logs', '--json');

      expect(await logs(client)).toBe(1);
      expect(stdout()).toBe('');
      expect(jsonError()).toMatchObject({
        status: 'error',
        reason: 'not_linked',
      });
    });

    it('does not warn about --follow when it is not supplied', async () => {
      useEvents(page([]));
      client.setArgv('logs');

      expect(await logs(client)).toBe(0);
      expect(stderr()).not.toContain('--follow');
    });
  });

  describe('telemetry', () => {
    it('records the effective source and filter presence without contents', async () => {
      useEvents(page([]));
      client.setArgv('logs', '--query', 'requestId:"secret"', '--json');

      expect(await logs(client)).toBe(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:runtime', value: 'default' },
        { key: 'option:query', value: '[REDACTED]' },
        { key: 'flag:json', value: 'TRUE' },
      ]);
    });

    it('records an explicit requests source', async () => {
      useEvents(page([]));
      client.setArgv('logs', 'requests');

      expect(await logs(client)).toBe(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:requests', value: 'requests' },
      ]);
    });

    it('records an explicit function-invocations source', async () => {
      useEvents(page([]));
      client.setArgv('logs', 'function-invocations');

      expect(await logs(client)).toBe(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:function-invocations',
          value: 'function-invocations',
        },
      ]);
    });
  });

  describe('team-wide (--all)', () => {
    it('documents -a, --all and projectId in help for logs and all data sources', async () => {
      for (const argv of [
        ['logs', '--help'],
        ['logs', 'runtime', '--help'],
        ['logs', 'requests', '--help'],
        ['logs', 'function-invocations', '--help'],
      ]) {
        client.stderr.getFullOutput();
        client.setArgv(...argv);
        expect(await logs(client)).toBe(0);
        const output = stripAnsi(stderr());
        expect(output).toContain('-a, --all');
        expect(output).toContain('Query across all projects in the team');
        expect(output).toContain('--all queries every project in the team');
        expect(output).toContain('projectId');
      }
    });

    it.each<[string[], string, string, string, { key: string; value: string }]>(
      [
        [
          ['--all'],
          'vercel.log',
          'cli/team-logs-runtime',
          'log',
          { key: 'subcommand:runtime', value: 'default' },
        ],
        [
          ['-a'],
          'vercel.log',
          'cli/team-logs-runtime',
          'log',
          { key: 'subcommand:runtime', value: 'default' },
        ],
        [
          ['requests', '--all'],
          'vercel.proxy_response',
          'cli/team-logs-requests',
          'request',
          { key: 'subcommand:requests', value: 'requests' },
        ],
        [
          ['function-invocations', '--all'],
          'vercel.function_invocation',
          'cli/team-logs-function-invocations',
          'invocation',
          {
            key: 'subcommand:function-invocations',
            value: 'function-invocations',
          },
        ],
      ]
    )('queries owner-wide without projectIds for %j in JSON mode', async (args, expectedEvent, expectedReason, expectedType, subcommandEvent) => {
      const sample =
        expectedType === 'log'
          ? runtimeEvent
          : expectedType === 'request'
            ? { ...requestEvent, projectId: 'prj_logstest' }
            : invocationEvent;
      const calls = useEvents(page([sample]));
      client.setArgv('logs', ...args, '--json');

      expect(await logs(client)).toBe(0);
      expect(calls).toHaveLength(1);
      expect(calls[0].query).toEqual({ teamId: 'team_dummy' });
      expect(calls[0].headers['x-vercel-observability-query-reason']).toBe(
        expectedReason
      );
      expect(calls[0].body.event).toBe(expectedEvent);
      expect(calls[0].body.scope).toEqual({ ownerId: 'team_dummy' });
      expect(calls[0].body.scope).not.toHaveProperty('projectIds');
      expect(calls[0].body.select).toContain('projectId');

      const lines = jsonLines();
      expect(lines[0]).toEqual({ type: expectedType, data: sample });
      expect(summaryOf(lines).recordsReturned).toBe(1);
      expect(stderr()).toBe('');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        subcommandEvent,
        { key: 'flag:all', value: 'TRUE' },
        { key: 'flag:json', value: 'TRUE' },
      ]);
    });

    it('makes no project or team lookups for --all --json in a linked directory', async () => {
      const paths: string[] = [];
      const fetch = client.fetch.bind(client);
      vi.spyOn(client, 'fetch').mockImplementation((url, opts) => {
        paths.push(new URL(url, 'https://api.test').pathname);
        return fetch(url, opts);
      });
      useEvents(page([runtimeEvent]));
      client.setArgv('logs', '--all', '--json');

      expect(await logs(client)).toBe(0);
      expect(paths).toContain('/v1/observability/events');
      expect(
        paths.filter(
          p => p.startsWith('/v9/projects/') || p.startsWith('/teams/')
        )
      ).toEqual([]);
    });

    it('sets filesystemOnlyRepoDiscovery during --all resolution', async () => {
      useEvents(page([]));
      client.filesystemOnlyRepoDiscovery = undefined;
      client.setArgv('logs', '--all', '--json');

      expect(await logs(client)).toBe(0);
      expect(client.filesystemOnlyRepoDiscovery).toBe(true);
    });

    it('renders the PROJECT column with resolved names and ID fallback for runtime logs', async () => {
      client.scenario.get('/v9/projects/:id', (req, res) => {
        if (req.params.id === 'prj_logstest') {
          res.json(logsProject);
          return;
        }
        res.status(404).json({ error: { code: 'not_found' } });
      });
      useEvents(
        page([
          runtimeEvent,
          {
            ...runtimeEvent,
            projectId: 'prj_deleted',
            message: 'from deleted project',
          },
        ])
      );
      client.setArgv('logs', '--all', '--environment', 'production');

      expect(await logs(client)).toBe(0);
      expect(stderr()).toMatch(
        /Runtime logs for \S+ \(all projects, environment production\)/
      );
      const out = stdout();
      expect(out).toMatch(/TIME\s+PROJECT\s+LEVEL\s+SERVICE\/SOURCE\s+MESSAGE/);
      expect(out).toMatch(
        /logs-test-project\s+error\s+serverless\s+Error: boom/
      );
      expect(out).toMatch(
        /prj_deleted\s+error\s+serverless\s+from deleted project/
      );
    });

    it('widens the PROJECT column dynamically for long project names and aligns multi-line messages', async () => {
      const longName = 'my-enterprise-billing-service'; // 29 chars
      client.reset();
      useUser();
      useTeams('team_dummy');
      client.cwd = linkedFixture;
      client.scenario.get('/v9/projects/:id', (req, res) => {
        if (req.params.id === 'prj_long') {
          res.json({ ...logsProject, id: 'prj_long', name: longName });
          return;
        }
        res.status(404).json({ error: { code: 'not_found' } });
      });

      useEvents(
        page([
          {
            ...runtimeEvent,
            projectId: 'prj_long',
            message: 'first line\nsecond line',
          },
        ])
      );
      client.setArgv('logs', '--all');
      expect(await logs(client)).toBe(0);

      const lines = stripAnsi(stdout()).trimEnd().split('\n');
      expect(lines).toHaveLength(3);
      const headerMsgCol = lines[0].indexOf('MESSAGE');
      const firstMsgCol = lines[1].indexOf('first line');
      const secondMsgCol = lines[2].indexOf('second line');
      expect(firstMsgCol).toBe(headerMsgCol);
      expect(secondMsgCol).toBe(headerMsgCol);
      expect(lines[0].indexOf('LEVEL') - lines[0].indexOf('PROJECT')).toBe(
        longName.length + 2
      );
    });

    it('caps dynamic PROJECT width at 32 chars for prj_ IDs and keeps longer names lossless', async () => {
      const fullProjectId = 'prj_0123456789abcdef0123456789ab'; // 32 chars
      const overCapName =
        'this-project-name-is-definitely-longer-than-32-chars';
      client.reset();
      useUser();
      useTeams('team_dummy');
      client.cwd = linkedFixture;
      client.scenario.get('/v9/projects/:id', (req, res) => {
        if (req.params.id === 'prj_overcap') {
          res.json({ ...logsProject, id: 'prj_overcap', name: overCapName });
          return;
        }
        res.status(404).json({ error: { code: 'not_found' } });
      });

      useEvents(
        page([
          {
            ...runtimeEvent,
            projectId: fullProjectId,
            message: 'id line one\nid line two',
          },
          {
            ...runtimeEvent,
            projectId: 'prj_overcap',
            message: 'over cap message',
          },
        ])
      );
      client.setArgv('logs', '--all');
      expect(await logs(client)).toBe(0);

      const lines = stripAnsi(stdout()).trimEnd().split('\n');
      expect(lines).toHaveLength(4);
      expect(lines[0].indexOf('LEVEL') - lines[0].indexOf('PROJECT')).toBe(
        32 + 2
      );
      const headerMsgCol = lines[0].indexOf('MESSAGE');
      expect(lines[1].indexOf('id line one')).toBe(headerMsgCol);
      expect(lines[2].indexOf('id line two')).toBe(headerMsgCol);
      expect(lines[1]).toContain(fullProjectId);
      expect(lines[3]).toContain(overCapName);
    });

    it('sanitizes newlines and ANSI sequences in project names from the API', async () => {
      client.reset();
      useUser();
      useTeams('team_dummy');
      client.cwd = linkedFixture;
      client.scenario.get('/v9/projects/prj_other', (_req, res) => {
        res.json({
          ...logsProject,
          id: 'prj_other',
          name: 'evil\nname\u001b[31m',
        });
      });
      useEvents(page([{ ...runtimeEvent, projectId: 'prj_other' }]));
      client.setArgv('logs', '--all');

      expect(await logs(client)).toBe(0);
      expect(stripAnsi(stdout()).split('\n')[1]).toMatch(
        /\s{2}evil\\nname\s+error/
      );
    });

    it('sanitizes ANSI escape sequences and control characters in a fallback linked orgId', async () => {
      const cwd = setupTmpDir();
      await outputJSON(join(cwd, '.vercel/project.json'), {
        orgId: 'team_evil\n\u001b[31m',
        projectId: 'prj_logstest',
      });
      useEvents(page([]));
      client.cwd = cwd;
      client.setArgv('logs', '--all');

      expect(await logs(client)).toBe(0);
      const err = stderr();
      expect(err).not.toContain('\u001b[31m');
      expect(stripAnsi(err)).toMatch(
        /Runtime logs for team_evil\\n \(all projects\), /
      );
    });

    it('renders the PROJECT column for team-wide requests', async () => {
      const reqCalls = useEvents(
        page([{ ...requestEvent, projectId: 'prj_logstest' }])
      );
      client.setArgv('logs', 'requests', '--all');

      expect(await logs(client)).toBe(0);
      expect(reqCalls[0].body.scope).toEqual({ ownerId: 'team_dummy' });
      expect(stderr()).toMatch(/CDN requests for \S+ \(all projects\)/);
      expect(stdout()).toMatch(
        /TIME\s+PROJECT\s+STATUS\s+METHOD\s+CACHE\s+REQUEST ID\s+HOST AND PATH/
      );
      expect(stdout()).toContain('logs-test-project');
    });

    it('renders the PROJECT column and includes projectId in text select for team-wide function-invocations', async () => {
      const invCalls = useEvents(page([invocationEvent]));
      client.setArgv('logs', 'function-invocations', '--all');

      expect(await logs(client)).toBe(0);
      expect(invCalls[0].body.scope).toEqual({ ownerId: 'team_dummy' });
      expect(invCalls[0].body.select).toContain('projectId');
      expect(stderr()).toMatch(/Function invocations for \S+ \(all projects\)/);
      expect(stdout()).toMatch(
        /TIME\s+PROJECT\s+STATUS\s+METHOD\s+DURATION\s+PATH TYPE\s+REQUEST ID\s+HOST AND PATH/
      );
      expect(stdout()).toContain('logs-test-project');
    });

    it('allows --scope to override a linked directory in another team', async () => {
      const calls = useEvents(page([]));
      client.config.currentTeam = 'team_other';
      client.setArgv('logs', '--all', '--scope', 'other', '--json');

      expect(await logs(client)).toBe(0);
      expect(calls[0].query).toEqual({ teamId: 'team_other' });
      expect(calls[0].body.scope).toEqual({ ownerId: 'team_other' });
    });

    it('uses VERCEL_ORG_ID alone without requiring VERCEL_PROJECT_ID', async () => {
      process.env.VERCEL_ORG_ID = 'team_dummy';
      client.cwd = setupTmpDir();
      const calls = useEvents(page([]));
      client.setArgv('logs', '--all', '--json');

      expect(await logs(client)).toBe(0);
      expect(calls[0].body.scope).toEqual({ ownerId: 'team_dummy' });
    });

    it('resolves the current team when unlinked', async () => {
      const calls = useEvents(page([]));
      client.cwd = setupTmpDir();
      client.config.currentTeam = 'team_dummy';
      client.setArgv('logs', '--all', '--json');

      expect(await logs(client)).toBe(0);
      expect(calls[0].query).toEqual({ teamId: 'team_dummy' });
      expect(calls[0].body.scope).toEqual({ ownerId: 'team_dummy' });
    });

    it("resolves the account's default team when unlinked", async () => {
      Object.assign(user, {
        version: 'northstar',
        defaultTeamId: 'team_dummy',
      });
      const calls = useEvents(page([]));
      client.cwd = setupTmpDir();
      client.setArgv('logs', '--all', '--json');

      expect(await logs(client)).toBe(0);
      expect(calls[0].body.scope).toEqual({ ownerId: 'team_dummy' });
    });

    it('uses a single-team repository link without prompting', async () => {
      const cwd = setupTmpDir();
      await outputJSON(join(cwd, '.vercel/repo.json'), {
        remoteName: 'origin',
        projects: [
          {
            id: 'prj_a',
            name: 'app-a',
            directory: 'apps/a',
            orgId: 'team_dummy',
          },
          {
            id: 'prj_b',
            name: 'app-b',
            directory: 'apps/b',
            orgId: 'team_dummy',
          },
        ],
      });
      const select = vi.spyOn(client.input, 'select');
      const calls = useEvents(page([]));
      client.cwd = cwd;
      client.setArgv('logs', '--all', '--json');

      expect(await logs(client)).toBe(0);
      expect(select).not.toHaveBeenCalled();
      expect(calls[0].body.scope).toEqual({ ownerId: 'team_dummy' });
    });

    it('rejects a cross-team repository without --scope cleanly in JSON mode', async () => {
      const cwd = setupTmpDir();
      await outputJSON(join(cwd, '.vercel/repo.json'), {
        remoteName: 'origin',
        projects: [
          {
            id: 'prj_a',
            name: 'app-a',
            directory: 'apps/a',
            orgId: 'team_a',
          },
          {
            id: 'prj_b',
            name: 'app-b',
            directory: 'apps/b',
            orgId: 'team_b',
          },
        ],
      });
      const calls = useEvents(page([]));
      client.cwd = cwd;
      client.setArgv('logs', '--all', '--json');

      expect(await logs(client)).toBe(1);
      expect(stdout()).toBe('');
      expect(jsonError()).toMatchObject({
        reason: 'missing_scope',
        message: expect.stringContaining('projects across multiple teams'),
      });
      expect(calls).toHaveLength(0);
    });

    it('rejects an unmatched subdirectory inside a cross-team repository instead of falling back to the global team', async () => {
      const cwd = setupTmpDir();
      await outputJSON(join(cwd, '.vercel/repo.json'), {
        remoteName: 'origin',
        projects: [
          {
            id: 'prj_a',
            name: 'app-a',
            directory: 'apps/a',
            orgId: 'team_a',
          },
          {
            id: 'prj_b',
            name: 'app-b',
            directory: 'apps/b',
            orgId: 'team_b',
          },
        ],
      });
      const sharedDir = join(cwd, 'packages/shared');
      await mkdirp(sharedDir);
      const calls = useEvents(page([]));
      client.config.currentTeam = 'team_dummy';
      client.cwd = sharedDir;
      client.setArgv('logs', '--all', '--json');

      expect(await logs(client)).toBe(1);
      expect(stdout()).toBe('');
      expect(jsonError()).toMatchObject({
        reason: 'missing_scope',
        message: expect.stringContaining('projects across multiple teams'),
      });
      expect(calls).toHaveLength(0);
    });

    it('resolves an app token without read:team in an unlinked directory', async () => {
      client.reset();
      useTeams('team_dummy', { failNoAccess: true });
      useProject(logsProject);
      client.scenario.get('/v2/user', (_req, res) => {
        res.status(403).json({ error: { message: 'forbidden' } });
      });
      vi.spyOn(introspectTokenModule, 'introspectToken').mockResolvedValue({
        active: true,
        client_id: 'app_dummy',
        client_name: 'Dummy App',
        team: { id: 'team_dummy', slug: 'dummy' },
      });
      const calls = useEvents(page([runtimeEvent]));
      client.cwd = setupTmpDir();
      client.config.currentTeam = undefined;
      client.setArgv('logs', '--all');

      expect(await logs(client)).toBe(0);
      expect(calls).toHaveLength(1);
      expect(calls[0].query).toEqual({ teamId: 'team_dummy' });
      expect(calls[0].body.scope).toEqual({ ownerId: 'team_dummy' });
      expect(stderr()).toMatch(/Runtime logs for dummy \(all projects\)/);
    });

    it('preserves an app token bound team over a local link to another team', async () => {
      client.reset();
      useTeams('team_a', { failNoAccess: true });
      useProject(logsProject);
      client.scenario.get('/v2/user', (_req, res) => {
        res.status(403).json({ error: { message: 'forbidden' } });
      });
      vi.spyOn(introspectTokenModule, 'introspectToken').mockResolvedValue({
        active: true,
        client_id: 'app_team_a',
        client_name: 'Team A App',
        team: { id: 'team_a', slug: 'team-a' },
      });
      const cwd = setupTmpDir();
      await outputJSON(join(cwd, '.vercel/project.json'), {
        orgId: 'team_b',
        projectId: 'prj_team_b',
      });
      const calls = useEvents(page([]));
      client.cwd = cwd;
      client.config.currentTeam = undefined;
      client.setArgv('logs', '--all', '--json');

      expect(await logs(client)).toBe(0);
      expect(calls).toHaveLength(1);
      expect(calls[0].query).toEqual({ teamId: 'team_a' });
      expect(calls[0].body.scope).toEqual({ ownerId: 'team_a' });
    });

    it('rejects a personal account link for --all', async () => {
      const cwd = setupTmpDir();
      await outputJSON(join(cwd, '.vercel/project.json'), {
        orgId: 'user_123',
        projectId: 'prj_logstest',
      });
      const calls = useEvents(page([]));
      client.cwd = cwd;
      client.setArgv('logs', '--all', '--json');

      expect(await logs(client)).toBe(1);
      expect(jsonError()).toMatchObject({
        reason: 'missing_scope',
        message: expect.stringContaining('Team-wide logs require a team'),
      });
      expect(calls).toHaveLength(0);
    });

    describe('agent runs that ignore the saved team', () => {
      beforeEach(() => {
        Object.assign(user, {
          version: 'northstar',
          defaultTeamId: 'team_dummy',
        });
        client.isAgent = true;
        client.nonInteractive = true;
        client.ignoresSavedTeam = true;
        client.config.currentTeam = TEAM_NOT_CHOSEN;
        client.cwd = setupTmpDir();
      });

      it('use their only team for --all', async () => {
        const calls = useEvents(page([]));
        client.setArgv('logs', '--all', '--json');

        expect(await logs(client)).toBe(0);
        expect(calls[0].body.scope).toEqual({ ownerId: 'team_dummy' });
      });

      it('never fall back to the default team when there are several', async () => {
        createTeam('team_other');
        const calls = useEvents(page([]));
        client.setArgv('logs', '--all', '--json');

        expect(await logs(client)).toBe(1);
        expect(jsonError()).toMatchObject({ reason: 'missing_scope' });
        expect(calls).toHaveLength(0);
      });
    });

    it.each<[string[], string]>([
      [
        ['--all', '--project', 'logs-test-project'],
        "--all can't be combined with --project",
      ],
      [
        ['--all', '--deployment', 'dpl_123'],
        "--all can't be combined with --deployment",
      ],
      [
        ['--all', 'dpl_123'],
        "--all can't be combined with a deployment argument",
      ],
    ])('rejects %j as a usage error before querying', async (args, expected) => {
      const calls = useEvents(page([]));
      client.setArgv('logs', ...args);

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain(expected);
      expect(calls).toHaveLength(0);
    });

    it('rejects --all combined with --next', async () => {
      const token = Buffer.from(
        JSON.stringify({
          v: 1,
          event: 'vercel.log',
          ownerId: 'team_dummy',
          timeRange: {
            start: '2026-10-07T12:00:00.000Z',
            end: '2026-10-07T13:00:00.000Z',
          },
          order: 'desc',
          cursor: 'cursor_1',
        })
      ).toString('base64url');
      const calls = useEvents(page([]));
      client.setArgv('logs', '--all', '--next', token);

      expect(await logs(client)).toBe(2);
      expect(stderr()).toContain("--all can't be combined with --next");
      expect(calls).toHaveLength(0);
    });

    it('round-trips a team-wide continuation token without projectIds in JSON and human modes', async () => {
      const calls = useEvents(
        page([runtimeEvent], 'cursor_team_1'),
        page([runtimeEvent])
      );
      client.setArgv('logs', '--all', '--limit', '1', '--json');
      expect(await logs(client)).toBe(0);

      const next = summaryOf(jsonLines()).pagination.next;
      expect(decodeToken(next)).toEqual({
        v: 1,
        event: 'vercel.log',
        ownerId: 'team_dummy',
        timeRange: calls[0].body.timeRange,
        order: 'desc',
        cursor: 'cursor_team_1',
      });
      expect(decodeToken(next)).not.toHaveProperty('projectIds');

      client.stdout.getFullOutput();
      client.stderr.getFullOutput();

      client.setArgv('logs', '--next', next);
      expect(await logs(client)).toBe(0);
      expect(calls[1].headers['x-vercel-observability-query-reason']).toBe(
        'cli/team-logs-runtime'
      );
      expect(calls[1].body.scope).toEqual({ ownerId: 'team_dummy' });
      expect(calls[1].body.cursor).toBe('cursor_team_1');
      expect(stderr()).toMatch(
        /Runtime logs for \S+ \(all projects, continued\)/
      );
      expect(stdout()).toMatch(
        /TIME\s+PROJECT\s+LEVEL\s+SERVICE\/SOURCE\s+MESSAGE/
      );
      expect(stdout()).toContain('logs-test-project');
    });

    it('explains a team-wide 403 refusal in human mode', async () => {
      useEvents((_call, _index, res) =>
        apiError(res, 403, { code: 'forbidden', message: 'Forbidden' })
      );
      client.setArgv('logs', '--all');

      expect(await logs(client)).toBe(1);
      const err = stderr();
      expect(err).toContain(
        "Team-wide runtime logs aren't available for this team, or you don't have access to them."
      );
      expect(err).toContain(
        'Query one project with --scope <team> --project <name>.'
      );
      expect(err).not.toContain('Forbidden');
    });

    it('reports a team-scoped message and hint on 403 for --all in JSON mode', async () => {
      useEvents((_call, _index, res) =>
        apiError(res, 403, { code: 'forbidden', message: 'Forbidden' })
      );
      client.setArgv('logs', 'requests', '--all', '--json');

      expect(await logs(client)).toBe(1);
      expect(stdout()).toBe('');
      expect(jsonError()).toMatchObject({
        status: 'error',
        reason: 'permission_denied',
        message:
          "Team-wide requests logs aren't available for this team, or you don't have access to them.",
        hint: 'Query one project with --scope <team> --project <name>.',
        data: { httpStatus: 403, code: 'forbidden' },
      });
    });

    it('preserves specific policy 403 messages for --all in human mode without --project hint', async () => {
      useEvents((_call, _index, res) =>
        apiError(res, 403, {
          code: 'ip_addresses_hidden',
          message: 'IP addresses are hidden for this team.',
        })
      );
      client.setArgv('logs', '--all');

      expect(await logs(client)).toBe(1);
      const err = stderr();
      expect(err).toContain('IP addresses are hidden for this team.');
      expect(err).not.toContain('--project');
      expect(err).not.toContain("aren't available for this team");
    });

    it('preserves specific policy 403 messages for --all in JSON mode without --project hint', async () => {
      useEvents((_call, _index, res) =>
        apiError(res, 403, {
          code: 'ip_addresses_hidden',
          message: 'IP addresses are hidden for this team.',
        })
      );
      client.setArgv('logs', '--all', '--json');

      expect(await logs(client)).toBe(1);
      const errDoc = jsonError();
      expect(errDoc).toMatchObject({
        status: 'error',
        reason: 'permission_denied',
        message: 'IP addresses are hidden for this team.',
        data: { httpStatus: 403, code: 'ip_addresses_hidden' },
      });
      expect(errDoc.hint ?? '').not.toContain('--project');
    });

    it('keeps token recovery instead of --project hint on 403 invalidToken for --all', async () => {
      useEvents((_call, _index, res) =>
        apiError(res, 403, {
          code: 'forbidden',
          message: 'Not authorized',
          invalidToken: true,
        })
      );
      client.setArgv('logs', '--all', '--json');

      expect(await logs(client)).toBe(1);
      const errDoc = jsonError();
      expect(errDoc).toMatchObject({
        status: 'error',
        reason: 'permission_denied',
        message: "You don't have access to runtime logs for this team.",
        hint: expect.stringContaining('login'),
      });
      expect(errDoc.hint).not.toContain('--project');
    });

    it('keeps the project-scoped message on 403 for a single-project query', async () => {
      useEvents((_call, _index, res) =>
        apiError(res, 403, { code: 'forbidden', message: 'Forbidden' })
      );
      client.setArgv('logs', '--json');

      expect(await logs(client)).toBe(1);
      expect(jsonError()).toMatchObject({
        status: 'error',
        reason: 'permission_denied',
        message: "You don't have access to runtime logs for this project.",
      });
    });

    it('preserves --all in legacy filter replacement suggestions', async () => {
      const calls = useEvents(page([]));
      client.setArgv('logs', '--all', '--level', 'error', '--json');

      expect(await logs(client)).toBe(0);
      expect(calls[0].body.scope).toEqual({ ownerId: 'team_dummy' });
      expect(calls[0].body.filter).toBe('(level:error)');
      const lines = jsonLines();
      expect(lines[0]).toMatchObject({
        type: 'warning',
        reason: 'deprecated',
        message: expect.stringContaining("--all --json --query 'level:error'"),
      });
    });
  });
});
