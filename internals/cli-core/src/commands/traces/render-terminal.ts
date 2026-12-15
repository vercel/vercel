import chalk from 'chalk';
import stripAnsi from 'strip-ansi';
import stringWidth from 'string-width';
import { formatAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import {
  MAX_TREE_DEPTH,
  SPAN_STATUS_ERROR,
  analyze,
  collapseRows,
  coveredUs,
  displayName,
  expandRows,
  readEndpoint,
  runsOutsideRoot,
} from './analyze';
import { formatDuration as formatDurationUs, formatPct } from './format';
import { readAttrHints, redactUrlsInText } from './redact';
import type { Span, SpanGroup, Trace } from './types';

export type TraceTerminalOptions = {
  requestId?: string;
  columns?: number;
  color?: boolean;
  unicode?: boolean;
  // The API returned only part of the trace because it hit the span limit.
  partial?: boolean;
  // Give every span its own row instead of grouping same-name siblings.
  full?: boolean;
};

// Columns left free on the right so output survives small window resizes.
const RIGHT_MARGIN = 4;
const DEFAULT_COLUMNS = 80;
const MIN_COLUMNS = 20;
// Narrower terminals get the tree and timings without bars.
const MIN_CHART_COLUMNS = 60;
const MIN_NAME_WIDTH = 16;
const MIN_BAR_WIDTH = 10;
// The share meter beside a repeated operation. It stays this short on any
// terminal so it is not mistaken for the timeline below it.
const SHARE_BAR_WIDTH = 10;
const GAP = '  ';

function truncateMiddle(
  value: string,
  width: number,
  omission: string
): string {
  if (stringWidth(value) <= width) return value;
  if (width <= 1) return omission.slice(0, width);
  const remaining = width - 1;
  const characters = Array.from(value);
  let head = '';
  let tail = '';
  for (const character of characters) {
    if (stringWidth(head + character) > Math.ceil(remaining / 2)) break;
    head += character;
  }
  for (const character of characters.reverse()) {
    if (stringWidth(character + tail) > Math.floor(remaining / 2)) break;
    tail = character + tail;
  }
  return `${head}${omission}${tail}`;
}

function padEndWidth(value: string, width: number): string {
  return value + ' '.repeat(Math.max(0, width - stringWidth(value)));
}

/** Wraps to `columns`, starting continuation lines with `indent` spaces. */
function wrapLine(value: string, columns: number, indent = 2): string[] {
  const lines: string[] = [];
  let remaining = Array.from(value);
  while (stringWidth(remaining.join('')) > columns) {
    let end = 0;
    let line = '';
    for (const character of remaining) {
      if (stringWidth(line + character) > columns) break;
      line += character;
      end++;
    }
    const space = remaining.slice(0, end + 1).lastIndexOf(' ');
    if (space > 18) end = space;
    lines.push(remaining.slice(0, end).join('').trimEnd());
    remaining = [
      ...' '.repeat(indent),
      ...remaining.slice(end).join('').trimStart(),
    ];
  }
  lines.push(remaining.join('').trimEnd());
  return lines;
}

function renderRuler(width: number, duration: number): string {
  for (const count of [5, 3, 2]) {
    const ticks = Array.from({ length: count }, (_, index) => {
      const fraction = index / (count - 1);
      const label = Number((duration * fraction).toPrecision(3)).toString();
      const position = Math.max(
        0,
        Math.min(width - label.length, Math.round(fraction * (width - 1)))
      );
      return { label, position };
    });
    if (
      ticks.some(
        (tick, index) =>
          index > 0 &&
          tick.position <=
            ticks[index - 1].position + ticks[index - 1].label.length
      )
    ) {
      continue;
    }
    const ruler = Array<string>(width).fill(' ');
    for (const { label, position } of ticks) {
      for (let index = 0; index < label.length; index++) {
        ruler[position + index] = label[index];
      }
    }
    return ruler.join('');
  }
  return ''.padEnd(width);
}

/**
 * Tree connectors for each row, based on depth alone so they work for
 * grouped rows too: `├─ child`, `│ └─ grandchild`.
 */
function buildPrefixes(rows: SpanGroup[], unicode: boolean): string[] {
  const isLast = rows.map((row, i) => {
    for (let j = i + 1; j < rows.length; j++) {
      if (rows[j].depth < row.depth) return true;
      if (rows[j].depth === row.depth) return false;
    }
    return true;
  });
  const continuing: boolean[] = [];
  return rows.map((row, i) => {
    if (row.depth === 0) {
      continuing.length = 0;
      return '';
    }
    const last = isLast[i];
    const branch = unicode ? (last ? '└─ ' : '├─ ') : last ? '\\- ' : '+- ';
    const prefix =
      Array.from({ length: row.depth - 1 }, (_, d) =>
        continuing[d] ? (unicode ? '│ ' : '| ') : '  '
      ).join('') + branch;
    continuing.length = row.depth - 1;
    continuing[row.depth - 1] = !last;
    return prefix;
  });
}

export function renderTerminal(
  trace: Trace,
  options: TraceTerminalOptions
): string {
  // The terminal's width decides whether there's room for a chart; content
  // stops RIGHT_MARGIN short of it.
  const terminalColumns =
    options.columns && Number.isFinite(options.columns) && options.columns > 0
      ? Math.max(MIN_COLUMNS + RIGHT_MARGIN, Math.floor(options.columns))
      : DEFAULT_COLUMNS + RIGHT_MARGIN;
  const columns = terminalColumns - RIGHT_MARGIN;
  const unicode = options.unicode ?? true;
  const omission = unicode ? '…' : '~';
  const times = unicode ? '×' : 'x';
  const color = new chalk.Instance({ level: options.color ? 1 : 0 });
  // analyze() decides when each span is shown starting and ending and how
  // long the timeline is, so the chart agrees with the numbers beside it.
  const analysis = analyze(trace);
  const timingOf = (span: Span) => analysis.spanInfo.get(span.spanId);
  const firstStart = analysis.timeline?.startUs ?? 0;
  const envelope = analysis.timeline?.durationUs ?? 0;
  const canChart =
    terminalColumns >= MIN_CHART_COLUMNS &&
    analysis.timeline !== null &&
    trace.spans.some(span => timingOf(span)?.endUs != null);
  // `waitUntil` work, which runs after the response, is drawn dotted.
  const backgroundGlyph = unicode ? '·' : '.';
  const formatDuration = (duration: number | null) =>
    formatDurationUs(duration, { ascii: !unicode });

  const root = analysis.root;
  const { method, target, status } = readEndpoint(root?.attributes);
  const endpoint =
    method && target
      ? `${method} ${target}`
      : root
        ? displayName(root)
        : '<unknown>';
  const summary = [
    formatDuration(analysis.rootDurationUs),
    `${trace.spans.length} ${trace.spans.length === 1 ? 'span' : 'spans'}`,
  ];
  if (analysis.errorSpans.length > 0) {
    summary.push(
      `${analysis.errorSpans.length} ${analysis.errorSpans.length === 1 ? 'error' : 'errors'}`
    );
  }
  const separator = unicode ? ' · ' : ' | ';
  // An ID that does not fit beside its label goes on the next line, so it is
  // split across lines only when it is wider than the terminal.
  const labeledId = (label: string, id: string): string[] => {
    const line = stripAnsi(formatAlignedLabel(label, id));
    return stringWidth(line) <= columns
      ? [line]
      : [`  ${label}`, ...wrapLine(`  ${id}`, columns)];
  };
  const lines = [
    ...wrapLine(
      `  ${remoteText(endpoint)}${status ? ` ${unicode ? '→' : '->'} ${remoteText(status)}` : ''}`,
      columns
    ).map(line => color.bold(line)),
    ...wrapLine(`  ${summary.join(separator)}`, columns),
    '',
    ...labeledId('Trace id', remoteText(trace.traceId)),
    ...(options.requestId !== undefined
      ? labeledId('Request id', remoteText(options.requestId))
      : []),
    ...(options.partial
      ? wrapLine(
          stripAnsi(
            formatAlignedLabel(
              'Incomplete',
              'Exceeded the span limit, so some spans are missing.'
            )
          ),
          columns
        ).map(line => color.yellow(line))
      : []),
    '',
  ];
  if (trace.spans.length === 0) {
    lines.push('  No spans.');
    return `${lines.join('\n')}\n`;
  }

  if (analysis.repeatedOps.length > 0) {
    lines.push(...renderRepeatedOps(), '');
  }

  // Same-name siblings share a row unless --full asks for every span.
  const toRows = options.full ? expandRows : collapseRows;
  const rows = toRows(analysis.treeOrder);
  const orphanRows = toRows(analysis.orphanOrder);
  const allRows = [...rows, ...orphanRows];

  const startOf = (row: SpanGroup): number | null => {
    let start: number | null = null;
    for (const span of row.spans) {
      const shown = timingOf(span)?.startUs ?? null;
      if (shown !== null) {
        start = start === null ? shown : Math.min(start, shown);
      }
    }
    return start;
  };
  // Grouped spans often run at the same time. Their durations cannot be added
  // up, or a row could take longer than the whole trace.
  const durationOf = (row: SpanGroup): number | null => coveredUs(row.spans);
  const formatStart = (row: SpanGroup) => {
    const start = startOf(row);
    return start === null ? '' : `+${formatDuration(start - firstStart)}`;
  };
  const countSuffix = (row: SpanGroup) =>
    row.spans.length > 1 ? ` ${times}${row.spans.length}` : '';

  const startWidth = Math.max(
    'Start'.length,
    ...allRows.map(row => formatStart(row).length)
  );
  const durationWidth = Math.max(
    'Duration'.length,
    ...allRows.map(row => formatDuration(durationOf(row)).length)
  );
  const prefixes = buildPrefixes(rows, unicode);
  const orphanPrefixes = buildPrefixes(orphanRows, unicode);
  // Very narrow terminals drop the Start column so names keep some room.
  const withStart =
    GAP.length + GAP.length + startWidth + GAP.length + durationWidth;
  const showStart = canChart || columns - withStart >= MIN_NAME_WIDTH;
  const fixed = showStart ? withStart : GAP.length + GAP.length + durationWidth;
  const longestLabel = Math.max(
    ...allRows.map(
      (row, i) =>
        stringWidth(
          [...prefixes, ...orphanPrefixes][i] + row.name + countSuffix(row)
        ) + 1
    )
  );
  // Names get up to 45% of the room next to the fixed columns; the bars get
  // the rest, so wide terminals show more timeline detail.
  const nameWidth = canChart
    ? Math.min(
        Math.max(MIN_NAME_WIDTH, longestLabel),
        Math.max(MIN_NAME_WIDTH, Math.floor((columns - fixed) * 0.45))
      )
    : Math.max(4, columns - fixed);
  const chartWidth = canChart ? columns - fixed - nameWidth - GAP.length : 0;
  const showTimeline = chartWidth >= MIN_BAR_WIDTH;

  const startHead = showStart ? `${GAP}${'Start'.padStart(startWidth)}` : '';
  const head = `  ${'Span'.padEnd(nameWidth)}${startHead}${GAP}${'Duration'.padStart(durationWidth)}`;
  if (showTimeline) {
    const unit =
      envelope < 1000 ? (unicode ? 'μs' : 'us') : envelope < 1e6 ? 'ms' : 's';
    const scale = envelope < 1000 ? 1 : envelope < 1e6 ? 1000 : 1e6;
    lines.push(
      color.dim(`${head}${GAP}Elapsed ${unit}`),
      color.dim(
        `${' '.repeat(stringWidth(head) + GAP.length)}${renderRuler(chartWidth, envelope / scale)}`.trimEnd()
      )
    );
  } else {
    lines.push(color.dim(head));
  }

  function renderBar(row: SpanGroup): string {
    const isRoot = row.spans.length === 1 && row.spans[0] === root;
    // The chart cell a moment falls in, as a fraction so callers can round.
    const cellAt = (time: number) =>
      ((time - firstStart) / envelope) * chartWidth;
    // The whole cells from `start` to `end`, or null for under one cell.
    const cellsOf = (start: number, end: number): [number, number] | null => {
      if (cellAt(end) - cellAt(start) < 1) {
        return null;
      }
      const left = Math.max(
        0,
        Math.min(chartWidth - 1, Math.floor(cellAt(start)))
      );
      return [
        left,
        Math.max(left + 1, Math.min(chartWidth, Math.ceil(cellAt(end)))),
      ];
    };

    // What the row's spans do in each cell, gathered before drawing so that
    // a grouped row looks the same whatever order its spans come in.
    const working = new Set<number>();
    const waiting = new Set<number>();
    const points = new Set<number>();
    for (const span of row.spans) {
      const timing = timingOf(span);
      if (timing?.startUs == null || timing.endUs === null) {
        continue;
      }
      const extent = cellsOf(timing.startUs, timing.endUs);
      if (!extent) {
        points.add(
          Math.max(
            0,
            Math.min(chartWidth - 1, Math.floor(cellAt(timing.startUs)))
          )
        );
        continue;
      }
      // `waitUntil` work is dotted: the `waitUntil` itself, and the part of
      // any other span in its function that runs while it does. That shows
      // why a function outlasts the request and what it was still doing. It
      // does not say the `waitUntil` was waiting for a dotted span: a trace
      // does not record that. The root is the request itself and stays whole.
      const background = new Set<number>();
      if (analysis.backgroundSpanIds.has(span.spanId)) {
        for (let cell = extent[0]; cell < extent[1]; cell++) {
          background.add(cell);
        }
      } else if (!isRoot) {
        for (const waitUntil of analysis.waitUntilWindows.get(span.spanId) ??
          []) {
          const window = timingOf(waitUntil);
          if (window?.startUs == null || window.endUs === null) {
            continue;
          }
          // Only the time the two share. Under one cell of it is left solid,
          // so a span that ends as the `waitUntil` starts keeps a clean edge
          // and a short `waitUntil` does not speckle the bars around it.
          const from = Math.max(timing.startUs, window.startUs);
          const to = Math.min(timing.endUs, window.endUs);
          const cells = to > from ? cellsOf(from, to) : null;
          for (let cell = cells?.[0] ?? 0; cell < (cells?.[1] ?? 0); cell++) {
            background.add(cell);
          }
        }
      }
      for (let cell = extent[0]; cell < extent[1]; cell++) {
        (background.has(cell) ? waiting : working).add(cell);
      }
    }

    const barGlyph = isRoot ? (unicode ? '░' : '=') : unicode ? '━' : '#';
    const pointGlyph = unicode ? '•' : '*';
    const cells = Array.from({ length: chartWidth }, (_, cell) => {
      // Foreground work wins over waiting, and a bar over a tiny sibling.
      if (working.has(cell)) return barGlyph;
      if (waiting.has(cell)) return backgroundGlyph;
      return points.has(cell) ? pointGlyph : ' ';
    });
    // Trim so the error marker sits right after the bar it belongs to.
    const bar = cells.join('').trimEnd();
    if (row.spans.some(span => span.status?.code === SPAN_STATUS_ERROR)) {
      return color.red(bar);
    }
    return isRoot ? color.dim(bar) : bar;
  }

  function renderRows(group: SpanGroup[], groupPrefixes: string[]): void {
    group.forEach((row, i) => {
      let prefix = groupPrefixes[i];
      if (prefix.length > nameWidth - 4) {
        const branch = prefix.slice(-3);
        prefix = `${omission} ${branch}`;
        if (prefix.length >= nameWidth) prefix = branch;
      }
      const suffix = countSuffix(row);
      // Truncate the name, not the count, so `×120` stays visible.
      const name = truncateMiddle(
        row.name || '<unnamed>',
        nameWidth - prefix.length - suffix.length,
        omission
      );
      const labelWidth = stringWidth(`${prefix}${name}${suffix}`);
      const paddedLabel = `${prefix}${name}${color.dim(suffix)}${' '.repeat(Math.max(0, nameWidth - labelWidth))}`;
      const start = showStart
        ? `${GAP}${color.dim(formatStart(row).padStart(startWidth))}`
        : '';
      const duration = formatDuration(durationOf(row)).padStart(durationWidth);
      const chart = showTimeline ? `${GAP}${renderBar(row)}` : '';
      const error = row.spans.some(
        span => span.status?.code === SPAN_STATUS_ERROR
      )
        ? color.red('!')
        : '';
      lines.push(
        `  ${paddedLabel}${start}${GAP}${duration}${chart}${error}`.trimEnd()
      );
    });
  }

  function renderRepeatedOps(): string[] {
    // Shares are of the whole timeline, which is longer than the root span
    // when spans keep running after it ends.
    const traceDuration = analysis.traceDurationUs;
    const hasRoot = traceDuration !== null && traceDuration > 0;
    const failedNames = new Set(
      analysis.errorSpans.map(span => displayName(span))
    );
    const opRows = analysis.repeatedOps.map(op => ({
      name: op.name,
      failed: failedNames.has(op.name),
      count: `${op.count}${times}`,
      total: formatDuration(op.totalUs),
      perCall: `${formatDuration(op.perCallUs)} each`,
      share: hasRoot ? op.totalUs / (traceDuration as number) : null,
      pct: hasRoot ? formatPct(op.totalUs, traceDuration as number) : '',
    }));
    const width = (values: string[]) =>
      values.reduce((max, value) => Math.max(max, stringWidth(value)), 0);
    const countWidth = width(opRows.map(r => r.count));
    const totalWidth = width(opRows.map(r => r.total));
    const perCallWidth = width(opRows.map(r => r.perCall));
    const pctWidth = width(opRows.map(r => r.pct));
    // Narrow terminals drop the bar, then the per-call time, then the share,
    // so rows do not wrap.
    let showBar = hasRoot;
    let showPerCall = true;
    let showPct = hasRoot;
    const fixedWidth = () =>
      GAP.length * 3 +
      countWidth +
      totalWidth +
      (showPerCall ? GAP.length + perCallWidth : 0) +
      (showBar ? GAP.length + SHARE_BAR_WIDTH : 0) +
      (showPct ? GAP.length + pctWidth : 0);
    if (columns - fixedWidth() < MIN_NAME_WIDTH) showBar = false;
    if (columns - fixedWidth() < MIN_NAME_WIDTH) showPerCall = false;
    if (columns - fixedWidth() < MIN_NAME_WIDTH) showPct = false;
    const opFixed = fixedWidth();
    const opNameWidth = Math.min(
      Math.max(MIN_NAME_WIDTH, width(opRows.map(r => r.name))),
      Math.max(1, columns - opFixed)
    );
    const barWidth = SHARE_BAR_WIDTH;
    // Dots for the unfilled part: a light line is hard to tell from the
    // filled part in fonts that draw both about as thick.
    const filledGlyph = unicode ? '━' : '#';
    const emptyGlyph = unicode ? '·' : '.';
    // The shares are of the timeline. When that is longer than the request,
    // the heading says so, or they would read as shares of the duration in
    // the summary above.
    const out = wrapLine(
      `  Repeated operations${hasRoot && runsOutsideRoot(analysis) ? `, as a share of the ${formatDuration(traceDuration)} timeline` : ''}`,
      columns
    );
    for (const row of opRows) {
      const cells = [
        padEndWidth(
          truncateMiddle(row.name, opNameWidth, omission),
          opNameWidth
        ),
        row.count.padStart(countWidth),
        row.total.padStart(totalWidth),
      ];
      if (showPerCall) {
        cells.push(color.dim(row.perCall.padEnd(perCallWidth)));
      }
      if (showBar && row.share !== null) {
        const filled = Math.min(
          barWidth,
          Math.max(row.share > 0 ? 1 : 0, Math.round(row.share * barWidth))
        );
        const bar = filledGlyph.repeat(filled);
        // The dots are as bright as the bar, like `waitUntil` in the chart.
        cells.push(
          `${row.failed ? color.red(bar) : bar}${emptyGlyph.repeat(barWidth - filled)}`
        );
      }
      if (showPct) {
        cells.push(row.pct.padStart(pctWidth));
      }
      out.push(`  ${cells.join(GAP)}`.trimEnd());
    }
    return out;
  }

  renderRows(rows, prefixes);
  if (orphanRows.length > 0) {
    lines.push('', '  Orphan spans');
    renderRows(orphanRows, orphanPrefixes);
  }
  if (analysis.truncatedAtDepth) {
    lines.push(
      '',
      ...wrapLine(`! Tree truncated at depth ${MAX_TREE_DEPTH}.`, columns)
    );
  }
  if (analysis.errorSpans.length > 0) {
    lines.push('', `  Errors (${analysis.errorSpans.length})`);
    for (const span of analysis.errorSpans) {
      lines.push(...renderError(span));
    }
  }
  return `${lines.join('\n')}\n`;

  // Everything after an error's first line is indented under it, so the list
  // reads as separate errors without color.
  function renderError(span: Span): string[] {
    const message = span.status?.message
      ? redactUrlsInText(span.status.message)
      : '';
    const out = wrapLine(
      `  ${displayName(span)}${message ? `: ${message}` : ''}`,
      columns,
      4
    ).map(line => color.red(line));
    for (const { key, value } of readAttrHints(span.attributes)) {
      const characters = Array.from(value);
      const hint =
        characters.length > 80
          ? `${characters.slice(0, 79).join('')}${omission}`
          : value;
      out.push(...wrapLine(`    ${key}: ${hint}`, columns, 6));
    }
    return out;
  }
}
