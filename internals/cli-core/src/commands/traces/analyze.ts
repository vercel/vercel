import {
  ATTR_HINT_KEYS,
  readAttrString,
  redactPath,
  redactUrlsInText,
} from './redact';
import type {
  AnalyzedSpan,
  AnalyzedTrace,
  RepeatedOp,
  Span,
  SpanGroup,
  SpanStatusCode,
  Trace,
  TreeNode,
} from './types';

export { ATTR_HINT_KEYS, readAttrString };

export const MAX_TREE_DEPTH = 256;

// The span Vercel's runtime records from the end of a response until the
// function's `waitUntil()` promises have settled. It has no attributes,
// links, or children, so nothing in a trace says which spans it waited for.
const WAIT_UNTIL_SPAN_NAME = 'waitUntil';
// Start times are whole milliseconds, so a smaller gap is rounding.
const MIN_TIMELINE_GAP_US = 1000;
// Most requests run a few milliseconds of `waitUntil` after they respond.
// That is not worth a line of its own until it is this share of the request.
const MIN_TIMELINE_GAP_SHARE = 0.05;

/** Whether the trace runs noticeably longer than its root span. */
export function runsOutsideRoot(
  analysis: Pick<AnalyzedTrace, 'rootDurationUs' | 'traceDurationUs'>
): boolean {
  const { rootDurationUs, traceDurationUs } = analysis;
  return (
    rootDurationUs !== null &&
    traceDurationUs !== null &&
    traceDurationUs - rootDurationUs >=
      Math.max(MIN_TIMELINE_GAP_US, rootDurationUs * MIN_TIMELINE_GAP_SHARE)
  );
}

export const SPAN_STATUS_UNSET: SpanStatusCode = 'Unset';
export const SPAN_STATUS_OK: SpanStatusCode = 'Ok';
export const SPAN_STATUS_ERROR: SpanStatusCode = 'Error';

/** Reads the first attribute that is set, for keys that were renamed. */
export function readFirstAttr(
  attributes: Record<string, unknown> | undefined,
  keys: readonly string[]
): string | undefined {
  for (const key of keys) {
    const value = readAttrString(attributes, key);
    if (value !== undefined) {
      return value;
    }
  }
  return undefined;
}

/** The HTTP method, path, and status of a span, under old or new names. */
export function readEndpoint(attributes: Record<string, unknown> | undefined): {
  method: string | undefined;
  target: string | undefined;
  status: string | undefined;
} {
  const rawTarget = readFirstAttr(attributes, [
    'http.target',
    'url.path',
    'http.route',
  ]);
  return {
    method: readFirstAttr(attributes, ['http.method', 'http.request.method']),
    target: rawTarget !== undefined ? redactPath(rawTarget) : undefined,
    status: readFirstAttr(attributes, [
      'http.status_code',
      'http.response.status_code',
    ]),
  };
}

type DurationTuple = readonly [number, number];

function tupleToUs(tuple: DurationTuple | undefined): number | null {
  if (!tuple || tuple.length !== 2) {
    return null;
  }
  const [seconds, nanoseconds] = tuple;
  if (typeof seconds !== 'number' || typeof nanoseconds !== 'number') {
    return null;
  }
  return seconds * 1_000_000 + nanoseconds / 1_000;
}

export function getDurationUs(span: Span): number | null {
  const us = tupleToUs(span.duration);
  if (us === null) {
    return null;
  }
  return us < 0 ? 0 : us;
}

export function getStartTimeUs(span: Span): number | null {
  return tupleToUs(span.startTime);
}

export function resolveRootSpan(trace: Trace): Span | undefined {
  if (trace.spans.length === 0) {
    return undefined;
  }
  if (trace.rootSpanId) {
    const match = trace.spans.find(span => span.spanId === trace.rootSpanId);
    if (match) {
      return match;
    }
  }
  return trace.spans[0];
}

type Interval = [start: number, end: number];

/**
 * The span's name cleaned of terminal/control characters and with any embedded
 * URL credentials, query parameters, or fragments redacted. Shared by grouping
 * and display so repeated operations and tree rows agree.
 */
export function displayName(span: Span): string {
  const cleaned = redactUrlsInText(span.name || '<unnamed>');
  return cleaned || '<unnamed>';
}

