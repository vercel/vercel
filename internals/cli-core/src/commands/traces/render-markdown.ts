import {
  MAX_TREE_DEPTH,
  SPAN_STATUS_ERROR,
  SPAN_STATUS_OK,
  analyze,
  collapseRows,
  coveredUs,
  displayName,
  expandRows,
  readEndpoint,
  runsOutsideRoot,
  selfTimeUs,
} from './analyze';
import ellipsis from '../../util/output/ellipsis';
import { remoteText } from '../../util/output/remote-text';
import { formatPct } from './format';
import { readAttrHints, redactUrlsInText } from './redact';
import type { AnalyzedTrace, Span, SpanGroup, Trace } from './types';

const UNKNOWN = '<unknown>';
const ATTR_VALUE_MAX_LEN = 80;
const TRACE_ID_MAX_LEN = 13;
const URL_OR_PATH_HINT_KEYS = new Set<string>([
  'http.url',
  'url.full',
  'http.target',
  'url.path',
]);
// Rows kept in the span tree. Sentry's MCP server caps its tree at 96 spans.
export const MAX_TREE_ROWS = 96;
const MAX_SELF_TIME_ROWS = 5;
// The widest tables pad their Span/Operation and Status cells. One span named
// after a long URL would otherwise make every row of the table that wide.
const MAX_SPAN_PAD = 40;
const MAX_STATUS_PAD = 16;

export type RenderMarkdownOptions = {
  requestId?: string;
  partial?: boolean;
  // List every span: no row cap and no grouping of same-name siblings.
  full?: boolean;
};

export function renderMarkdown(
  trace: Trace,
  options: RenderMarkdownOptions
): string {
  const analysis = analyze(trace);
  const sections: string[] = [];
  sections.push(renderHeader(analysis, options));
  if (analysis.errorSpans.length > 0) {
    sections.push(renderErrors(analysis));
  }
  if (trace.spans.length > 1) {
    const selfTime = renderSelfTime(analysis);
    if (selfTime) {
      sections.push(selfTime);
    }
  }
  if (analysis.repeatedOps.length > 0) {
    sections.push(renderRepeatedOps(analysis));
  }
  sections.push(renderTree(analysis, options.full));
  return `${sections.join('\n\n')}\n`;
}

/**
 * Wraps remote text in a Markdown inline code span so attacker-influenced
 * values cannot inject active links, autolinks, emphasis, or HTML.
 */
