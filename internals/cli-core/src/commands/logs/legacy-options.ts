import { argvHasNonInteractive } from '../../util/agent-output';
import { quoteArg } from '../../util/flags/quote-arg';
import { getCommandName } from '../../util/pkg-name';
import { hasTokenArg, TOKEN_PLACEHOLDER } from '../../util/redact-args';
import type { LogsSourceName } from './sources';

/**
 * Options removed from `vercel logs`. They are parsed, never documented, so a
 * legacy invocation gets its replacement instead of a generic parser error.
 */
export const legacyLogsOptions = [
  { name: 'search', shorthand: null, type: String, deprecated: true },
  { name: 'branch', shorthand: 'b', type: String, deprecated: true },
  { name: 'no-branch', shorthand: null, type: Boolean, deprecated: true },
  { name: 'no-follow', shorthand: null, type: Boolean, deprecated: true },
  { name: 'request-id', shorthand: null, type: String, deprecated: true },
  { name: 'level', shorthand: null, type: [String], deprecated: true },
  { name: 'source', shorthand: null, type: [String], deprecated: true },
  { name: 'status-code', shorthand: null, type: String, deprecated: true },
  { name: 'expand', shorthand: 'x', type: Boolean, deprecated: true },
] as const;

type LegacyFlags = {
  '--search'?: string;
  '--branch'?: string;
  '--no-branch'?: boolean;
  '--no-follow'?: boolean;
  '--request-id'?: string;
  '--level'?: string[];
  '--source'?: string[];
  '--status-code'?: string;
  '--expand'?: boolean;
};

// Values that can be embedded in a single-quoted shell example as-is.
const SIMPLE_VALUE = /^[\w.\-:/]+$/;

function filterCommand(filter: string, source?: 'requests'): string {
  return getCommandName(
    `logs${source ? ` ${source}` : ''} --query '${filter}'`
  );
}

function alternatives(field: string, values: string[]): string {
  return values.length === 1
    ? `${field}:${values[0]}`
    : `${field}:(${values.join(' OR ')})`;
}

/** The filter for a status code (`404`) or class (`5xx`), if `value` is one. */
function statusFilter(value: string): string | undefined {
  const statusClass = /^([1-5])xx$/i.exec(value);
  if (statusClass) {
    const base = Number(statusClass[1]) * 100;
    return `httpStatus >= ${base} AND httpStatus < ${base + 100}`;
  }
  return /^\d{3}$/.test(value) ? `httpStatus:${value}` : undefined;
}

/**
 * The old `--source` values don't match the API's `source` values, so they
 * are not copied into the suggested query.
 */
function sourceReplacement(values: string[]): string {
  const normalized = values.map(value => value.trim().toLowerCase());
  if (normalized.length > 0 && normalized.every(v => v === 'static')) {
    return `--source was removed. Static and CDN traffic is in ${getCommandName(
      'logs requests'
    )}.`;
  }
  if (normalized.length > 0 && normalized.every(v => v === 'serverless')) {
    return `--source was removed. Use ${filterCommand('source:function')}.`;
  }
  return (
    `--source was removed. Use ${filterCommand('source:<value>')}.\n` +
    `See ${getCommandName('logs runtime --help')} for filter fields and examples.`
  );
}

/** Names of the removed options in `flags`, without their values. */
export function usedLegacyOptions(flags: LegacyFlags): string[] {
  return legacyLogsOptions
    .map(option => option.name)
    .filter(name => flags[`--${name}` as keyof LegacyFlags] !== undefined);
}

function requestIdError(requestId: string): string {
  const value = SIMPLE_VALUE.test(requestId) ? requestId : '<request-id>';
  return `--request-id was removed. Use ${filterCommand(`requestId:"${value}"`)}.`;
}

function levelError(levels: string[]): string {
  const values = levels.every(level => SIMPLE_VALUE.test(level))
    ? levels
    : ['error'];
  return `--level was removed. Use ${filterCommand(alternatives('level', values))}.`;
}

function statusCodeError(statusCode: string): string {
  return `--status-code was removed. Use ${filterCommand(
    statusFilter(statusCode.trim()) ?? 'httpStatus:500',
    'requests'
  )}.`;
}

/** The levels that the old `--level` option accepted. */
const OLD_LEVELS = new Set(['error', 'warning', 'info', 'fatal']);

/** How the removed options in `flags` change this run. */
export type LegacyOptionsResult =
  | { readonly error: string }
  | {
      /** Deprecation warnings to print before the query. */
      readonly warnings: string[];
      /**
       * The filter that replaces the removed filter options, joined with the
       * user's `--query`. Not set when no removed filter option was used.
       */
      readonly filter?: string;
      /** Set when `--status-code` selects the requests data source. */
      readonly source?: 'requests';
      /** The removed options that `filter` replaces, such as `--level`. */
      readonly translated: string[];
    };

/**
 * Applies the removed options whose meaning carries over exactly, and returns
 * an error for the other removed options.
 *
 * - `--no-follow` and `--no-branch` have no effect. They are ignored.
 * - `--level`, `--request-id`, and `--status-code` become a `--query` filter.
 *   An unsafe or unknown value, or a value that the data source can't use,
 *   gives the error that shows the replacement.
 * - `--search`, `--branch`, `--source`, and `--expand` give an error, because
 *   their meaning doesn't carry over exactly.
 */
