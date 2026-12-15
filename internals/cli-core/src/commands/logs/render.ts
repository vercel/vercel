import chalk from 'chalk';
import format from 'date-fns/format';
import stripAnsi from 'strip-ansi';
import { remoteText } from '../../util/output/remote-text';
import type { ProjectNames } from './project-names';
import type { LogsSourceName } from './sources';
import type { LogEvent } from './query';
import type { LogsTimeRange } from './time-range';

const TIME_ONLY_FORMAT = 'HH:mm:ss.SSS';
const DATE_TIME_FORMAT = 'MMM DD HH:mm:ss.SSS';

const PROJECT_WIDTH = 20;
const MAX_PROJECT_WIDTH = 32;
const LEVEL_WIDTH = 7;
const PRODUCER_WIDTH = 16;
const STATUS_WIDTH = 6;
const METHOD_WIDTH = 7;
const CACHE_WIDTH = 9;
const DURATION_WIDTH = 8;
// `partial_prerender`, the longest common path type, fits, so rows keep the
// columns after it aligned.
const PATH_TYPE_WIDTH = 17;
// Live request IDs are 32 characters, e.g. `lbllf-1791446073048-9cbcd093668c`.
// Longer IDs (region-prefixed) are shown in full and push the path right.
const REQUEST_ID_WIDTH = 32;

// Remote text is data: drop ANSI sequences and control characters, but keep
// newlines and tabs so stack traces stay readable.
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;

export function sanitize(value: string): string {
  return stripAnsi(value.replace(/\r\n?/g, '\n')).replace(
    CONTROL_CHARACTERS,
    ''
  );
}

function text(event: LogEvent, field: string): string {
  const value = event[field];
  if (value === null || value === undefined) return '';
  return sanitize(typeof value === 'string' ? value : String(value));
}

function cell(value: string, width: number): string {
  return (value || '-').padEnd(width);
}

/** Uses date-free timestamps when the whole window falls on one local day. */
export function timeFormatFor(range: LogsTimeRange): string {
  return range.start.toDateString() ===
    new Date(range.end.getTime() - 1).toDateString() &&
    range.end.toDateString() === new Date().toDateString()
    ? TIME_ONLY_FORMAT
    : DATE_TIME_FORMAT;
}

function formatTime(event: LogEvent, timeFormat: string): string {
  const value = event.timestamp;
  const date =
    typeof value === 'string' || typeof value === 'number'
      ? new Date(value)
      : undefined;
  if (!date || isNaN(date.getTime())) return text(event, 'timestamp') || '-';
  return format(date, timeFormat);
}

function colorizeLevel(value: string, level: string): string {
  switch (level) {
    case 'fatal':
      return chalk.red.bold(value);
    case 'error':
      return chalk.red(value);
    case 'warning':
      return chalk.yellow(value);
    default:
      return chalk.dim(value);
  }
}

function colorizeStatus(value: string, status: number): string {
  if (status >= 500) return chalk.red(value);
  if (status >= 400) return chalk.yellow(value);
  if (status >= 300) return chalk.cyan(value);
  if (status >= 200) return chalk.green(value);
  return chalk.gray(value);
}

function projectLabel(event: LogEvent, projectNames: ProjectNames): string {
  return remoteText(projectNames.label(event));
}

function computeProjectWidth(
  projectNames: ProjectNames,
  events?: ReadonlyArray<LogEvent>
): number {
  let width = PROJECT_WIDTH;
  for (const [id, name] of projectNames.names) {
    const label = remoteText(name || id);
    if (label.length > width) {
      width = label.length;
    }
    if (label === id && id.startsWith('prj_')) {
      return MAX_PROJECT_WIDTH;
    }
  }
  if (events) {
    for (const event of events) {
      const id = cellText(event, 'projectId');
      if (!id) continue;
      const mapped = projectNames.names.get(id);
      if ((!mapped || mapped === id) && id.startsWith('prj_')) {
        return MAX_PROJECT_WIDTH;
      }
      const label = projectLabel(event, projectNames);
      if (label.length > width) {
        width = label.length;
      }
    }
  }
  return Math.min(MAX_PROJECT_WIDTH, width);
}

