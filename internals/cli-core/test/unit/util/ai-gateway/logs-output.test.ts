import { describe, expect, it, onTestFinished, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import { client } from '../../../mocks/client';
import { APIError } from '../../../../src/util/errors-ts';
import type { Response } from '../../../../src/util/fetch';
import { PaginationError } from '../../../../src/util/pagination';
import {
  formatCost,
  formatDuration,
  formatTimestamp,
  formatTokens,
  reportLogsApiError,
  resolveLimit,
  resolveTimeWindow,
  type LogsApiFailure,
} from '../../../../src/util/ai-gateway/logs-output';

const NOW = Date.parse('2026-11-15T19:00:00.000Z');
const FORMATS =
  'Use a relative duration (1h, 7d), an ISO 8601 datetime, or now.';

describe('resolveTimeWindow', () => {
  const resolve = (since?: string, until?: string, defaultWindow = '1h') =>
    resolveTimeWindow({ since, until, defaultWindow, now: NOW });
  const iso = (time: string) => `2026-11-${time}:00:00.000Z`;

  it('starts the default window before the end', () => {
    expect(resolve()).toEqual({ since: iso('15T18'), until: iso('15T19') });
    expect(resolve(undefined, '1d', '24h')).toEqual({
      since: iso('13T19'),
      until: iso('14T19'),
    });
  });

  it('resolves relative and ISO 8601 values', () => {
    expect(resolve('7d', '2026-11-15T12:00:00Z')).toEqual({
      since: iso('08T19'),
      until: iso('15T12'),
    });
  });

  it('reports every value it cannot read', () => {
    const [since, until] = ['since', 'until'].map(field => ({
      field,
      message: FORMATS,
    }));
    expect(resolve('yesterday', '')).toEqual({ issues: [since, until] });
    expect(resolve('999999999d')).toEqual({ issues: [since] });
  });

  it.each([
    ['1h', '2h', 'Use a time before --until.'],
    ['2026-11-16T00:00:00Z', undefined, 'Use a time before now.'],
  ])('rejects the start %s with the end %s', (since, until, message) => {
    const issues = [{ field: 'since', message }];
    expect(resolve(since, until)).toEqual({ issues });
  });

  describe('with a maximum lookback', () => {
    const bounded = (since: string | undefined, until: string) =>
      resolveTimeWindow({
        since,
        until,
        defaultWindow: '24h',
        maxLookback: '7d',
        now: NOW,
      });

    it('clamps a defaulted start', () => {
      expect(bounded(undefined, '6.5d')).toEqual({
        since: iso('08T19'),
        until: iso('09T07'),
      });
    });

    it.each(['7d', '2026-11-08T18:55:00Z'])('accepts the start %s', since => {
      expect(bounded(since, '1h')).toMatchObject({ until: iso('15T18') });
    });

    it.each([
      ['2026-11-08T18:54:59Z', '6.5d'],
      ['30d', '40d'],
    ])('rejects the start %s with the end %s', (since, until) => {
      const message = 'Use a time within the last 7 days.';
      expect(bounded(since, until)).toEqual({
        issues: [{ field: 'since', message }],
      });
    });

    it.each(['7d', '8d'])('rejects the end %s with no start', until => {
      const message = 'Use a time within the last 7 days.';
      expect(bounded(undefined, until)).toEqual({
        issues: [{ field: 'until', message }],
      });
    });

    it('is unbounded without the option', () => {
      expect(resolve(undefined, '8d', '24h')).toEqual({
        since: iso('06T19'),
        until: iso('07T19'),
      });
      expect(resolve('10d')).toMatchObject({ since: iso('05T19') });
    });
  });
});

describe('resolveLimit', () => {
  it('defaults to 100 and clamps a value above 1000 with a warning', () => {
    const message = '--limit 5000 is above the maximum of 1000. Using 1000.';
    expect(resolveLimit(undefined)).toEqual({ limit: 100, warnings: [] });
    expect(resolveLimit(1000)).toEqual({ limit: 1000, warnings: [] });
    expect(resolveLimit(5000)).toEqual({
      limit: 1000,
      warnings: [{ reason: 'limit_clamped', message }],
    });
  });

  it.each([0, -3, 1.5, Number.NaN])('rejects %s as a usage issue', value => {
    const message = 'Use a whole number of at least 1.';
    const issues = [{ field: 'limit', message }];
    expect(resolveLimit(value)).toEqual({ issues });
  });
});

describe('formatters', () => {
  it.each([
    [formatCost, 0, '$0.0000'],
    [formatCost, 0.00001, '<$0.0001'],
    [formatCost, 12.34567, '$12.3457'],
    [formatTokens, 999, '999'],
    [formatTokens, 1234567, '1,234,567'],
    [formatDuration, 42, '42ms'],
    [formatDuration, 999.6, '1.0s'],
    [formatDuration, 3400, '3.4s'],
    [formatDuration, 59_960, '1m 0s'],
    [formatDuration, 130_000, '2m 10s'],
    [formatDuration, 3_725_000, '1h 2m'],
  ])('%o(%s) is %s', (format, value, expected) => {
    expect(format(value)).toBe(expected);
  });

  it.each([
    ['2026-11-15T19:00:05Z', '1s'],
    ['2026-11-15T18:58:00Z', '2m'],
    ['2026-11-12T19:00:00Z', '3d'],
    ['2026-11-01T12:00:00Z', 'Nov 1, 2026'],
    ['not a time', 'not a time'],
  ])('formatTimestamp(%s) on a terminal is %s', (timestamp, expected) => {
    vi.stubEnv('TZ', 'UTC');
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    client.stdout.isTTY = true;
    expect(formatTimestamp(client, timestamp, NOW)).toBe(expected);
  });

  it('keeps ISO 8601 UTC timestamps off a terminal', () => {
    client.stdout.isTTY = false;
    const timestamp = formatTimestamp(client, '2026-11-15T18:58:00Z', NOW);
    expect(timestamp).toBe('2026-11-15T18:58:00.000Z');
  });
});

const FAILED: LogsApiFailure = { action: 'list requests', team: 'acme' };

function apiError(status: number, code: string, retryAfter?: string) {
  const get = (name: string) => (name === 'Retry-After' && retryAfter) || null;
  const response = { status, headers: { get } } as unknown;
  return new APIError('Remote message', response as Response, { code });
}

function human(err: unknown, failed = FAILED, json = false) {
  client.reset();
  client.setArgv('ai-gateway', 'requests', 'list');
  const exitCode = reportLogsApiError(client, json, err, failed);
  return { exitCode, text: stripAnsi(client.stderr.getFullOutput()) };
}

function json(err: unknown, failed = FAILED) {
  const { exitCode, text } = human(err, failed, true);
  return { exitCode, document: JSON.parse(text.trim().split('\n').pop()!) };
}

describe('reportLogsApiError', () => {
  it.each([
    [400, 'invalid_time_range', 'invalid_arguments', 'time range is invalid'],
    [400, 'invalid_cursor', 'invalid_arguments', '--next cursor is invalid'],
    [403, 'forbidden', 'permission_denied', "Your role on acme can't read"],
    [429, 'rate_limited', 'rate_limited', 'Too many requests to the Vercel'],
    [503, 'logs_unavailable', 'api_error', 'logs are temporarily unavailable'],
    [400, 'bad_request', 'invalid_arguments', 'API rejected a value.'],
    [404, 'not_found', 'api_error', 'Failed to list requests.'],
  ])('words a %i %s as %s', (status, code, reason, message) => {
    const err = apiError(status, code);
    const exitCode = reason === 'invalid_arguments' ? 2 : 1;
    const { document, ...result } = json(err);
    expect(result.exitCode).toBe(exitCode);
    expect(document).toMatchObject({ status: 'error', reason });
    expect(document.message).toContain(message);
    expect(document.message).not.toContain('Remote message');

    const printed = human(err);
    expect(printed.exitCode).toBe(exitCode);
    expect(printed.text).toContain(message);
  });

  it('keeps the api message in an attributed row and prints the recovery', () => {
    const { text } = human(apiError(400, 'bad_request'));
    expect(text).toContain('  Vercel API      Remote message (400)\n');
    expect(human(apiError(400, 'invalid_cursor')).text).toContain(
      '--next cursor is invalid or has expired.\n\n  To start over, leave out --next.\n'
    );
    expect(human(apiError(400, 'invalid_time_range')).text).toContain(
      '\n  Use a --since before --until, within the last 32 days for requests or the last 7 days for sessions.\n'
    );
  });

  it('reports a rejected value as a usage error with the api text attributed', () => {
    const { exitCode, document } = json(apiError(400, 'bad_request'));
    expect(exitCode).toBe(2);
    expect(document).toMatchObject({
      reason: 'invalid_arguments',
      message: "Can't list requests. The Vercel API rejected a value.",
      data: { httpStatus: 400, remoteMessage: 'Remote message' },
    });
  });

  it('names what a 404 could not find when the caller says so', () => {
    const notFound = { message: "Couldn't find request gen_01KA in acme." };
    const failed = { ...FAILED, notFound };
    const { document } = json(apiError(404, 'not_found'), failed);
    expect(document).toMatchObject({ reason: 'not_found', ...notFound });
  });

  it('marks unavailable logs as retryable and names a repeated page', () => {
    const { document } = json(apiError(503, 'logs_unavailable'));
    expect(document).toMatchObject({
      retryable: true,
      data: { httpStatus: 503 },
    });
    expect(human(new PaginationError('Repeated')).text).toContain(
      'Failed to list requests. The Vercel API returned the same page twice.'
    );
  });

  it.each([
    [true, '30', 30, 'Use a shorter time range, or try again in 30 seconds.'],
    [false, '1', 1, 'Try again in 1 second.'],
    [true, undefined, undefined, 'Use a shorter time range.'],
    [false, '0', undefined, undefined],
  ])('recovers from unavailable logs with a time range %s and Retry-After %s', (timeRange, header, retryAfter, recovery) => {
    const err = apiError(503, 'logs_unavailable', header);
    const failed = { ...FAILED, timeRange };
    const { document } = json(err, failed);
    expect(document.retryAfter).toBe(retryAfter);
    expect(document.data).toEqual({ httpStatus: 503, recovery });
    const [, printed] = human(err, failed).text.split('unavailable.\n');
    expect(printed).toBe(recovery ? `\n  ${recovery}\n` : '');
  });

  it.each([
    ['logs_unavailable', apiError(503, 'logs_unavailable'), 'c0'],
    ['forbidden', apiError(403, 'forbidden'), null],
    ['internal', apiError(500, 'internal'), 'c0'],
    ['a repeated page', new PaginationError('Repeated'), null],
  ])('adds the rows fetched before %s on a later page', (_name, err, next) => {
    const later = { ...FAILED, progress: { rowsFetched: 100, next } };
    expect(json(err, later).document.data).toMatchObject({
      rowsFetched: 100,
      pagination: { next },
    });
    expect(human(err, later).text).toBe(human(err).text);

    const first = { ...FAILED, progress: { rowsFetched: 0, next } };
    const { document } = json(err, first);
    expect(document).not.toHaveProperty('data.rowsFetched');
    expect(document).not.toHaveProperty('data.pagination');
  });

  it('adds how many rows human output printed before a later page', () => {
    const err = apiError(500, 'internal');
    const progress = { rowsFetched: 1200, next: 'c0' };
    const later = { ...FAILED, progress, printed: 'request' };
    const [, rows] = human(err, later).text.split('list requests.\n');
    expect(rows).toBe(
      '  Vercel API      Remote message (500)\n  Output          Incomplete: 1,200 requests were printed before the failure.\n'
    );
    expect(json(err, later)).toEqual(json(err, { ...FAILED, progress }));

    const first = { ...later, progress: { rowsFetched: 0, next: 'c0' } };
    expect(human(err, first).text).toBe(human(err).text);
  });

  it('rethrows errors that did not come from the api', () => {
    const boom = new Error('boom');
    expect(() => human(boom)).toThrow(boom);
  });
});