function mdCode(value: string): string {
  const cleaned = remoteText(value);
  let longest = 0;
  for (const match of cleaned.matchAll(/`+/g)) {
    if (match[0].length > longest) {
      longest = match[0].length;
    }
  }
  const fence = '`'.repeat(longest + 1);
  const needsPadding =
    cleaned.startsWith('`') ||
    cleaned.endsWith('`') ||
    ((cleaned.startsWith(' ') || cleaned.endsWith(' ')) &&
      cleaned.trim().length > 0);
  return needsPadding
    ? `${fence} ${cleaned} ${fence}`
    : `${fence}${cleaned}${fence}`;
}

function formatHintValue(value: string): string {
  const short = ellipsis(value, ATTR_VALUE_MAX_LEN);
  return /^\d{1,4}$/.test(short) ? short : mdCode(short);
}

function renderHeader(
  analysis: AnalyzedTrace,
  options: { requestId?: string; partial?: boolean }
): string {
  const {
    trace,
    root,
    rootDurationUs,
    traceDurationUs,
    waitUntilAfterRootUs,
    errorSpans,
  } = analysis;
  const { method, target, status } = readEndpoint(root?.attributes);
  const endpoint = formatEndpoint(method, target, status);
  const duration = formatMs(rootDurationUs);
  const spans = formatSpansLine(trace.spans.length, errorSpans.length);
  // Spans can keep running after the root ends. Usually that is `waitUntil`
  // work, which a function does after it has sent its response.
  const reason =
    waitUntilAfterRootUs !== null
      ? `\`waitUntil\` ran for ${formatMs(waitUntilAfterRootUs)} after the response`
      : 'spans run outside the root span';
  // A root that is not an HTTP request, such as a queue or stream handler,
  // has no endpoint, so it is named instead.
  const isRequest = method !== undefined || target !== undefined;

  const lines = [
    `# Trace ${mdCode(ellipsis(remoteText(trace.traceId), TRACE_ID_MAX_LEN))}`,
    '',
    `- **Trace id:** ${mdCode(trace.traceId)}`,
    ...(options.requestId !== undefined
      ? [`- **Request id:** ${mdCode(options.requestId)}`]
      : []),
    !isRequest && root?.name
      ? `- **Root span:** ${mdCode(displayName(root))}`
      : `- **Endpoint:** ${endpoint}`,
    `- **Duration:** ${duration}`,
    ...(runsOutsideRoot(analysis)
      ? [
          `- **Timeline:** ${formatMs(traceDurationUs)}, because ${reason}. Percentages are of the timeline.`,
        ]
      : []),
    `- **Spans:** ${spans}`,
  ];
  if (options.partial) {
    lines.push(
      '',
      '> **Warning:** This trace is incomplete. It exceeded the span limit, so some spans are missing.'
    );
  }
  return lines.join('\n');
}

function renderErrors(analysis: AnalyzedTrace): string {
  const lines = [`## Errors (${analysis.errorSpans.length})`, ''];
  for (const span of analysis.errorSpans) {
    const name = mdCode(displayName(span));
    const cleanedMessage = span.status?.message
      ? redactUrlsInText(span.status.message)
      : '';
    const header = cleanedMessage
      ? `${name} — ${mdCode(cleanedMessage)}`
      : name;
    lines.push(`- ${header}`);
    for (const hint of readAttrHints(span.attributes)) {
      lines.push(`  - ${hint.key}: ${formatHintValue(hint.value)}`);
    }
  }
  return lines.join('\n');
}

/**
 * Spans that spent the most time in their own code rather than waiting on
 * children. This is usually where to look first.
 */
function renderSelfTime(analysis: AnalyzedTrace): string | undefined {
  const { traceDurationUs } = analysis;
  const showPctColumn = traceDurationUs !== null && traceDurationUs > 0;
  const slowest = [...analysis.spanInfo.values()]
    .filter(info => info.selfTimeUs !== null && info.selfTimeUs > 0)
    .sort((a, b) => (b.selfTimeUs ?? 0) - (a.selfTimeUs ?? 0))
    .slice(0, MAX_SELF_TIME_ROWS);
  if (slowest.length === 0) {
    return undefined;
  }

  const columns: Column[] = [
    { title: 'Span', maxPad: MAX_SPAN_PAD },
    { title: 'Self time', right: true },
    { title: 'Duration', right: true },
  ];
  if (showPctColumn) {
    columns.push({ title: '% of trace', right: true });
  }
  const rows = slowest.map(info => {
    const cells = [
      escapeCell(mdCode(displayName(info.span))),
      formatMs(info.selfTimeUs),
      formatMs(info.durationUs),
    ];
    if (showPctColumn && traceDurationUs !== null) {
      cells.push(formatPct(info.selfTimeUs, traceDurationUs));
    }
    return cells;
  });
  return ['## Slowest by self time', '', ...formatTable(columns, rows)].join(
    '\n'
  );
}

function renderRepeatedOps(analysis: AnalyzedTrace): string {
  const { repeatedOps, traceDurationUs } = analysis;
  const showPctColumn = traceDurationUs !== null && traceDurationUs > 0;

  const columns: Column[] = [
    { title: 'Operation', maxPad: MAX_SPAN_PAD },
    { title: 'Count', right: true },
    { title: 'Total', right: true },
    { title: 'Per call', right: true },
  ];
  if (showPctColumn) {
    columns.push({ title: '% of trace', right: true });
  }
  const rows = repeatedOps.map(op => {
    const cells = [
      escapeCell(mdCode(op.name)),
      String(op.count),
      formatMs(op.totalUs),
      formatMs(op.perCallUs),
    ];
    if (showPctColumn && traceDurationUs !== null) {
      cells.push(formatPct(op.totalUs, traceDurationUs));
    }
    return cells;
  });
  return [
    '## Repeated operations',
    '',
    'Total is wall-clock time, so calls that overlap count once.',
    '',
    ...formatTable(columns, rows),
  ].join('\n');
}

type TreeRow = SpanGroup & {
  durationUs: number | null;
  selfTimeUs: number | null;
  startOffsetUs: number | null;
  isError: boolean;
};

function renderTree(analysis: AnalyzedTrace, full?: boolean): string {
  const lines = ['## Span tree', ''];
  if (analysis.treeOrder.length === 0 && analysis.orphanOrder.length === 0) {
    lines.push('_No spans._');
    return lines.join('\n');
  }

  const toRows = full ? expandRows : collapseRows;
  const rows = toRows(analysis.treeOrder).map(g => toTreeRow(g, analysis));
  const orphanRows = toRows(analysis.orphanOrder).map(g =>
    toTreeRow(g, analysis)
  );
  // One budget across both sections. Depth 0 starts a new branch, so the
  // orphan section's parents resolve within itself.
  const all = [...rows, ...orphanRows];
  const keep = selectRows(all, full ? Number.POSITIVE_INFINITY : MAX_TREE_ROWS);
  const kept = rows.filter((_, i) => keep.has(i));
  const keptOrphans = orphanRows.filter((_, i) => keep.has(rows.length + i));

  if (!full) {
    lines.push(
      'Rows marked ×N group N sibling spans with the same name. Their times are wall-clock, so spans that overlap count once.',
      ''
    );
  }
  lines.push(...renderTreeTable(kept, analysis));
  if (keptOrphans.length > 0) {
    lines.push('', '### Orphan spans', '');
    lines.push(...renderTreeTable(keptOrphans, analysis));
  }

  const omitted = all
    .filter((_, i) => !keep.has(i))
    .reduce((count, row) => count + row.spans.length, 0);
  if (omitted > 0) {
    lines.push(
      '',
      `_${omitted} ${omitted === 1 ? 'span' : 'spans'} omitted to keep the tree short. Errors and the slowest branches are kept. Run with --full to list every span, or --json for the raw trace._`
    );
  }
  if (analysis.truncatedAtDepth) {
    lines.push('', `_Tree truncated at depth ${MAX_TREE_DEPTH}._`);
  }
  return lines.join('\n');
}

/**
 * A Markdown table with one labeled column per number, so nothing has to be
 * guessed from position. The Depth column carries the hierarchy; the Span
 * column is indented with `↳` for people reading it raw. Box-drawing
 * connectors are avoided because `│` looks like the `|` cell separator.
 */
function renderTreeTable(rows: TreeRow[], analysis: AnalyzedTrace): string[] {
  const columns: Column[] = [
    { title: 'Depth', right: true },
    { title: 'Start', right: true },
    { title: 'Duration', right: true },
    { title: 'Self time', right: true },
    { title: '% of trace', right: true },
    { title: 'Span', maxPad: MAX_SPAN_PAD },
    { title: 'Status', maxPad: MAX_STATUS_PAD },
    { title: 'Details' },
  ];
  return formatTable(
    columns,
    rows.map(row => {
      const indent = row.depth > 0 ? `${'  '.repeat(row.depth - 1)}↳ ` : '';
      const count = row.spans.length > 1 ? ` ×${row.spans.length}` : '';
      return treeRowCells(
        row,
        `${indent}${escapeCell(mdCode(row.name))}${count}`,
        analysis
      );
    })
  );
}

type Column = { title: string; right?: boolean; maxPad?: number };

/**
 * Renders a Markdown table with cells padded to their column's width, so the
 * columns line up when read as plain text in a terminal. The padding is still
 * valid Markdown.
 *
 * A column pads to at most `maxPad`, and a last column of text only to its
 * title. A longer cell makes its own row longer and no other, so the lines
 * stay short enough not to wrap.
 */
function formatTable(columns: Column[], rows: string[][]): string[] {
  const widths = columns.map((column, i) => {
    // `---:` needs at least four characters.
    const narrowest = Math.max(column.title.length, column.right ? 4 : 3);
    if (i === columns.length - 1 && !column.right) {
      return narrowest;
    }
    const widest = Math.max(0, ...rows.map(row => textWidth(row[i] ?? '')));
    return Math.max(
      narrowest,
      Math.min(widest, column.maxPad ?? Number.POSITIVE_INFINITY)
    );
  });
  const pad = (text: string, i: number) => {
    const fill = ' '.repeat(Math.max(0, widths[i] - textWidth(text)));
    return columns[i].right ? `${fill}${text}` : `${text}${fill}`;
  };
  const line = (cells: string[]) =>
    `| ${cells.map((cell, i) => pad(cell, i)).join(' | ')} |`;
  return [
    line(columns.map(column => column.title)),
    `| ${columns
      .map((column, i) =>
        column.right ? `${'-'.repeat(widths[i] - 1)}:` : '-'.repeat(widths[i])
      )
      .join(' | ')} |`,
    ...rows.map(line),
  ];
}

function textWidth(text: string): number {
  return [...text].length;
}

function toTreeRow(group: SpanGroup, analysis: AnalyzedTrace): TreeRow {
  let startOffsetUs: number | null = null;
  for (const span of group.spans) {
    const info = analysis.spanInfo.get(span.spanId);
    if (info?.startOffsetUs != null) {
      startOffsetUs =
        startOffsetUs === null
          ? info.startOffsetUs
          : Math.min(startOffsetUs, info.startOffsetUs);
    }
  }
  // Sibling spans in a group often run at the same time, so their durations
  // cannot be added up: the sum can exceed the whole trace.
  return {
    ...group,
    durationUs: coveredUs(group.spans),
    selfTimeUs: selfTimeUs(
      group.spans,
      span => analysis.childrenByParent.get(span.spanId) ?? []
    ),
    startOffsetUs,
    isError: group.spans.some(span => span.status?.code === SPAN_STATUS_ERROR),
  };
}

/**
 * Picks at most `cap` rows to show: errors first, then the longest rows, each
 * with its ancestors so the tree keeps its shape. Returns row indexes.
 */
function selectRows(rows: TreeRow[], cap: number): Set<number> {
  const keep = new Set<number>();
  if (rows.length <= cap) {
    rows.forEach((_, i) => keep.add(i));
    return keep;
  }

  const parent: number[] = [];
  const stack: number[] = [];
  rows.forEach((row, i) => {
    stack.length = row.depth;
    parent.push(row.depth > 0 ? (stack[row.depth - 1] ?? -1) : -1);
    stack[row.depth] = i;
  });

  const order = rows
    .map((_, i) => i)
    .sort((a, b) => {
      if (rows[a].isError !== rows[b].isError) {
        return rows[a].isError ? -1 : 1;
      }
      const durationA = rows[a].durationUs ?? -1;
      const durationB = rows[b].durationUs ?? -1;
      return durationB - durationA || a - b;
    });
  for (const i of order) {
    if (keep.size >= cap) {
      break;
    }
    const chain: number[] = [];
    for (let j = i; j !== -1 && !keep.has(j); j = parent[j]) {
      chain.push(j);
    }
    if (keep.size + chain.length <= cap) {
      for (const j of chain) {
        keep.add(j);
      }
    }
  }
  return keep;
}

function treeRowCells(
  row: TreeRow,
  label: string,
  analysis: AnalyzedTrace
): string[] {
  const { traceDurationUs, rootStartUs } = analysis;
  const start =
    rootStartUs === null || row.startOffsetUs === null
      ? UNKNOWN
      : `+${formatMs(row.startOffsetUs)}`;
  const pct =
    traceDurationUs !== null && traceDurationUs > 0
      ? formatPct(row.durationUs, traceDurationUs)
      : UNKNOWN;
  // A hint from one span would mislead on a grouped row. A URL or path hint
  // that repeats the span's name adds nothing.
  const hint =
    row.spans.length === 1
      ? readAttrHints(row.spans[0].attributes).find(
          ({ key, value }) =>
            !(URL_OR_PATH_HINT_KEYS.has(key) && row.name.includes(value))
        )
      : undefined;
  const cells = [
    String(row.depth),
    start,
    formatMs(row.durationUs),
    formatMs(row.selfTimeUs),
    pct,
    label,
    escapeCell(formatStatus(row.spans)),
    hint ? `${hint.key}: ${escapeCell(formatHintValue(hint.value))}` : '',
  ];
  return cells;
}

/**
 * Escapes table cell separators. GFM splits on `|` even inside code spans, so
 * this always runs after `mdCode`. Any backslashes right before `|` are doubled
 * so every pipe is preceded by an odd number of backslashes and can never act
 * as an unescaped table cell boundary.
 */
function escapeCell(value: string): string {
  if (!value.includes('|')) {
    return value;
  }
  let out = '';
  let backslashes = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '\\') {
      backslashes++;
      out += ch;
    } else if (ch === '|') {
      out += `${'\\'.repeat(backslashes + 1)}|`;
      backslashes = 0;
    } else {
      backslashes = 0;
      out += ch;
    }
  }
  return out;
}

