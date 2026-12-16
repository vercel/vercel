import chalk from 'chalk';
import stripAnsi from 'strip-ansi';
import stringWidth from 'string-width';
import { z } from 'zod';
import type Client from '../../util/client';
import output from '../../output-manager';
import { getErrorRecovery } from '../../util/error-recovery';
import { isAPIError } from '../../util/errors-ts';
import { quoteArg } from '../../util/flags/quote-arg';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { isGuidanceEnabled } from '../../util/guidance/is-enabled';
import {
  type EventsResult,
  type ExcludedInterval,
  fetchEventPages,
  InvalidEventsResponseError,
  RecordTooLargeError,
  sortIntervals,
} from '../../util/observability/events';
import {
  recordLine,
  summaryLine,
  writeJsonError,
} from '../../util/observability/jsonl';
import { warningLine } from '../logs/json-output';
import table from '../../util/output/table';
import { remoteText } from '../../util/output/remote-text';
import { getCommandName, getCommandNamePlain } from '../../util/pkg-name';
import { printNextPageCommand } from '../../util/pagination';
import { getRenamedOption } from '../../util/renamed-option';
import type { TracesTelemetryClient } from '../../util/telemetry/commands/traces';
import { searchSubcommand } from './command';
import { formatDuration } from './format';
import {
  addSpanQueryIssueDetails,
  DASHBOARD_SEARCH_MAX_LENGTH,
  dashboardSearchFromApiFilter,
  resolveSpanContinuation,
  resolveSpanQuery,
  spanSearchDashboardUrl,
  trackSpanQueryOptions,
  isoDateTimeSchema,
  spanContinuationToken,
  spanEventsRequest,
  SPAN_KINDS,
  type SpanQuery,
} from './query';
import {
  handleTracingApiError,
  invalidArguments,
  tracingErrorMessage,
  tracingErrorReason,
} from './config/errors';

const INVALID_RESPONSE_MESSAGE =
  'The Observability API returned an invalid span search response.';

const spanSchema = z.object({
  span: z
    .object({
      startTime: isoDateTimeSchema,
      traceId: z.string(),
      id: z.string(),
      parentSpanId: z.string().nullable(),
      isRoot: z.number(),
      traceState: z.string(),
      name: z.string(),
      kind: z.string(),
      status: z.object({
        code: z.string(),
        message: z.string(),
      }),
      duration: z.number(),
      attributes: z.record(z.string(), z.unknown()),
      events: z
        .array(
          z.object({
            name: z.string(),
            timestamp: isoDateTimeSchema,
            attributes: z.record(z.string(), z.unknown()),
          })
        )
        .optional(),
      links: z
        .array(
          z.object({
            traceId: z.string(),
            spanId: z.string(),
            traceState: z.string(),
            attributes: z.record(z.string(), z.unknown()),
          })
        )
        .optional(),
    })
    .passthrough(),
  resource: z.object({
    attributes: z.record(z.string(), z.unknown()),
  }),
});

const spansSchema = z.array(spanSchema);

type Span = z.infer<typeof spanSchema>;

const DEFAULT_NAME_MAX_WIDTH = 60;
const MIN_NAME_WIDTH = 24;
const COLUMN_GAP = 2;
const DEFAULT_TERMINAL_COLUMNS = 80;
const TRACE_ID_RE = /^[a-fA-F0-9]{32}$/;
const IDENTIFIER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

function truncateWidth(
  value: string,
  maxWidth: number,
  omission = '…'
): string {
  if (stringWidth(value) <= maxWidth) return value;
  const omissionWidth = stringWidth(omission);
  if (maxWidth <= omissionWidth) return omission.slice(0, maxWidth);
  const budget = maxWidth - omissionWidth;
  let out = '';
  let width = 0;
  for (const char of Array.from(value)) {
    const charWidth = stringWidth(char);
    if (width + charWidth > budget) break;
    out += char;
    width += charWidth;
  }
  return `${out}${omission}`;
}

function cell(value: string | null): string {
  if (!value) return '-';
  return remoteText(value) || '-';
}

function stringAttribute(
  attributes: Record<string, unknown>,
  key: string
): string | null {
  const value = attributes[key];
  return typeof value === 'string' ? value : null;
}

