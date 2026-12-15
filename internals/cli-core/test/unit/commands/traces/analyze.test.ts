import { describe, expect, it } from 'vitest';
import {
  analyze,
  coveredUs,
  getDurationUs,
  resolveRootSpan,
  runsOutsideRoot,
  selfTimeUs,
} from '../../../../src/commands/traces/analyze';
import type { Span, Trace } from '../../../../src/commands/traces/types';

function span(overrides: Partial<Span> & { spanId: string }): Span {
  return {
    name: overrides.spanId,
    duration: [0, 1_000_000],
    ...overrides,
  } as Span;
}

function trace(spans: Span[], rootSpanId?: string): Trace {
  return {
    traceId: 'trace_x',
    rootSpanId,
    spans,
  };
}

describe('getDurationUs', () => {
  it('converts a [seconds, nanoseconds] tuple to microseconds', () => {
    expect(
      getDurationUs({ spanId: 's', name: 's', duration: [1, 500_000] })
    ).toBe(1_000_500);
  });

  it('returns null for a missing duration', () => {
    expect(
      getDurationUs({
        spanId: 's',
        name: 's',
        duration: undefined as unknown as [number, number],
      })
    ).toBeNull();
  });

  it('clamps negative durations to 0', () => {
    expect(getDurationUs({ spanId: 's', name: 's', duration: [-1, 0] })).toBe(
      0
    );
  });
});

describe('resolveRootSpan', () => {
  it('matches the span with the configured rootSpanId', () => {
    const t = trace(
      [span({ spanId: 'first' }), span({ spanId: 'second' })],
      'second'
    );
    expect(resolveRootSpan(t)?.spanId).toBe('second');
  });

  it('falls back to the first span when rootSpanId is missing', () => {
    const t = trace([span({ spanId: 'first' }), span({ spanId: 'second' })]);
    expect(resolveRootSpan(t)?.spanId).toBe('first');
  });

  it('falls back to the first span when rootSpanId does not match', () => {
    const t = trace([span({ spanId: 'first' })], 'missing');
    expect(resolveRootSpan(t)?.spanId).toBe('first');
  });

  it('returns undefined when there are no spans', () => {
    expect(resolveRootSpan(trace([]))).toBeUndefined();
  });
});