export interface Renderer {
  header(): string;
  row(event: LogEvent): string;
}

function runtimeRenderer(
  timeFormat: string,
  timeWidth: number,
  projectNames?: ProjectNames,
  projectWidth = PROJECT_WIDTH
): Renderer {
  const messageIndent = ' '.repeat(
    timeWidth +
      (projectNames ? projectWidth + 2 : 0) +
      LEVEL_WIDTH +
      PRODUCER_WIDTH +
      6
  );
  return {
    header: () =>
      chalk.dim(
        [
          'TIME'.padEnd(timeWidth),
          ...(projectNames ? ['PROJECT'.padEnd(projectWidth)] : []),
          'LEVEL'.padEnd(LEVEL_WIDTH),
          'SERVICE/SOURCE'.padEnd(PRODUCER_WIDTH),
          'MESSAGE',
        ].join('  ')
      ),
    row: event => {
      const level = text(event, 'level');
      const producer = text(event, 'service') || text(event, 'source');
      const message = text(event, 'message').replace(/\n+$/, '');
      const [first = '', ...rest] = message.split('\n');
      const truncated = event.truncated === true;
      const lines = [
        [
          chalk.dim(formatTime(event, timeFormat).padEnd(timeWidth)),
          ...(projectNames
            ? [cell(projectLabel(event, projectNames), projectWidth)]
            : []),
          colorizeLevel(cell(level, LEVEL_WIDTH), level),
          cell(producer, PRODUCER_WIDTH),
          first || (rest.length === 0 ? chalk.dim('(no message)') : ''),
        ].join('  '),
        ...rest.map(line => `${messageIndent}${line}`),
      ];
      if (truncated) {
        lines.push(`${messageIndent}${chalk.yellow('[message truncated]')}`);
      }
      return lines.join('\n');
    },
  };
}

function requestsRenderer(
  timeFormat: string,
  timeWidth: number,
  projectNames?: ProjectNames,
  projectWidth = PROJECT_WIDTH
): Renderer {
  return {
    header: () =>
      chalk.dim(
        [
          'TIME'.padEnd(timeWidth),
          ...(projectNames ? ['PROJECT'.padEnd(projectWidth)] : []),
          'STATUS'.padEnd(STATUS_WIDTH),
          'METHOD'.padEnd(METHOD_WIDTH),
          'CACHE'.padEnd(CACHE_WIDTH),
          'REQUEST ID'.padEnd(REQUEST_ID_WIDTH),
          'HOST AND PATH',
        ].join('  ')
      ),
    row: event => {
      const status = event.httpStatus;
      const statusText =
        typeof status === 'number' && status > 0 ? String(status) : '-';
      const statusCell = statusText.padEnd(STATUS_WIDTH);
      return [
        chalk.dim(formatTime(event, timeFormat).padEnd(timeWidth)),
        ...(projectNames
          ? [cell(projectLabel(event, projectNames), projectWidth)]
          : []),
        typeof status === 'number'
          ? colorizeStatus(statusCell, status)
          : statusCell,
        cell(text(event, 'requestMethod'), METHOD_WIDTH),
        cell(text(event, 'cacheResult'), CACHE_WIDTH),
        // Shown in full: `requestId` filters match the stored value exactly.
        cell(text(event, 'requestId'), REQUEST_ID_WIDTH),
        `${text(event, 'requestHostname')}${text(event, 'requestPath')}` || '-',
      ].join('  ');
    },
  };
}

/**
 * A duration such as `850ms` or `26.0s`. Unrecorded measures are `null` or
 * negative (older rows store `-1`), and show as `-`.
 */