const spanColumns = {
  'span.startTime': {
    header: 'TIME',
    format: (event: Span) => new Date(event.span.startTime).toISOString(),
  },
  'span.duration': {
    header: 'DURATION',
    format: (event: Span) =>
      formatDuration(event.span.duration * 1000, {
        ascii: process.env.TERM === 'dumb',
      }),
  },
  'span.name': {
    header: 'SPAN NAME',
    format: (event: Span, maxWidth = DEFAULT_NAME_MAX_WIDTH) =>
      truncateWidth(
        cell(event.span.name),
        maxWidth,
        process.env.TERM === 'dumb' ? '...' : '…'
      ),
  },
  'span.status.code': {
    header: 'STATUS',
    format: (event: Span) => {
      const code = remoteText(event.span.status.code).toUpperCase();
      return code === 'ERROR' ? chalk.red('ERROR') : code || '-';
    },
  },
  'service.name': {
    header: 'SERVICE NAME',
    format: (event: Span) => {
      const serviceName = stringAttribute(
        event.resource.attributes,
        'service.name'
      );
      const clean = serviceName ? remoteText(serviceName) : '';
      return clean.startsWith('vercel.') ? `▲ ${clean}` : clean || '-';
    },
  },
  environment: {
    header: 'ENVIRONMENT',
    format: (event: Span) =>
      cell(
        stringAttribute(
          event.resource.attributes,
          'deployment.environment.name'
        )
      ),
  },
  'request.id': {
    header: 'REQUEST ID',
    format: (event: Span) =>
      cell(
        stringAttribute(event.span.attributes, 'vercel.request_id')
          ?.split('::')
          .at(-1) ?? null
      ),
  },
  'trace.id': {
    header: 'TRACE ID',
    format: (event: Span) => cell(event.span.traceId),
  },
  'span.id': {
    header: 'SPAN ID',
    format: (event: Span) => cell(event.span.id),
  },
  'parent.id': {
    header: 'PARENT ID',
    format: (event: Span) => cell(event.span.parentSpanId),
  },
  'span.kind': {
    header: 'SPAN KIND',
    format: (event: Span) => {
      const kind = remoteText(event.span.kind);
      return (
        SPAN_KINDS.find(
          (name, index) => kind === String(index) || kind.toUpperCase() === name
        ) ??
        (kind || '-')
      );
    },
  },
} satisfies Record<
  string,
  { header: string; format: (span: Span, maxWidth?: number) => string }
>;

type SpanColumnKey = keyof typeof spanColumns;

const DEFAULT_COLUMNS: readonly SpanColumnKey[] = [
  'span.startTime',
  'span.duration',
  'span.name',
  'span.status.code',
  'service.name',
  'trace.id',
  'span.id',
  'parent.id',
];

const ID_DROP_ORDER: readonly SpanColumnKey[] = ['parent.id', 'span.id'];
const SECONDARY_DROP_ORDER: readonly SpanColumnKey[] = [
  'service.name',
  'span.startTime',
];

function formatSpanColumn(
  key: SpanColumnKey,
  span: Span,
  nameMaxWidth: number
): string {
  return key === 'span.name'
    ? spanColumns[key].format(span, nameMaxWidth)
    : spanColumns[key].format(span);
}

function measureColumnWidth(
  key: SpanColumnKey,
  spans: Span[],
  nameMaxWidth: number
): number {
  let width = stringWidth(spanColumns[key].header);
  for (const span of spans) {
    const value = formatSpanColumn(key, span, nameMaxWidth);
    width = Math.max(width, stringWidth(stripAnsi(value)));
  }
  return width;
}

/**
 * Fits the default span table into a TTY width by dropping secondary ID
 * columns (`parent.id`, `span.id`) first, then shortening `span.name` down to
 * `MIN_NAME_WIDTH`, and finally dropping `service.name` and `span.startTime`.
 * `trace.id`, `span.duration`, and `span.status.code` are never dropped or
 * truncated.
 */