export function resolveLegacyOptions(
  flags: LegacyFlags,
  {
    explicitSource,
    query,
    next,
  }: {
    /** The data source in argv, if any. */
    explicitSource?: LogsSourceName;
    /** The user's trimmed `--query`. */
    query?: string;
    /** `--next` is used. */
    next: boolean;
  }
): LegacyOptionsResult {
  if (flags['--search'] !== undefined) {
    return {
      error:
        '--search was replaced by --query, which uses a new KQL-inspired syntax.\n' +
        `See ${getCommandName('logs runtime --help')}, ${getCommandName(
          'logs requests --help'
        )}, or ${getCommandName('logs function-invocations --help')} for filter fields and examples.`,
    };
  }

  if (flags['--branch'] !== undefined) {
    return {
      error: '--branch is no longer supported. Remove it from the command.',
    };
  }

  const sources = flags['--source'];
  if (sources !== undefined) {
    return { error: sourceReplacement(sources) };
  }

  if (flags['--expand'] !== undefined) {
    return {
      error:
        '--expand was removed. Full runtime messages are shown by default; remove the option.',
    };
  }

  const requestId = flags['--request-id'];
  const levels = flags['--level'];
  const statusCode = flags['--status-code']?.trim();

  const translated: string[] = [];
  const filters: string[] = [];
  if (requestId !== undefined) {
    if (!SIMPLE_VALUE.test(requestId)) {
      return { error: requestIdError(requestId) };
    }
    translated.push('--request-id');
    filters.push(`requestId:"${requestId}"`);
  }
  if (levels !== undefined) {
    // Only runtime logs have a level field, and --status-code selects
    // requests.
    if (
      !levels.every(level => OLD_LEVELS.has(level)) ||
      (explicitSource !== undefined && explicitSource !== 'runtime') ||
      statusCode !== undefined
    ) {
      return { error: levelError(levels) };
    }
    translated.push('--level');
    filters.push(alternatives('level', levels));
  }
  let source: 'requests' | undefined;
  if (statusCode !== undefined) {
    const filter = statusFilter(statusCode);
    if (filter === undefined || explicitSource === 'runtime') {
      return { error: statusCodeError(statusCode) };
    }
    translated.push('--status-code');
    filters.push(filter);
    source = 'requests';
  }

  if (next && translated.length > 0) {
    return {
      error: `${translated[0]} can't be combined with --next. The cursor keeps the original target, filter, and time window.`,
    };
  }

  const warnings: string[] = [];
  for (const flag of ['--no-branch', '--no-follow'] as const) {
    if (flags[flag] !== undefined) {
      warnings.push(`${flag} was removed and has no effect. It was ignored.`);
    }
  }

  if (translated.length === 0) {
    return { warnings, translated };
  }

  if (query) {
    filters.push(query);
  }
  const filter =
    filters.length === 1
      ? filters[0]
      : filters.map(clause => `(${clause})`).join(' AND ');
  return { warnings, filter, source, translated };
}

// Options that the replacement command leaves out: the token (a secret), the
// options that `--query` replaces, and options that change nothing.
const OMITTED_OPTIONS = new Set([
  '--token',
  '--query',
  '--follow',
  '--next',
  '--help',
  '--version',
  ...legacyLogsOptions.map(option => `--${option.name}`),
]);

/**
 * The invocation with the removed filter options replaced by `--query
 * <filter>`, so it keeps the target, time window, limit, and output options.
 * Built from the parsed flags, so every option uses its long name.
 */
export function replacementCommand(
  flags: Record<string, unknown>,
  argv: string[],
  {
    source,
    deployment,
    filter,
  }: {
    /** The data source to name in the command, if any. */
    source?: LogsSourceName;
    /** A deployment that was given as an argument, as a host or ID. */
    deployment?: string;
    filter: string;
  }
): string {
  const out = ['logs', ...(source ? [source] : [])];
  const seen = new Set<string>();
  for (const [typedName, value] of Object.entries(flags)) {
    const name = typedName === '--team' ? '--scope' : typedName;
    if (OMITTED_OPTIONS.has(name) || seen.has(name)) {
      continue;
    }
    seen.add(name);
    if (name === '--non-interactive') {
      // `arg` reads `--non-interactive=false` as true.
      out.push(
        argvHasNonInteractive(argv)
          ? '--non-interactive'
          : '--non-interactive=false'
      );
      continue;
    }
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item === true) {
        out.push(name);
      } else if (typeof item === 'string' || typeof item === 'number') {
        out.push(name, quoteArg(String(item)));
      }
    }
  }
  // As in `stripSensitiveAuthArgs`: with `--api`, the token this run passed
  // is named, not dropped, so the command can't go there with another token.
  if (seen.has('--api') && hasTokenArg(argv)) {
    out.push('--token', TOKEN_PLACEHOLDER);
  }
  if (deployment !== undefined && !seen.has('--deployment')) {
    out.push('--deployment', quoteArg(deployment));
  }
  out.push('--query', shellQuote(filter));
  return getCommandName(out.join(' '));
}

/** The warning for removed filter options that run as `command`. */
export function translationWarning(
  translated: string[],
  command: string
): string {
  const names =
    translated.length === 1
      ? `${translated[0]} was`
      : `${translated.slice(0, -1).join(', ')} and ${translated[translated.length - 1]} were`;
  return `${names} removed. Running ${command} instead. Use that command next time.`;
}

/** Single-quotes `value` for a shell, as the other suggested commands do. */
function shellQuote(value: string): string {
  return value.includes("'") ? quoteArg(value) : `'${value}'`;
}