describe('analyze', () => {
  it('computes self-time as duration minus direct children duration', () => {
    const t = trace(
      [
        span({
          spanId: 'root',
          duration: [0, 1_000_000_000], // 1s = 1_000_000us
          startTime: [0, 0],
        }),
        span({
          spanId: 'child',
          parentSpanId: 'root',
          duration: [0, 200_000_000], // 200ms = 200_000us
          startTime: [0, 100_000_000],
        }),
      ],
      'root'
    );
    const a = analyze(t);
    expect(a.spanInfo.get('root')?.durationUs).toBe(1_000_000);
    expect(a.spanInfo.get('root')?.selfTimeUs).toBe(800_000);
    expect(a.spanInfo.get('child')?.selfTimeUs).toBe(200_000);
  });

  it('counts children that run at the same time once in self-time', () => {
    const ms = (value: number): [number, number] => [0, value * 1_000_000];
    const t = trace(
      [
        span({ spanId: 'root', startTime: ms(0), duration: ms(100) }),
        // Two fetches in parallel from 10ms to 60ms, then one that outlives
        // the root by 20ms.
        span({
          spanId: 'a',
          parentSpanId: 'root',
          startTime: ms(10),
          duration: ms(50),
        }),
        span({
          spanId: 'b',
          parentSpanId: 'root',
          startTime: ms(10),
          duration: ms(50),
        }),
        span({
          spanId: 'c',
          parentSpanId: 'root',
          startTime: ms(90),
          duration: ms(30),
        }),
      ],
      'root'
    );
    const a = analyze(t);

    // 100ms minus 10-60ms and 90-100ms. Adding the durations up would
    // give 100 - 130, clamped to 0.
    expect(a.spanInfo.get('root')?.selfTimeUs).toBe(40_000);
    expect(a.spanInfo.get('c')?.selfTimeUs).toBe(30_000);
    // The trace runs until `c` ends, 20ms after the root does.
    expect(a.rootDurationUs).toBe(100_000);
    expect(a.traceDurationUs).toBe(120_000);
  });

  it('measures overlapping spans as wall-clock time', () => {
    const ms = (value: number): [number, number] => [0, value * 1_000_000];
    const calls = [
      span({ spanId: 'a', startTime: ms(0), duration: ms(40) }),
      span({ spanId: 'b', startTime: ms(20), duration: ms(40) }),
      span({ spanId: 'c', startTime: ms(100), duration: ms(10) }),
    ];

    expect(coveredUs(calls)).toBe(70_000);
    // A span without a start cannot be placed, so its duration is added.
    expect(coveredUs([...calls, span({ spanId: 'd', duration: ms(5) })])).toBe(
      75_000
    );
    expect(
      coveredUs([
        span({
          spanId: 'e',
          duration: undefined as unknown as [number, number],
        }),
      ])
    ).toBeNull();
    // A child that outlasts its parent only takes away the part inside it.
    const late = span({ spanId: 'f', startTime: ms(30), duration: ms(100) });
    expect(selfTimeUs([calls[0]], () => [late])).toBe(30_000);
  });

  it('keeps a busy span’s self time when a sibling in its group is waiting', () => {
    const ms = (value: number): [number, number] => [0, value * 1_000_000];
    const waiting = span({ spanId: 'a', startTime: ms(0), duration: ms(100) });
    const busy = span({ spanId: 'b', startTime: ms(0), duration: ms(100) });
    const child = span({ spanId: 'c', startTime: ms(0), duration: ms(100) });
    const childrenOf = (parent: Span) => (parent === waiting ? [child] : []);

    // `a` waits on its child the whole time, but `b` works throughout.
    expect(selfTimeUs([waiting], childrenOf)).toBe(0);
    expect(selfTimeUs([busy], childrenOf)).toBe(100_000);
    expect(selfTimeUs([waiting, busy], childrenOf)).toBe(100_000);
    // Without start times each span's children come off that span alone.
    const unplaced = [waiting, busy, child].map(({ startTime: _, ...rest }) =>
      span(rest)
    );
    expect(
      selfTimeUs([unplaced[0], unplaced[1]], parent =>
        parent === unplaced[0] ? [unplaced[2]] : []
      )
    ).toBe(100_000);
  });

  it('keeps a span’s exact duration with real epoch timestamps', () => {
    // 169.413μs. Added to a start of 1.79e15μs, a double would round it to
    // 169.5μs and print 170μs.
    const validate = span({
      spanId: 'validate',
      startTime: [1_794_334_429, 731_000_000],
      duration: [0, 169_413],
    });
    const root = span({
      spanId: 'root',
      startTime: [1_794_334_429, 372_000_000],
      duration: [0, 802_333_952],
    });
    const a = analyze(
      trace([root, { ...validate, parentSpanId: 'root' }], 'root')
    );

    expect(coveredUs([validate])).toBe(getDurationUs(validate));
    expect(coveredUs([validate])).toBeCloseTo(169.413, 6);
    expect(a.spanInfo.get('validate')?.selfTimeUs).toBeCloseTo(169.413, 6);
    expect(a.traceDurationUs).toBeCloseTo(802_333.952, 6);
  });

  it('shows a span starting no earlier than its parent', () => {
    const ms = (value: number): [number, number] => [0, value * 1_000_000];
    const a = analyze(
      trace(
        [
          span({ spanId: 'root', startTime: ms(0), duration: ms(100) }),
          span({
            spanId: 'invoke',
            parentSpanId: 'root',
            startTime: ms(32),
            duration: ms(60),
          }),
          // Recorded 4ms before its parent, by a machine with another clock.
          span({
            spanId: 'handler',
            parentSpanId: 'invoke',
            startTime: ms(28),
            duration: ms(50),
          }),
          // Still before `invoke`, so it moves too.
          span({
            spanId: 'prepare',
            parentSpanId: 'handler',
            startTime: ms(30),
            duration: ms(2),
          }),
          span({
            spanId: 'query',
            parentSpanId: 'handler',
            startTime: ms(40),
            duration: ms(10),
          }),
          // A parent without a start does not hold its children back.
          span({ spanId: 'untimed', parentSpanId: 'root', duration: ms(5) }),
          span({
            spanId: 'under-untimed',
            parentSpanId: 'untimed',
            startTime: ms(50),
            duration: ms(1),
          }),
        ],
        'root'
      )
    );
    const offset = (id: string) => a.spanInfo.get(id)?.startOffsetUs;

    expect(offset('invoke')).toBe(32_000);
    expect(offset('handler')).toBe(32_000);
    expect(offset('prepare')).toBe(32_000);
    expect(offset('query')).toBe(40_000);
    expect(offset('untimed')).toBeNull();
    expect(offset('under-untimed')).toBe(50_000);
    // Durations are left as recorded.
    expect(a.spanInfo.get('handler')?.durationUs).toBe(50_000);
  });

  it('marks waitUntil and the work under it as running after the response', () => {
    const ms = (value: number): [number, number] => [0, value * 1_000_000];
    const a = analyze(
      trace(
        [
          span({ spanId: 'root', startTime: ms(0), duration: ms(100) }),
          span({
            spanId: 'mw',
            parentSpanId: 'root',
            name: 'Invoke Middleware',
            startTime: ms(5),
            duration: ms(10),
          }),
          // Over before the response, so it does not lengthen the trace.
          span({
            spanId: 'mw-wait',
            parentSpanId: 'mw',
            name: 'waitUntil',
            startTime: ms(14),
            duration: ms(1),
          }),
          span({
            spanId: 'invoke',
            parentSpanId: 'root',
            name: 'Invoke Function',
            startTime: ms(20),
            duration: ms(180),
          }),
          span({
            spanId: 'wait',
            parentSpanId: 'invoke',
            name: 'waitUntil',
            startTime: ms(95),
            duration: ms(105),
          }),
          span({
            spanId: 'flush',
            parentSpanId: 'wait',
            name: 'flush analytics',
            startTime: ms(100),
            duration: ms(50),
          }),
          // In the same function as `wait`, and still running while it is.
          span({
            spanId: 'handler',
            parentSpanId: 'invoke',
            startTime: ms(20),
            duration: ms(70),
          }),
          span({
            spanId: 'refresh',
            parentSpanId: 'handler',
            startTime: ms(100),
            duration: ms(90),
          }),
        ],
        'root'
      )
    );
    const windows = (id: string) =>
      a.waitUntilWindows.get(id)?.map(s => s.spanId);

    expect([...a.backgroundSpanIds].sort()).toEqual([
      'flush',
      'mw-wait',
      'wait',
    ]);
    // The function and everything else in it share its `waitUntil` window.
    expect(windows('invoke')).toEqual(['wait']);
    expect(windows('handler')).toEqual(['wait']);
    expect(windows('refresh')).toEqual(['wait']);
    expect(windows('mw')).toEqual(['mw-wait']);
    // Not the spans above the function, nor the `waitUntil` work itself.
    expect(windows('root')).toBeUndefined();
    expect(windows('wait')).toBeUndefined();
    expect(windows('flush')).toBeUndefined();
    expect(a.traceDurationUs).toBe(200_000);
    // It starts at 95ms, but only what follows the root's end at 100ms counts.
    expect(a.waitUntilAfterRootUs).toBe(100_000);
    expect(
      analyze(trace([span({ spanId: 'root' })], 'root')).waitUntilAfterRootUs
    ).toBeNull();
  });

  it('does not blame waitUntil for a trace that is long for another reason', () => {
    const ms = (value: number): [number, number] => [0, value * 1_000_000];
    const a = analyze(
      trace(
        [
          span({ spanId: 'root', startTime: ms(400), duration: ms(100) }),
          // Unrelated to the root and 400ms earlier.
          span({
            spanId: 'orphan',
            parentSpanId: 'missing',
            startTime: ms(0),
            duration: ms(10),
          }),
          span({
            spanId: 'wait',
            parentSpanId: 'root',
            name: 'waitUntil',
            startTime: ms(498),
            duration: ms(4),
          }),
        ],
        'root'
      )
    );

    expect(a.traceDurationUs).toBe(502_000);
    expect(a.waitUntilAfterRootUs).toBeNull();
  });

  it('does not lengthen the timeline for a span recorded before its parent', () => {
    const ms = (value: number): [number, number] => [0, value * 1_000_000];
    const a = analyze(
      trace(
        [
          span({ spanId: 'root', startTime: ms(30), duration: ms(100) }),
          // 30ms of clock skew: recorded before the root, ending inside it.
          span({
            spanId: 'child',
            parentSpanId: 'root',
            startTime: ms(0),
            duration: ms(80),
          }),
        ],
        'root'
      )
    );

    expect(a.timeline).toEqual({ startUs: 30_000, durationUs: 100_000 });
    expect(a.traceDurationUs).toBe(100_000);
    expect(runsOutsideRoot(a)).toBe(false);
    expect(a.spanInfo.get('child')).toMatchObject({
      startUs: 30_000,
      endUs: 80_000,
      durationUs: 80_000,
    });
  });

  it('says a trace outlasts its root only when the gap is worth a line', () => {
    const outlasts = (rootDurationUs: number, traceDurationUs: number) =>
      runsOutsideRoot({ rootDurationUs, traceDurationUs });

    // 3ms of waitUntil after a 100ms request is routine.
    expect(outlasts(100_000, 103_000)).toBe(false);
    expect(outlasts(100_000, 105_000)).toBe(true);
    // Under a millisecond is start-time rounding, however short the root.
    expect(outlasts(2_000, 2_900)).toBe(false);
    expect(outlasts(2_000, 3_000)).toBe(true);
    expect(
      runsOutsideRoot({ rootDurationUs: null, traceDurationUs: 5_000 })
    ).toBe(false);
  });

  it('totals repeated operations as wall-clock time', () => {
    const ms = (value: number): [number, number] => [0, value * 1_000_000];
    const flags = Array.from({ length: 10 }, (_, index) =>
      span({
        spanId: `flag-${index}`,
        name: 'flag',
        parentSpanId: 'root',
        startTime: ms(10),
        duration: ms(50),
      })
    );
    const a = analyze(
      trace(
        [
          span({ spanId: 'root', startTime: ms(0), duration: ms(100) }),
          ...flags,
        ],
        'root'
      )
    );

    // Ten calls of 50ms at once take 50ms of the trace, not 500ms.
    expect(a.repeatedOps).toEqual([
      { name: 'flag', count: 10, totalUs: 50_000, perCallUs: 50_000 },
    ]);
  });

  it('clamps self-time to 0 when children without start times outlast the parent', () => {
    const t = trace(
      [
        span({
          spanId: 'root',
          duration: [0, 100_000_000], // 100ms
          startTime: [0, 0],
        }),
        span({
          spanId: 'a',
          parentSpanId: 'root',
          duration: [0, 80_000_000], // 80ms
        }),
        span({
          spanId: 'b',
          parentSpanId: 'root',
          duration: [0, 80_000_000], // 80ms
        }),
      ],
      'root'
    );
    const a = analyze(t);
    // children sum to 160ms > 100ms parent → self-time clamps to 0
    expect(a.spanInfo.get('root')?.selfTimeUs).toBe(0);
  });

  it('computes start offsets relative to the root start time', () => {
    const t = trace(
      [
        span({
          spanId: 'root',
          startTime: [10, 0],
          duration: [0, 100_000_000],
        }),
        span({
          spanId: 'child',
          parentSpanId: 'root',
          startTime: [10, 50_000_000], // 50ms after root start
          duration: [0, 10_000_000],
        }),
      ],
      'root'
    );
    const a = analyze(t);
    expect(a.spanInfo.get('root')?.startOffsetUs).toBe(0);
    expect(a.spanInfo.get('child')?.startOffsetUs).toBe(50_000);
  });

  it('omits offsets when root has no startTime', () => {
    const t = trace(
      [
        span({ spanId: 'root', duration: [0, 100_000_000] }),
        span({
          spanId: 'child',
          parentSpanId: 'root',
          startTime: [10, 0],
          duration: [0, 10_000_000],
        }),
      ],
      'root'
    );
    const a = analyze(t);
    expect(a.rootStartUs).toBeNull();
    expect(a.spanInfo.get('child')?.startOffsetUs).toBeNull();
  });

  it('sorts siblings by start time within the tree walk', () => {
    const t = trace(
      [
        span({ spanId: 'root', startTime: [0, 0], duration: [0, 100_000_000] }),
        span({
          spanId: 'late',
          parentSpanId: 'root',
          startTime: [0, 50_000_000],
        }),
        span({
          spanId: 'early',
          parentSpanId: 'root',
          startTime: [0, 10_000_000],
        }),
      ],
      'root'
    );
    const a = analyze(t);
    const ids = a.treeOrder.map(n => n.span.spanId);
    expect(ids).toEqual(['root', 'early', 'late']);
  });

  it('aggregates repeated operations sorted by total descending', () => {
    const t = trace([
      span({ spanId: 'r', name: 'root', duration: [0, 500_000_000] }),
      span({ spanId: 'a', name: 'db.query', duration: [0, 50_000_000] }),
      span({ spanId: 'b', name: 'db.query', duration: [0, 50_000_000] }),
      span({ spanId: 'c', name: 'fetch', duration: [0, 200_000_000] }),
      span({ spanId: 'd', name: 'fetch', duration: [0, 200_000_000] }),
      span({ spanId: 'e', name: 'one-off', duration: [0, 1_000_000] }),
    ]);
    const a = analyze(t);
    expect(a.repeatedOps.map(op => op.name)).toEqual(['fetch', 'db.query']);
    expect(a.repeatedOps[0]).toMatchObject({
      name: 'fetch',
      count: 2,
      totalUs: 400_000,
      perCallUs: 200_000,
    });
    // one-off appears only once → excluded
    expect(a.repeatedOps.find(op => op.name === 'one-off')).toBeUndefined();
  });

  it('counts a span nested inside a same-name span once', () => {
    const t = trace(
      [
        span({ spanId: 'r', name: 'GET /api', duration: [0, 800_000_000] }),
        span({ spanId: 'invoke', parentSpanId: 'r' }),
        // The same request again, as the function sees it.
        span({
          spanId: 'fn',
          name: 'GET /api',
          parentSpanId: 'invoke',
          duration: [0, 760_000_000],
        }),
        span({
          spanId: 'q1',
          name: 'db.query',
          parentSpanId: 'fn',
          duration: [0, 50_000_000],
        }),
        span({
          spanId: 'q2',
          name: 'db.query',
          parentSpanId: 'fn',
          duration: [0, 50_000_000],
        }),
        // Recursion: `w1` wraps `w1a`, so the calls are `w1a` and `w2`.
        span({
          spanId: 'w1',
          name: 'walk',
          parentSpanId: 'fn',
          duration: [0, 30_000_000],
        }),
        span({
          spanId: 'w1a',
          name: 'walk',
          parentSpanId: 'w1',
          duration: [0, 20_000_000],
        }),
        span({
          spanId: 'w2',
          name: 'walk',
          parentSpanId: 'fn',
          duration: [0, 10_000_000],
        }),
      ],
      'r'
    );

    expect(analyze(t).repeatedOps).toEqual([
      { name: 'db.query', count: 2, totalUs: 100_000, perCallUs: 50_000 },
      { name: 'walk', count: 2, totalUs: 30_000, perCallUs: 15_000 },
    ]);
  });

  it('counts the calls inside a wrapper of the same name', () => {
    const t = trace(
      [
        span({ spanId: 'r', name: 'root' }),
        // A `fetch` middleware span around three real `fetch` calls.
        span({
          spanId: 'wrapper',
          name: 'fetch',
          parentSpanId: 'r',
          duration: [0, 100_000_000],
        }),
        ...['f1', 'f2', 'f3'].map(spanId =>
          span({
            spanId,
            name: 'fetch',
            parentSpanId: 'wrapper',
            duration: [0, 30_000_000],
          })
        ),
      ],
      'r'
    );

    expect(analyze(t).repeatedOps).toEqual([
      { name: 'fetch', count: 3, totalUs: 90_000, perCallUs: 30_000 },
    ]);
  });

  it('counts spans whose parents form a cycle', () => {
    const t = trace([
      span({ spanId: 'r', name: 'root' }),
      span({ spanId: 'a', name: 'loop', parentSpanId: 'b' }),
      span({ spanId: 'b', name: 'loop', parentSpanId: 'a' }),
      span({ spanId: 'c', name: 'fetch', parentSpanId: 'r' }),
      span({ spanId: 'd', name: 'fetch', parentSpanId: 'r' }),
    ]);
    const a = analyze(t);

    // Neither is above the other in the tree, so both are calls.
    expect(a.repeatedOps.map(op => op.name).sort()).toEqual(['fetch', 'loop']);
    expect(a.waitUntilWindows.size).toBe(0);
  });

  it('collects error spans by status code', () => {
    const t = trace([
      span({ spanId: 'r', status: { code: 'Unset' } }),
      span({ spanId: 'ok', status: { code: 'Ok' } }),
      span({ spanId: 'e1', status: { code: 'Error', message: 'boom' } }),
      span({ spanId: 'e2', status: { code: 'Error' } }),
    ]);
    const a = analyze(t);
    expect(a.errorSpans.map(s => s.spanId)).toEqual(['e1', 'e2']);
  });

  it('groups orphan spans (parent missing from set) under orphanOrder', () => {
    const t = trace(
      [
        span({ spanId: 'root' }),
        span({ spanId: 'orphan-root', parentSpanId: 'missing' }),
        span({ spanId: 'orphan-child', parentSpanId: 'orphan-root' }),
      ],
      'root'
    );
    const a = analyze(t);
    expect(a.treeOrder.map(n => n.span.spanId)).toEqual(['root']);
    expect(a.orphanOrder.map(n => n.span.spanId)).toEqual([
      'orphan-root',
      'orphan-child',
    ]);
  });

  it('puts additional parentless spans (besides chosen root) into orphans', () => {
    const t = trace(
      [
        span({ spanId: 'root' }),
        span({ spanId: 'other-root' }), // no parentSpanId, but not the chosen root
      ],
      'root'
    );
    const a = analyze(t);
    expect(a.treeOrder.map(n => n.span.spanId)).toEqual(['root']);
    expect(a.orphanOrder.map(n => n.span.spanId)).toEqual(['other-root']);
  });

  it('surfaces cycle members as flat orphan rows', () => {
    const t = trace(
      [
        span({ spanId: 'root' }),
        // a → b → a cycle, neither reachable from root
        span({ spanId: 'a', parentSpanId: 'b' }),
        span({ spanId: 'b', parentSpanId: 'a' }),
      ],
      'root'
    );
    const a = analyze(t);
    expect(a.treeOrder.map(n => n.span.spanId)).toEqual(['root']);
    const orphanIds = a.orphanOrder.map(n => n.span.spanId).sort();
    expect(orphanIds).toEqual(['a', 'b']);
  });

  it('handles an empty trace gracefully', () => {
    const a = analyze(trace([]));
    expect(a.root).toBeUndefined();
    expect(a.rootDurationUs).toBeNull();
    expect(a.treeOrder).toEqual([]);
    expect(a.orphanOrder).toEqual([]);
    expect(a.errorSpans).toEqual([]);
    expect(a.repeatedOps).toEqual([]);
  });
});