function fitToTerminal(
  keys: readonly SpanColumnKey[],
  spans: Span[],
  maxWidth: number
): { columns: SpanColumnKey[]; nameMaxWidth: number } {
  const active = [...keys];
  const totalWidth = (cols: SpanColumnKey[], nameMaxWidth: number) =>
    cols.length === 0
      ? 0
      : cols.reduce(
          (sum, key) => sum + measureColumnWidth(key, spans, nameMaxWidth),
          0
        ) +
        COLUMN_GAP * (cols.length - 1);

  // Drop parent.id and span.id before squeezing span.name.
  for (const drop of ID_DROP_ORDER) {
    if (totalWidth(active, DEFAULT_NAME_MAX_WIDTH) <= maxWidth) {
      return { columns: active, nameMaxWidth: DEFAULT_NAME_MAX_WIDTH };
    }
    const index = active.indexOf(drop);
    if (index !== -1) {
      active.splice(index, 1);
    }
  }

  for (;;) {
    if (totalWidth(active, DEFAULT_NAME_MAX_WIDTH) <= maxWidth) {
      return { columns: active, nameMaxWidth: DEFAULT_NAME_MAX_WIDTH };
    }

    if (active.includes('span.name')) {
      const otherWidth =
        active
          .filter(key => key !== 'span.name')
          .reduce(
            (sum, key) =>
              sum + measureColumnWidth(key, spans, DEFAULT_NAME_MAX_WIDTH),
            0
          ) +
        COLUMN_GAP * (active.length - 1);
      const available = maxWidth - otherWidth;
      if (available >= MIN_NAME_WIDTH) {
        const nameMaxWidth = Math.min(DEFAULT_NAME_MAX_WIDTH, available);
        if (totalWidth(active, nameMaxWidth) <= maxWidth) {
          return { columns: active, nameMaxWidth };
        }
      }
    }

    const drop = SECONDARY_DROP_ORDER.find(key => active.includes(key));
    if (!drop) {
      return {
        columns: active,
        nameMaxWidth: active.includes('span.name')
          ? MIN_NAME_WIDTH
          : DEFAULT_NAME_MAX_WIDTH,
      };
    }
    active.splice(active.indexOf(drop), 1);
  }
}

function printSpans(
  client: Client,
  spans: Span[],
  columns: readonly SpanColumnKey[],
  fitWidth: boolean
): void {
  if (spans.length === 0) {
    client.stdout.write('No spans found for this period.\n');
    return;
  }

  const terminalColumns =
    client.stdout.columns &&
    Number.isFinite(client.stdout.columns) &&
    client.stdout.columns > 0
      ? Math.floor(client.stdout.columns)
      : DEFAULT_TERMINAL_COLUMNS;
  const layout = fitWidth
    ? fitToTerminal(columns, spans, terminalColumns)
    : { columns: [...columns], nameMaxWidth: DEFAULT_NAME_MAX_WIDTH };

  const rendered = table([
    layout.columns.map(key => spanColumns[key].header),
    ...spans.map(span =>
      layout.columns.map(key =>
        formatSpanColumn(key, span, layout.nameMaxWidth)
      )
    ),
  ])
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n');

  client.stdout.write(`${rendered}\n`);
}

function validIdentifier(value: string | undefined): string | undefined {
  return value && IDENTIFIER_RE.test(value) ? value : undefined;
}

function printInspectHint(
  client: Client,
  query: SpanQuery,
  spans: Span[]
): void {
  if (spans.length === 0 || !isGuidanceEnabled(client, undefined, true)) {
    return;
  }
  const uniqueTraceIds = new Set(spans.map(span => span.span.traceId));
  const onlyTraceId =
    uniqueTraceIds.size === 1 ? [...uniqueTraceIds][0] : undefined;
  const concreteTraceId =
    onlyTraceId && TRACE_ID_RE.test(onlyTraceId) ? onlyTraceId : undefined;
  const concreteScope =
    validIdentifier(query.scope.teamSlug) ??
    validIdentifier(query.scope.ownerId);
  const concreteProject =
    validIdentifier(query.scope.projectName) ??
    validIdentifier(query.scope.projectIds?.[0]);
  const isTemplate = !concreteTraceId || !concreteScope || !concreteProject;
  const args = [
    'traces inspect',
    concreteTraceId ?? '<TRACE_ID>',
    `--scope ${concreteScope ? quoteArg(concreteScope) : '<TEAM>'}`,
    `--project ${concreteProject ? quoteArg(concreteProject) : '<PROJECT>'}`,
  ].join(' ');
  output.print('\n');
  printNextPageCommand(getCommandNamePlain(args), 'Inspect a trace', {
    template: isTemplate,
  });
}