/** The span's duration, or null when it is missing or not a finite number. */
function finiteDurationUs(span: Span): number | null {
  const us = tupleToUs(span.duration);
  return us !== null && Number.isFinite(us) ? Math.max(0, us) : null;
}

/** The earliest start among the spans, to measure their intervals from. */
function earliestStartUs(spans: Span[]): number {
  let earliest = Number.POSITIVE_INFINITY;
  for (const span of spans) {
    const start = getStartTimeUs(span);
    if (start !== null && Number.isFinite(start)) {
      earliest = Math.min(earliest, start);
    }
  }
  return earliest;
}

/**
 * The span's place on the timeline as microseconds after `origin`, or null
 * when its timing is incomplete. Start times are microseconds since the
 * epoch, which a double holds only to a quarter of a microsecond, so adding
 * a duration to one directly would round the duration.
 */
function intervalOf(span: Span, origin: number): Interval | null {
  const start = getStartTimeUs(span);
  const duration = finiteDurationUs(span);
  if (start === null || duration === null || !Number.isFinite(start)) {
    return null;
  }
  const offset = start - origin;
  return [offset, offset + duration];
}

/** The intervals in time order, with overlapping ones joined. */
function mergeIntervals(intervals: Interval[]): Interval[] {
  const merged: Interval[] = [];
  for (const [start, end] of [...intervals].sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

function totalLength(intervals: Interval[]): number {
  return intervals.reduce((sum, [start, end]) => sum + (end - start), 0);
}

/** The parts of `span` that `holes` do not cover. `holes` must be merged. */
function subtractIntervals(span: Interval, holes: Interval[]): Interval[] {
  const rest: Interval[] = [];
  let cursor = span[0];
  for (const [start, end] of holes) {
    if (end <= cursor) continue;
    if (start >= span[1]) break;
    if (start > cursor) rest.push([cursor, start]);
    cursor = Math.max(cursor, end);
  }
  if (cursor < span[1]) rest.push([cursor, span[1]]);
  return rest;
}

function sumDurationsUs(spans: Span[]): number | null {
  let total: number | null = null;
  for (const span of spans) {
    const duration = finiteDurationUs(span);
    if (duration !== null) {
      total = (total ?? 0) + duration;
    }
  }
  return total;
}

/**
 * Wall-clock time the spans cover together. Spans that overlap count once, so
 * concurrent calls never add up to more than the time they ran for. A span
 * without a start time cannot be placed and adds its whole duration.
 */
export function coveredUs(spans: Span[]): number | null {
  const origin = earliestStartUs(spans);
  const placed: Interval[] = [];
  const unplaced: Span[] = [];
  for (const span of spans) {
    const interval = intervalOf(span, origin);
    if (interval) {
      placed.push(interval);
    } else {
      unplaced.push(span);
    }
  }
  const rest = sumDurationsUs(unplaced);
  if (placed.length === 0) {
    return rest;
  }
  return totalLength(mergeIntervals(placed)) + (rest ?? 0);
}

/**
 * Wall-clock time in which at least one of the spans was running its own
 * code rather than waiting on its children. Each span's children are taken
 * out of that span only, so one span's children do not hide another span
 * that is busy at the same time. Without start times it falls back to each
 * span's duration minus its children's durations.
 */
export function selfTimeUs(
  spans: Span[],
  childrenOf: (span: Span) => Span[]
): number | null {
  const origin = earliestStartUs([...spans, ...spans.flatMap(childrenOf)]);
  const busy: Interval[] = [];
  let placed = true;
  for (const span of spans) {
    const own = intervalOf(span, origin);
    const nested = childrenOf(span).map(child => intervalOf(child, origin));
    if (!own || nested.includes(null)) {
      placed = false;
      break;
    }
    busy.push(...subtractIntervals(own, mergeIntervals(nested as Interval[])));
  }
  if (placed) {
    return totalLength(mergeIntervals(busy));
  }
  let total: number | null = null;
  for (const span of spans) {
    const duration = finiteDurationUs(span);
    if (duration !== null) {
      const nested = sumDurationsUs(childrenOf(span)) ?? 0;
      total = (total ?? 0) + Math.max(0, duration - nested);
    }
  }
  return total;
}

function compareByStart(a: Span, b: Span): number {
  const startA = getStartTimeUs(a);
  const startB = getStartTimeUs(b);
  if (startA === null && startB === null) {
    return 0;
  }
  if (startA === null) {
    return 1;
  }
  if (startB === null) {
    return -1;
  }
  return startA - startB;
}

export function analyze(trace: Trace): AnalyzedTrace {
  const root = resolveRootSpan(trace);
  const rootDurationUs = root ? finiteDurationUs(root) : null;
  const rootStartUs = root ? getStartTimeUs(root) : null;

  const spansById = new Map<string, Span>();
  for (const span of trace.spans) {
    spansById.set(span.spanId, span);
  }

  const childrenByParent = new Map<string, Span[]>();
  for (const span of trace.spans) {
    if (!span.parentSpanId) {
      continue;
    }
    if (!spansById.has(span.parentSpanId)) {
      continue;
    }
    const list = childrenByParent.get(span.parentSpanId);
    if (list) {
      list.push(span);
    } else {
      childrenByParent.set(span.parentSpanId, [span]);
    }
  }
  for (const list of childrenByParent.values()) {
    list.sort(compareByStart);
  }

  const visited = new Set<string>();
  const treeOrder: TreeNode[] = [];
  let truncatedAtDepth = false;
  if (root) {
    truncatedAtDepth =
      walkTree(root, 0, childrenByParent, visited, treeOrder) ||
      truncatedAtDepth;
  }

  const orphanOrder: TreeNode[] = [];
  const orphanRoots = trace.spans
    .filter(
      span =>
        !visited.has(span.spanId) &&
        (!span.parentSpanId || !spansById.has(span.parentSpanId))
    )
    .sort(compareByStart);
  for (const orphan of orphanRoots) {
    truncatedAtDepth =
      walkTree(orphan, 0, childrenByParent, visited, orphanOrder) ||
      truncatedAtDepth;
  }
  // Remaining unvisited spans are cycle members; surface as flat orphan rows.
  for (const span of trace.spans) {
    if (!visited.has(span.spanId)) {
      orphanOrder.push({ span, depth: 0 });
      visited.add(span.spanId);
    }
  }

  // One walk down each tree, keeping the spans above the current one at hand,
  // works out three things that depend on a span's ancestors.
  //
  // When the span is shown starting. A span cannot start before its parent,
  // but its recorded start can be earlier when the two were timed by machines
  // whose clocks differ by a few milliseconds, so it is shown starting no
  // earlier than its parent.
  //
  // Whether the span wraps another span of the same name. That is one
  // operation seen at two layers, such as a request at the edge and in the
  // function that handles it, or a wrapper around the calls it makes. Only
  // the innermost spans count as calls of the operation.
  //
  // Whether the span is `waitUntil` work, which a function keeps doing after
  // it has sent its response and which does not hold the request up. The
  // `waitUntil` span itself says nothing about what that work is. What the
  // trace does show is which spans of the function are still running while
  // its `waitUntil` is. Spans above the function are left out, since they
  // may have work of their own going on, like the page that called it.
  const childrenOf = (span: Span) => childrenByParent.get(span.spanId) ?? [];
  const shownStartUs = new Map<string, number | null>();
  const wrapsSameName = new Set<string>();
  const backgroundSpanIds = new Set<string>();
  const waitUntilWindows = new Map<string, Span[]>();
  const waitUntilSpans: Span[] = [];
  for (const nodes of [treeOrder, orphanOrder]) {
    const open: Span[] = [];
    const openStarts: Array<number | null> = [];
    const openByName = new Map<string, Span[]>();
    // For each open span, the `waitUntil` spans of the functions it is in.
    const openWindows: Span[][] = [];
    for (const { span, depth } of nodes) {
      while (open.length > depth) {
        const closed = open.pop() as Span;
        openByName.get(displayName(closed))?.pop();
      }
      openStarts.length = depth;
      openWindows.length = depth;

      const recorded = getStartTimeUs(span);
      let start =
        recorded !== null && Number.isFinite(recorded) ? recorded : null;
      let parentStart: number | null = null;
      for (let i = openStarts.length - 1; i >= 0; i--) {
        const candidate = openStarts[i];
        if (candidate !== null && candidate !== undefined) {
          parentStart = candidate;
          break;
        }
      }
      if (start !== null && parentStart !== null) {
        start = Math.max(start, parentStart);
      }
      shownStartUs.set(span.spanId, start);

      const name = displayName(span);
      const sameName = openByName.get(name) ?? [];
      const wrapper = sameName[sameName.length - 1];
      if (wrapper) {
        wrapsSameName.add(wrapper.spanId);
      }

      const isWaitUntil = span.name === WAIT_UNTIL_SPAN_NAME;
      const insideWaitUntil = open.some(s => s.name === WAIT_UNTIL_SPAN_NAME);
      if (isWaitUntil || insideWaitUntil) {
        backgroundSpanIds.add(span.spanId);
      }
      if (isWaitUntil && !insideWaitUntil) {
        waitUntilSpans.push(span);
      }
      const own = childrenOf(span).filter(
        child => child.name === WAIT_UNTIL_SPAN_NAME
      );
      const inherited = openWindows[depth - 1] ?? [];
      const windows = own.length > 0 ? [...inherited, ...own] : inherited;
      if (windows.length > 0 && !backgroundSpanIds.has(span.spanId)) {
        waitUntilWindows.set(span.spanId, windows);
      }

      open.push(span);
      openStarts[depth] = start;
      openWindows[depth] = windows;
      sameName.push(span);
      openByName.set(name, sameName);
    }
  }

  // The timeline runs from the earliest shown start to the latest end. Ends
  // are kept as offsets from its start rather than as epoch times, so that
  // durations keep their precision.
  let timelineStartUs = Number.POSITIVE_INFINITY;
  for (const start of shownStartUs.values()) {
    if (start !== null) {
      timelineStartUs = Math.min(timelineStartUs, start);
    }
  }
  const endOffsetUs = new Map<string, number>();
  let timelineDurationUs = 0;
  for (const span of trace.spans) {
    const shown = shownStartUs.get(span.spanId) ?? null;
    const recorded = getStartTimeUs(span);
    if (shown === null || recorded === null) {
      continue;
    }
    // A span moved to its parent's start still ends when it was recorded to.
    const end = Math.max(
      shown - timelineStartUs,
      recorded - timelineStartUs + (finiteDurationUs(span) ?? 0)
    );
    endOffsetUs.set(span.spanId, end);
    timelineDurationUs = Math.max(timelineDurationUs, end);
  }
  const timeline =
    timelineDurationUs > 0
      ? { startUs: timelineStartUs, durationUs: timelineDurationUs }
      : null;
  const traceDurationUs = timeline
    ? Math.max(timeline.durationUs, rootDurationUs ?? 0)
    : rootDurationUs;

  const spanInfo = new Map<string, AnalyzedSpan>();
  for (const span of trace.spans) {
    const startUs = shownStartUs.get(span.spanId) ?? null;
    const durationUs = finiteDurationUs(span);
    const endOffset = endOffsetUs.get(span.spanId);
    spanInfo.set(span.spanId, {
      span,
      durationUs,
      selfTimeUs: selfTimeUs([span], childrenOf),
      startUs,
      endUs:
        endOffset !== undefined && durationUs !== null
          ? timelineStartUs + endOffset
          : null,
      startOffsetUs:
        rootStartUs !== null && startUs !== null
          ? Math.max(0, startUs - rootStartUs)
          : null,
    });
  }

  const errorSpans = trace.spans.filter(
    span => span.status?.code === SPAN_STATUS_ERROR
  );

  // How long `waitUntil` ran after the root span ended. It is given as the
  // reason the trace outlasts its root only when it is most of the extra
  // time: a streamed response, or a span that starts before the root, also
  // makes the trace longer than its root.
  const rootStart = root ? (shownStartUs.get(root.spanId) ?? null) : null;
  const afterRoot: Interval[] = [];
  if (rootStart !== null && rootDurationUs !== null) {
    const rootEnd = rootStart - timelineStartUs + rootDurationUs;
    for (const span of waitUntilSpans) {
      const start = shownStartUs.get(span.spanId) ?? null;
      const end = endOffsetUs.get(span.spanId);
      if (start !== null && end !== undefined && end > rootEnd) {
        afterRoot.push([Math.max(start - timelineStartUs, rootEnd), end]);
      }
    }
  }
  const waitUntilLateUs = totalLength(mergeIntervals(afterRoot));
  const overrunUs =
    traceDurationUs !== null && rootDurationUs !== null
      ? traceDurationUs - rootDurationUs
      : 0;
  const waitUntilAfterRootUs =
    waitUntilLateUs > 0 && waitUntilLateUs >= overrunUs / 2
      ? waitUntilLateUs
      : null;

  const byName = new Map<string, Span[]>();
  for (const span of trace.spans) {
    if (wrapsSameName.has(span.spanId)) continue;
    const name = displayName(span);
    const calls = byName.get(name);
    if (calls) {
      calls.push(span);
    } else {
      byName.set(name, [span]);
    }
  }
  const repeatedOps: RepeatedOp[] = [];
  for (const [name, calls] of byName) {
    if (calls.length >= 2) {
      repeatedOps.push({
        name,
        count: calls.length,
        totalUs: coveredUs(calls) ?? 0,
        perCallUs: (sumDurationsUs(calls) ?? 0) / calls.length,
      });
    }
  }
  repeatedOps.sort((a, b) => b.totalUs - a.totalUs);

  return {
    trace,
    root,
    rootDurationUs,
    rootStartUs,
    timeline,
    traceDurationUs,
    childrenByParent,
    backgroundSpanIds,
    waitUntilWindows,
    waitUntilAfterRootUs,
    spanInfo,
    treeOrder,
    orphanOrder,
    errorSpans,
    repeatedOps,
    truncatedAtDepth,
  };
}

/**
 * Turns each span into its own row, for output that shows every span instead
 * of grouping same-name siblings.
 */
export function expandRows(nodes: TreeNode[]): SpanGroup[] {
  return nodes.map(({ span, depth }) => ({
    name: displayName(span),
    depth,
    spans: [span],
  }));
}

/**
 * Groups sibling spans by name, keeping the order of each name's first
 * occurrence. Children of a collapsed group are merged across all of its
 * spans and grouped again, so repeated subtrees collapse at every level.
 */
export function collapseRows(nodes: TreeNode[]): SpanGroup[] {
  const roots: Span[] = [];
  const children = new Map<string, Span[]>();
  for (const { span, depth } of nodes) {
    if (depth === 0 || !span.parentSpanId) {
      roots.push(span);
      continue;
    }
    const list = children.get(span.parentSpanId);
    if (list) {
      list.push(span);
    } else {
      children.set(span.parentSpanId, [span]);
    }
  }

  const out: SpanGroup[] = [];
  const expand = (group: Span[], depth: number) => {
    out.push({ name: displayName(group[0]), depth, spans: group });
    const kids = group.flatMap(span => children.get(span.spanId) ?? []);
    if (group.length > 1) {
      kids.sort(compareByStart);
    }
    for (const kidGroup of groupByName(kids)) {
      expand(kidGroup, depth + 1);
    }
  };
  for (const group of groupByName(roots)) {
    expand(group, 0);
  }
  return out;
}

function groupByName(spans: Span[]): Span[][] {
  const groups = new Map<string, Span[]>();
  for (const span of spans) {
    const name = displayName(span);
    const group = groups.get(name);
    if (group) {
      group.push(span);
    } else {
      groups.set(name, [span]);
    }
  }
  return [...groups.values()];
}

function walkTree(
  span: Span,
  depth: number,
  childrenByParent: Map<string, Span[]>,
  visited: Set<string>,
  out: TreeNode[]
): boolean {
  if (visited.has(span.spanId)) {
    return false;
  }
  visited.add(span.spanId);
  if (depth >= MAX_TREE_DEPTH) {
    out.push({ span, depth });
    return true;
  }
  out.push({ span, depth });
  let truncated = false;
  const children = childrenByParent.get(span.spanId) ?? [];
  for (const child of children) {
    truncated =
      walkTree(child, depth + 1, childrenByParent, visited, out) || truncated;
  }
  return truncated;
}