function formatStatus(spans: Span[]): string {
  const failed = spans.filter(span => span.status?.code === SPAN_STATUS_ERROR);
  if (failed.length > 0) {
    const rawMessage = failed.find(span => span.status?.message)?.status
      ?.message;
    const message = rawMessage ? redactUrlsInText(rawMessage) : '';
    const label =
      spans.length > 1
        ? `error (${failed.length} of ${spans.length})`
        : 'error';
    return message ? `${label}: ${mdCode(message)}` : label;
  }
  if (spans.some(span => span.status?.code === SPAN_STATUS_OK)) {
    return 'ok';
  }
  return 'unset';
}

function formatEndpoint(
  method: string | undefined,
  target: string | undefined,
  status: string | undefined
): string {
  const cleanMethod = method !== undefined ? remoteText(method) : undefined;
  const cleanTarget = target !== undefined ? remoteText(target) : undefined;
  const left =
    cleanMethod && cleanTarget
      ? `${cleanMethod} ${cleanTarget}`
      : (cleanMethod ?? cleanTarget);
  const path = left ? mdCode(left) : UNKNOWN;
  if (status !== undefined) {
    const cleanStatus = remoteText(status);
    const renderedStatus = /^\d{3}$/.test(cleanStatus)
      ? cleanStatus
      : mdCode(cleanStatus);
    return `${path} → ${renderedStatus}`;
  }
  return path;
}

function formatSpansLine(count: number, errors: number): string {
  if (errors === 0) {
    return String(count);
  }
  const label = errors === 1 ? 'error' : 'errors';
  return `${count} (${errors} ${label})`;
}

/**
 * Formats a duration in milliseconds only, so every number in the Markdown
 * output compares directly without unit conversion.
 */
export function formatMs(us: number | null): string {
  if (us === null) {
    return UNKNOWN;
  }
  const ms = us / 1000;
  if (ms === 0) {
    return '0ms';
  }
  if (ms < 1) {
    return `${ms.toFixed(2)}ms`;
  }
  if (ms < 1000) {
    return `${ms.toFixed(1)}ms`;
  }
  return `${Math.round(ms)}ms`;
}