export default async function search(
  client: Client,
  telemetry: TracesTelemetryClient
): Promise<number> {
  let parsedArgs;
  try {
    parsedArgs = parseArguments(client.argv.slice(2), {
      ...getFlagsSpecification(searchSubcommand.options),
      // Hidden: `--json` is the only documented way to ask for JSON.
      '-j': '--json',
    });
  } catch (err) {
    return invalidArguments(
      client,
      err instanceof Error ? err.message : String(err)
    );
  }

  const { flags } = parsedArgs;
  const json = Boolean(flags['--json'] || client.nonInteractive);
  const columnsOption = flags['--columns'];
  telemetry.trackCliOptionColumns(columnsOption);
  if (parsedArgs.args.slice(2).length > 0) {
    trackSpanQueryOptions(flags, telemetry);
    return invalidArguments(
      client,
      `Unexpected argument: ${parsedArgs.args.slice(2)[0]}.`
    );
  }
  const deployment = getRenamedOption(
    flags,
    '--deployment',
    '--deployment-id',
    {
      json,
    }
  );
  if ('error' in deployment) {
    trackSpanQueryOptions(flags, telemetry);
    return invalidArguments(client, deployment.error);
  }
  const trace = getRenamedOption(flags, '--trace', '--trace-id', { json });
  if ('error' in trace) {
    trackSpanQueryOptions(flags, telemetry);
    return invalidArguments(client, trace.error);
  }
  const span = getRenamedOption(flags, '--span', '--span-id', { json });
  if ('error' in span) {
    trackSpanQueryOptions(flags, telemetry);
    return invalidArguments(client, span.error);
  }
  let columns: readonly SpanColumnKey[] = DEFAULT_COLUMNS;
  if (columnsOption !== undefined) {
    if (json) {
      return invalidArguments(
        client,
        '`--columns` cannot be combined with `--json` or `--non-interactive`.'
      );
    }
    const names = columnsOption.split(',').map(name => name.trim());
    if (names.some(name => !Object.hasOwn(spanColumns, name))) {
      return invalidArguments(
        client,
        `Invalid column selection. Available columns: ${Object.keys(spanColumns).join(', ')}.`
      );
    }
    if (new Set(names).size !== names.length) {
      return invalidArguments(
        client,
        'Columns cannot repeat. List each column once.'
      );
    }
    columns = names as SpanColumnKey[];
  }
  const fitWidth = Boolean(client.stdout.isTTY && columnsOption === undefined);
  const resolved =
    flags['--next'] !== undefined
      ? resolveSpanContinuation(client, flags, telemetry)
      : await resolveSpanQuery(client, flags, telemetry);
  if ('exitCode' in resolved) return resolved.exitCode;
  const query: SpanQuery = resolved;
  for (const { warning } of [deployment, trace, span]) {
    if (warning) {
      client.stdout.write(warningLine(warning));
    }
  }

  // The token carries the team, project, filters, and window, so only the
  // output mode, page size, and columns carry over to the next page. The
  // resolved format is kept even when it came from `--non-interactive` or
  // agent detection, and an explicit interaction override is repeated so the
  // next run resolves the same way.
  const interactionOverride = explicitInteractionOverride(client.argv);
  const nextPageArgs = (token: string): string =>
    [
      'traces search',
      `--next ${token}`,
      ...(json ? ['--json'] : []),
      ...(interactionOverride ? [interactionOverride] : []),
      ...(flags['--limit'] !== undefined
        ? [`--limit ${flags['--limit']}`]
        : []),
      ...(columnsOption !== undefined
        ? [`--columns ${quoteArg(columnsOption)}`]
        : []),
    ].join(' ');

  const pages = fetchEventPages(
    client,
    spanEventsRequest(query),
    query.limit,
    query.startCursor
  );
  const spans: Span[] = [];
  const excludedIntervals = new Map<string, ExcludedInterval>();
  let received = 0;
  // The cursor after the last page received, used to retry a failed page.
  let resumeCursor = query.startCursor;
  let result: EventsResult;

  if (!json) output.spinner('Searching spans…');
  for (;;) {
    let page;
    try {
      page = await pages.next();
    } catch (err) {
      return reportFailure(err);
    }
    if (page.done) {
      result = page.value;
      break;
    }
    const parsed = spansSchema.safeParse(page.value.events);
    if (!parsed.success) {
      return reportFailure(new InvalidEventsResponseError());
    }
    for (const interval of page.value.excludedIntervals) {
      excludedIntervals.set(`${interval.start}/${interval.end}`, interval);
    }
    if (json) {
      // Write the unchanged API event so fields the CLI doesn't know about
      // pass through.
      client.stdout.write(
        page.value.events.map(event => recordLine('span', event)).join('')
      );
    } else {
      spans.push(...parsed.data);
    }
    received += page.value.events.length;
    resumeCursor = page.value.nextCursor ?? undefined;
  }
  if (!json) output.stopSpinner();

  const intervals = sortIntervals(excludedIntervals.values());
  const nextToken = result.nextCursor
    ? spanContinuationToken(query, result.nextCursor)
    : null;
  const dashboardUrl = spanSearchDashboardLink(query);

  if (json) {
    client.stdout.write(
      summaryLine({
        recordsReturned: received,
        timeRange: query.timeRange,
        pagination: { hasMore: result.hasMore, next: nextToken },
        excludedIntervals: intervals,
        ...(dashboardUrl ? { dashboardUrl } : {}),
      })
    );
    return 0;
  }

  printSpans(client, spans, columns, fitWidth);
  if (intervals.length > 0) {
    output.warning(
      'Results omit part of this window: some data is unavailable to this query. Use --json to see the excluded intervals.'
    );
  }
  if (result.hasMore) {
    output.log('More spans matched.');
    if (nextToken) {
      output.print('\n');
      printNextPageCommand(getCommandNamePlain(nextPageArgs(nextToken)));
    } else {
      output.print('Narrow the query or increase --limit to see the rest.\n');
    }
  }
  printInspectHint(client, query, spans);
  if (dashboardUrl) {
    output.print('\n');
    printNextPageCommand(dashboardUrl, 'View in dashboard');
  }
  return 0;

  function reportFailure(err: unknown): number {
    if (!json) output.stopSpinner();
    if (err instanceof InvalidEventsResponseError) {
      err = new Error(INVALID_RESPONSE_MESSAGE);
    }
    // API details first, then the CLI's advice, so the hint reads last.
    addSpanQueryIssueDetails(err);
    if (
      query.startCursor &&
      received === 0 &&
      isAPIError(err) &&
      err.status === 400
    ) {
      err.serverMessage = `${err.serverMessage}. The cursor may have expired. Run the search again without --next.`;
      err.message = `${err.serverMessage} (${err.status})`;
    }

    // Retrying from the same cursor reaches the same oversized record, so
    // that failure gets no retry command.
    const retryToken =
      received > 0 && resumeCursor && !(err instanceof RecordTooLargeError)
        ? spanContinuationToken(query, resumeCursor)
        : null;

    // Once span lines are on stdout, a failure must not add anything there:
    // one compact error document goes to stderr instead of a summary, like
    // `vercel logs`, and the process keeps running so telemetry flushes.
    if (json && received > 0) {
      return writeJsonError(
        client,
        {
          status: 'error',
          reason: tracingErrorReason(err),
          message: tracingErrorMessage(err),
          ...(isAPIError(err) && err.status === 429
            ? getErrorRecovery(err, client)
            : {}),
          data: progressFor(query, received, retryToken, excludedIntervals),
          ...(retryToken
            ? {
                next: [
                  {
                    command: getCommandNamePlain(nextPageArgs(retryToken)),
                    when: 'Retry the failed page',
                  },
                ],
              }
            : {}),
        },
        1
      );
    }

    // Spans already received stay in the output; the error says how many and
    // how to fetch the page that failed.
    if (!json && spans.length > 0) {
      printSpans(client, spans, columns, fitWidth);
    }
    const exitCode = handleTracingApiError(client, err);
    if (received > 0) {
      output.error(
        `Output is incomplete: ${received} spans were printed before the failure.`
      );
      if (retryToken) {
        output.print(
          `Retry the failed page:\n  ${getCommandName(nextPageArgs(retryToken))}\n`
        );
      }
    }
    return exitCode;
  }
}