export function formatDurationMs(value: unknown): string {
  const ms = typeof value === 'string' ? Number(value) : value;
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '-';
  // Rounded first, so 999.6 shows as 1.0s, not 1000ms.
  const rounded = Math.round(ms);
  return rounded < 1000 ? `${rounded}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/**
 * A field as one line of table text. Request paths and host names come from
 * whoever sent the request, so a newline can't start a row that looks real.
 */
function cellText(event: LogEvent, field: string): string {
  const value = event[field];
  if (value === null || value === undefined) return '';
  return remoteText(typeof value === 'string' ? value : String(value));
}

function functionInvocationsRenderer(
  timeFormat: string,
  timeWidth: number,
  projectNames?: ProjectNames,
  projectWidth = PROJECT_WIDTH
): Renderer {
  return {
    header: () =>
      chalk.dim(
        [
          'TIME'.padEnd(timeWidth),
          ...(projectNames ? ['PROJECT'.padEnd(projectWidth)] : []),
          'STATUS'.padEnd(STATUS_WIDTH),
          'METHOD'.padEnd(METHOD_WIDTH),
          'DURATION'.padEnd(DURATION_WIDTH),
          'PATH TYPE'.padEnd(PATH_TYPE_WIDTH),
          'REQUEST ID'.padEnd(REQUEST_ID_WIDTH),
          'HOST AND PATH',
        ].join('  ')
      ),
    row: event => {
      const status = event.httpStatus;
      const statusText =
        typeof status === 'number' && status > 0 ? String(status) : '-';
      const statusCell = statusText.padEnd(STATUS_WIDTH);
      // Few invocations report an error code, so it's a tag after the path,
      // not a column. It can't be read from the status: a streaming function
      // can time out after it sent a 200.
      const errorCode = cellText(event, 'errorCode');
      const hostAndPath =
        `${cellText(event, 'requestHostname')}${cellText(event, 'requestPath')}` ||
        '-';
      return [
        chalk.dim(formatTime(event, timeFormat).padEnd(timeWidth)),
        ...(projectNames
          ? [cell(projectLabel(event, projectNames), projectWidth)]
          : []),
        typeof status === 'number'
          ? colorizeStatus(statusCell, status)
          : statusCell,
        cell(cellText(event, 'requestMethod'), METHOD_WIDTH),
        // Active CPU isn't shown: Fluid compute counts it on one request of
        // an invocation, so most rows have none. JSON keeps it.
        formatDurationMs(event.functionDurationMs).padEnd(DURATION_WIDTH),
        cell(cellText(event, 'pathType'), PATH_TYPE_WIDTH),
        // Shown in full: `requestId` filters match the stored value exactly.
        cell(cellText(event, 'requestId'), REQUEST_ID_WIDTH),
        errorCode
          ? `${hostAndPath} ${chalk.red(`[${errorCode}]`)}`
          : hostAndPath,
      ].join('  ');
    },
  };
}

export function createRenderer(
  source: LogsSourceName,
  range: LogsTimeRange,
  options?: {
    readonly projectNames?: ProjectNames;
    readonly events?: ReadonlyArray<LogEvent>;
  }
): Renderer {
  const timeFormat = timeFormatFor(range);
  const timeWidth = format(new Date(0), timeFormat).length;
  const projectNames = options?.projectNames;
  const projectWidth = projectNames
    ? computeProjectWidth(projectNames, options?.events)
    : 0;
  switch (source) {
    case 'runtime':
      return runtimeRenderer(timeFormat, timeWidth, projectNames, projectWidth);
    case 'requests':
      return requestsRenderer(
        timeFormat,
        timeWidth,
        projectNames,
        projectWidth
      );
    case 'function-invocations':
      return functionInvocationsRenderer(
        timeFormat,
        timeWidth,
        projectNames,
        projectWidth
      );
  }
}

/**
 * A window for stderr context, e.g. `2026-10-07 13:30:00 to 14:00:00`,
 * adding `.SSS` when `range.showMilliseconds` is enabled for explicit
 * fractional bounds.
 */
export function formatWindow(range: LogsTimeRange): string {
  const sameDay = range.start.toDateString() === range.end.toDateString();
  const timePart = range.showMilliseconds ? 'HH:mm:ss.SSS' : 'HH:mm:ss';
  const start = format(range.start, `YYYY-MM-DD ${timePart}`);
  const end = format(range.end, sameDay ? timePart : `YYYY-MM-DD ${timePart}`);
  const zone = format(range.end, 'Z');
  return `${start} to ${end} (UTC${zone})`;
}
