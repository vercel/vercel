import ms from 'ms';
import { parseTimeFlag } from '../../util/time-utils';
import { DEFAULT_WINDOW } from './command';

export interface LogsTimeRange {
  readonly start: Date;
  readonly end: Date;
  /**
   * Whether the stderr window header should show `.SSS`. Enabled when the user
   * explicitly passed fractional milliseconds so plain `Date.now()` windows
   * stay concise while API requests still preserve millisecond bounds.
   */
  readonly showMilliseconds?: boolean;
}

export type LogsTimeRangeResult =
  | { readonly range: LogsTimeRange }
  | { readonly error: string };

function hasExplicitMilliseconds(
  value: string | undefined,
  parsed: Date
): boolean {
  if (value === undefined || value.trim() === 'now') {
    return false;
  }
  const relativeMs = ms(value);
  if (relativeMs !== undefined) {
    return relativeMs % 1000 !== 0;
  }
  return parsed.getMilliseconds() !== 0;
}

function parseBound(
  flag: '--since' | '--until',
  value: string,
  now: number
): Date | string {
  try {
    return parseTimeFlag(value, now);
  } catch {
    return `Invalid time format "${value}" for ${flag}. Use a relative duration (1h, 30m, 2d), an ISO 8601 datetime, or now.`;
  }
}

/**
 * Resolves the query window once, against the command start time, so every
 * page uses the same bounds. An omitted start is the default window before
 * the end: before command start, or before `--until` when it is given.
 */
export function resolveLogsTimeRange({
  since,
  until,
  now,
}: {
  since?: string;
  until?: string;
  now: number;
}): LogsTimeRangeResult {
  const end =
    until !== undefined ? parseBound('--until', until, now) : new Date(now);
  if (typeof end === 'string') return { error: end };
  const start =
    since !== undefined
      ? parseBound('--since', since, now)
      : new Date(end.getTime() - ms(DEFAULT_WINDOW));
  if (typeof start === 'string') return { error: start };

  const showMilliseconds =
    hasExplicitMilliseconds(since, start) ||
    hasExplicitMilliseconds(until, end);
  const range: LogsTimeRange = showMilliseconds
    ? { start, end, showMilliseconds: true }
    : { start, end };

  if (range.start.getTime() >= range.end.getTime()) {
    return {
      error: [
        `The time range is empty: the start (${range.start.toISOString()}) must be before the end (${range.end.toISOString()}).`,
        'Use --since to set an earlier start.',
      ].join('\n'),
    };
  }

  return { range };
}