/**
 * The `--non-interactive` override on the command line, normalized to how the
 * entry point resolves it: `--non-interactive=false` turns it off, any other
 * use turns it on. (`--non-interactive false` with a separate value fails
 * this command's parser as an unexpected argument, so it never gets here.)
 */
function explicitInteractionOverride(argv: string[]): string | undefined {
  const args = argv.slice(2);
  const end = args.indexOf('--');
  for (const arg of end === -1 ? args : args.slice(0, end)) {
    if (arg === '--non-interactive=false') return '--non-interactive=false';
    if (arg === '--non-interactive' || arg.startsWith('--non-interactive=')) {
      return '--non-interactive';
    }
  }
  return undefined;
}

function spanSearchDashboardLink(query: SpanQuery): string | undefined {
  const search = dashboardSearchFromApiFilter(query.filter);
  if (search && search.length > DASHBOARD_SEARCH_MAX_LENGTH) {
    output.debug(
      `Skipping dashboard link: the search is longer than the dashboard's ${DASHBOARD_SEARCH_MAX_LENGTH} characters.`
    );
    return undefined;
  }
  // A `--next` token has no slug or project name, and page 1 already printed
  // the same link, so skip the lookups that could stall the output.
  if (!query.scope.teamSlug) return undefined;
  return spanSearchDashboardUrl({
    teamSlug: query.scope.teamSlug,
    projectName: query.scope.projectName,
    timeRange: query.timeRange,
    search,
  });
}

function progressFor(
  query: SpanQuery,
  received: number,
  retryToken: string | null,
  excludedIntervals: Map<string, ExcludedInterval>
) {
  return {
    recordsReturned: received,
    outputIncomplete: true,
    timeRange: query.timeRange,
    pagination: { hasMore: true, next: retryToken },
    excludedIntervals: sortIntervals(excludedIntervals.values()),
  };
}
