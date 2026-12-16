// Mirror of `@vercel/trace-viewer/types`. Will be swapped for the published
// package once it ships to npm.

// OpenTelemetry status names, also used by `vercel traces search --json`.
export type SpanStatusCode = 'Unset' | 'Ok' | 'Error';

export type SpanStatus = {
  code: SpanStatusCode;
  message?: string;
};

export type Span = {
  spanId: string;
  parentSpanId?: string;
  name: string;
  duration: [number, number];
  startTime?: [number, number];
  attributes?: Record<string, unknown>;
  status?: SpanStatus;
};

export type Trace = {
  traceId: string;
  rootSpanId?: string;
  spans: Span[];
};

export type AnalyzedSpan = {
  span: Span;
  durationUs: number | null;
  selfTimeUs: number | null;
  // When the span is shown starting: its recorded start, or its parent's
  // when the recorded start is earlier than that.
  startUs: number | null;
  // When the span ends. Null without both a start and a duration.
  endUs: number | null;
  startOffsetUs: number | null;
};

export type RepeatedOp = {
  name: string;
  count: number;
  // Wall-clock time the calls cover: calls that overlap count once.
  totalUs: number;
  // Mean duration of one call.
  perCallUs: number;
};

export type TreeNode = {
  span: Span;
  depth: number;
};

/**
 * Sibling spans that share a name, shown as one row. Children of a group are
 * merged across all of its spans and grouped again one level down.
 */
export type SpanGroup = {
  name: string;
  depth: number;
  spans: Span[];
};

export type AnalyzedTrace = {
  trace: Trace;
  root: Span | undefined;
  rootDurationUs: number | null;
  rootStartUs: number | null;
  // From the earliest span start to the latest span end, as the spans are
  // shown. Null when no span can be placed or nothing takes any time.
  timeline: { startUs: number; durationUs: number } | null;
  // The timeline's length, or the root's duration if that is longer or there
  // is no timeline. Longer than the root's duration when spans run outside
  // it, such as work after a response. Percentages are of this.
  traceDurationUs: number | null;
  childrenByParent: Map<string, Span[]>;
  // `waitUntil` spans and everything under them: work a function keeps doing
  // after it has sent its response.
  backgroundSpanIds: Set<string>;
  // For each other span in a function that has a `waitUntil`, that function's
  // `waitUntil` spans. The part of the span that runs while one of them does
  // is work after the response. A trace does not record whether the
  // `waitUntil` was waiting for that span.
  waitUntilWindows: Map<string, Span[]>;
  // How long `waitUntil` work ran after the root span ended, when that is
  // most of the reason the trace is longer than its root.
  waitUntilAfterRootUs: number | null;
  spanInfo: Map<string, AnalyzedSpan>;
  treeOrder: TreeNode[];
  orphanOrder: TreeNode[];
  errorSpans: Span[];
  repeatedOps: RepeatedOp[];
  truncatedAtDepth: boolean;
};
