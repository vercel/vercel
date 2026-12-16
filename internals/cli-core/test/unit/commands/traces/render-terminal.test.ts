import stripAnsi from 'strip-ansi';
import stringWidth from 'string-width';
import { describe, expect, it } from 'vitest';
import { renderTerminal } from '../../../../src/commands/traces/render-terminal';
import type { Span, Trace } from '../../../../src/commands/traces/types';

// renderTerminal leaves this many columns free on the right.
const RIGHT_MARGIN = 4;

function span(
  name: string,
  startMs: number,
  durationMs: number,
  parentSpanId = 'root'
): Span {
  return {
    spanId: name,
    name,
    parentSpanId,
    startTime: [0, startMs * 1_000_000],
    duration: [0, durationMs * 1_000_000],
  };
}

function trace(...children: Span[]): Trace {
  return {
    traceId: 'trace_001',
    rootSpanId: 'root',
    spans: [
      {
        ...span('root', 0, 100),
        name: 'GET /api/hello',
        parentSpanId: undefined,
        attributes: {
          'http.method': 'GET',
          'http.target': '/api/hello',
          'http.status_code': 200,
          'http.url': 'https://example.com/api/hello',
        },
      },
      ...children,
    ],
  };
}

const options = { requestId: 'req_abc', columns: 74 };

/** The bar cells of the row whose label contains `name`. */
function barOf(output: string, name: string, columns = options.columns) {
  const rows = output.split('\n');
  const headIndex = rows.findIndex(row => row.includes('Elapsed'));
  if (headIndex === -1) throw new Error('no timeline');
  const start = rows[headIndex].indexOf('Elapsed');
  const width = columns - RIGHT_MARGIN - start;
  const row = rows.slice(headIndex + 1).find(line => line.includes(name));
  if (!row) throw new Error(`no row for ${name}`);
  return row.slice(start, start + width).padEnd(width);
}

describe('renderTerminal', () => {
  it('renders the summary, columns, ruler, and bars', () => {
    const input = trace(
      span('auth', 40, 80),
      span('load data', 160, 440),
      span('cache.get', 168, 8, 'load data'),
      span('SELECT orders', 200, 320, 'load data'),
      {
        ...span('POST payments', 280, 320, 'load data'),
        status: { code: 'Error' },
      },
      span('render HTML', 620, 160)
    );
    input.spans[0].name = 'GET /checkout';
    input.spans[0].duration = [0, 800_000_000];
    input.spans[0].attributes!['http.target'] = '/checkout';

    expect(
      renderTerminal(input, { ...options, columns: 84 })
    ).toMatchInlineSnapshot(`
        "  GET /checkout → 200
          800ms · 7 spans · 1 error

          Trace id        trace_001
          Request id      req_abc

          Span                  Start  Duration  Elapsed ms
                                                 0         200      400       600    800
          GET /checkout          +0ms     800ms  ░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░
          ├─ auth               +40ms      80ms   ━━━━━
          ├─ load data         +160ms     440ms         ━━━━━━━━━━━━━━━━━━━━━━━
          │ ├─ cache.get       +168ms       8ms          •
          │ ├─ SELECT orders   +200ms     320ms           ━━━━━━━━━━━━━━━━━
          │ └─ POST payments   +280ms     320ms               ━━━━━━━━━━━━━━━━━!
          └─ render HTML       +620ms     160ms                                ━━━━━━━━━

          Errors (1)
          POST payments
        "
      `);
  });

  it('places overlapping siblings on one shared timeline', () => {
    const output = renderTerminal(
      trace(span('beta', 30, 40), span('alpha', 20, 40)),
      options
    );
    const root = barOf(output, 'GET /api/hello');
    const alpha = barOf(output, '├─ alpha');
    const beta = barOf(output, '└─ beta');

    expect(root).toBe('░'.repeat(root.length));
    expect(alpha.indexOf('━')).toBeLessThan(beta.indexOf('━'));
    expect(alpha.lastIndexOf('━')).toBeLessThan(beta.lastIndexOf('━'));
    expect(output).not.toContain('http.url');
    expect(output).not.toMatch(/\*\*|`|##/);
    expect(output).not.toContain('\u001b');
    expect(output.endsWith('\n')).toBe(true);
    expect(output.endsWith('\n\n')).toBe(false);
  });

  it('prints each row start offset next to its duration', () => {
    const output = renderTerminal(trace(span('child', 40, 20)), options);

    expect(output).toMatch(/Span\s+Start\s+Duration\s+Elapsed ms/);
    expect(output).toMatch(/└─ child\s+\+40ms\s+20ms/);
  });

  it.each([
    60, 74, 80, 120, 200,
  ])('fits the chart and ruler into %i columns, leaving a right margin', columns => {
    const output = renderTerminal(trace(span('child', 20, 40)), {
      ...options,
      columns,
    });

    expect(output).toContain('Elapsed ms');
    const ruler = output.split('\n').find(row => /^\s+0\s/.test(row));
    expect(ruler?.trim()).toMatch(/^0\s+(?:\d+(?:\.\d+)?\s+)*100$/);
    const widths = output.split('\n').map(row => stringWidth(row));
    expect(Math.max(...widths)).toBe(columns - RIGHT_MARGIN);
  });

  it.each([20, 40, 59])('uses a compact tree at %i columns', columns => {
    const output = renderTerminal(trace(span('child', 20, 40)), {
      ...options,
      columns,
    });

    expect(output).not.toContain('Elapsed');
    expect(output).not.toMatch(/[░━•]/);
    expect(output).toContain('└─');
    expect(output).toContain('40ms');
    for (const row of output.split('\n')) {
      expect(stringWidth(row)).toBeLessThanOrEqual(columns);
    }
  });

  it.each([
    undefined,
    0,
    -10,
    NaN,
    Infinity,
  ])('defaults invalid width %s to 80 columns', columns => {
    expect(renderTerminal(trace(), { ...options, columns })).toBe(
      renderTerminal(trace(), { ...options, columns: 80 + RIGHT_MARGIN })
    );
  });

  it('floors fractional widths and bounds small widths to 20', () => {
    expect(renderTerminal(trace(), { ...options, columns: 74.9 })).toBe(
      renderTerminal(trace(), options)
    );
    expect(renderTerminal(trace(), { ...options, columns: 1 })).toBe(
      renderTerminal(trace(), { ...options, columns: 20 + RIGHT_MARGIN })
    );
  });

  it('preserves sibling connectors through nested descendants', () => {
    const output = renderTerminal(
      trace(
        span('beta', 70, 20),
        span('alpha', 10, 50),
        span('nested', 20, 20, 'alpha')
      ),
      options
    );

    expect(output.indexOf('├─ alpha')).toBeGreaterThan(-1);
    expect(output.indexOf('├─ alpha')).toBeLessThan(
      output.indexOf('│ └─ nested')
    );
    expect(output.indexOf('│ └─ nested')).toBeLessThan(
      output.indexOf('└─ beta')
    );
  });

  it('truncates names in the middle and aligns wide and combining characters', () => {
    const name = `数据库 e\u0301 🚀 ${'long-operation-'.repeat(4)}suffix`;
    const output = renderTerminal(trace(span(name, 0, 20)), options);
    const rows = output.split('\n');
    const row = rows.find(line => line.includes('└─'))!;
    const head = rows.find(line => line.includes('Elapsed'))!;

    expect(row).toContain('└─ 数据库');
    expect(row).toContain('…');
    expect(row).toContain('suffix');
    expect(row).not.toContain('�');
    // Wide characters still line up with the Duration column.
    expect(stringWidth(row.slice(0, row.indexOf('20ms') + 4))).toBe(
      stringWidth(head.slice(0, head.indexOf('Duration') + 8))
    );
    expect(stringWidth(row)).toBeLessThanOrEqual(74);
  });

  it('compacts deep ancestry and reports the existing depth limit', () => {
    const children = Array.from({ length: 258 }, (_, index) =>
      span(
        `depth-${index + 1}`,
        index / 100,
        1,
        index ? `depth-${index}` : 'root'
      )
    );
    const output = renderTerminal(trace(...children), options);

    expect(output).toContain('… └─ depth-256');
    expect(output).toContain('Tree truncated at depth 256.');
    expect(output).toContain('Orphan spans');
    expect(output).toContain('depth-258');
    for (const row of output.split('\n')) {
      expect(stringWidth(row)).toBeLessThanOrEqual(74);
    }
  });

  it('keeps exact durations for tiny and zero-duration spans at the final boundary', () => {
    const output = renderTerminal(
      trace(
        span('tiny', 88, 0.1),
        span('zero', 100, 0),
        span('negative', 99, -1)
      ),
      options
    );
    const tiny = barOf(output, '─ tiny');
    const zero = barOf(output, '─ zero');

    expect(tiny.trim()).toBe('•');
    expect(tiny.indexOf('•')).toBe(Math.floor(0.88 * tiny.length));
    expect(output).toMatch(/─ tiny\s+\+88ms\s+100μs/);
    expect(zero.trimEnd().endsWith('•')).toBe(true);
    expect(zero.indexOf('•')).toBe(zero.length - 1);
    expect(output).toMatch(/─ zero\s+\+100ms\s+0ms/);
    expect(barOf(output, '─ negative').match(/•/g)).toHaveLength(1);
    expect(output).not.toContain('╷');
  });

  it('shows a span no earlier than its parent, and covers orphans after the root', () => {
    const input = trace(
      // Recorded 20ms before its parent starts, as happens with clock skew.
      span('early', 20, 45),
      span('orphan', 80, 10, 'missing')
    );
    input.spans[0].startTime = [0, 40_000_000];
    input.spans[0].duration = [0, 20_000_000];
    const output = renderTerminal(input, options);
    const rows = output.split('\n');

    expect(output).toContain('20ms · 3 spans');
    // The timeline runs from the root's start (40ms) to the latest end (90ms).
    expect(rows.find(row => /^\s+0\s/.test(row))?.trimEnd()).toMatch(/50$/);
    expect(output).toMatch(/GET \/api\/hello\s+\+0ms\s+20ms/);
    // Only the start moves: the span keeps its duration and its end.
    expect(output).toMatch(/─ early\s+\+0ms\s+45ms/);
    const root = barOf(output, 'GET /api/hello');
    const early = barOf(output, '─ early');
    expect(root.startsWith('░')).toBe(true);
    expect(early.startsWith('━')).toBe(true);
    // It ends at 65ms, halfway along the 50ms timeline.
    expect(early.trimEnd().length).toBe(Math.ceil(early.length / 2));
    expect(output).toContain('Orphan spans');
    expect(output).toMatch(/orphan\s+\+40ms\s+10ms/);
    expect(barOf(output, 'orphan ').trimEnd().endsWith('━')).toBe(true);
    expect(barOf(output, 'orphan ').trimEnd().length).toBe(root.length);
  });

  it('draws waitUntil work dotted, in its own row and in the function it belongs to', () => {
    const input = trace(
      span('Invoke Function', 0, 200),
      span('handler', 0, 100, 'Invoke Function'),
      span('waitUntil', 100, 100, 'Invoke Function'),
      span('flush', 110, 60, 'waitUntil')
    );
    const output = renderTerminal(input, options);
    const invoke = barOf(output, '─ Invoke Function');
    const waitUntil = barOf(output, '─ waitUntil');
    // The chart is an odd number of cells wide; the middle one is waitUntil's.
    const solid = Math.floor(invoke.length / 2);
    const dotted = invoke.length - solid;

    // The function runs for the whole 200ms, but its second half is work
    // after the 100ms response, on the same cells as the waitUntil row.
    expect(invoke).toBe(`${'━'.repeat(solid)}${'·'.repeat(dotted)}`);
    expect(waitUntil).toBe(`${' '.repeat(solid)}${'·'.repeat(dotted)}`);
    expect(barOf(output, '─ handler').trimEnd()).toMatch(/^━+$/);
    expect(barOf(output, '─ flush').trim()).toMatch(/^·+$/);
    // The chart shows it; there is no line in the header about it.
    expect(output).not.toContain('Timeline');

    // The dots are as bright as the bars; only the pattern sets them apart.
    const colored = renderTerminal(input, { ...options, color: true });
    expect(colored).toContain(`${'━'.repeat(solid)}${'·'.repeat(dotted)}`);
    expect(colored).not.toContain('\u001b[2m·');
    expect(stripAnsi(colored)).toBe(output);

    const ascii = renderTerminal(input, { ...options, unicode: false });
    expect(barOf(ascii, '- Invoke Function')).toBe(
      `${'#'.repeat(solid)}${'.'.repeat(dotted)}`
    );
  });

  it('dots what the function is still doing while its waitUntil runs, and nothing above it', () => {
    // A page's function calls an API route. The route answers at 60ms from
    // its cache, then refreshes the cache in waitUntil until 200ms. The page
    // keeps rendering until 150ms, which is its own work.
    const input = trace(
      span('page fn', 0, 150),
      span('route fn', 10, 190, 'page fn'),
      span('answer', 10, 50, 'route fn'),
      span('refresh', 70, 120, 'route fn'),
      span('upstream', 80, 100, 'refresh'),
      span('waitUntil', 60, 140, 'route fn')
    );
    const output = renderTerminal(input, options);
    const width = barOf(output, '─ page fn').length;
    // The same cells as the waitUntil row's own bar.
    const from = Math.floor((60 / 200) * width);

    expect(barOf(output, '─ waitUntil')).toBe(
      `${' '.repeat(from)}${'·'.repeat(width - from)}`
    );
    expect(barOf(output, '─ route fn').trim()).toMatch(/^━+·+$/);
    expect(barOf(output, '─ route fn').indexOf('·')).toBe(from);
    // Still running in the function while its waitUntil is.
    expect(barOf(output, '─ refresh').trim()).toMatch(/^·+$/);
    expect(barOf(output, '─ upstream').trim()).toMatch(/^·+$/);
    // Done before the response, so it held the request up.
    expect(barOf(output, '─ answer').trim()).toMatch(/^━+$/);
    // Above the function: the page's own work, even while waitUntil runs.
    expect(barOf(output, '─ page fn').trim()).toMatch(/^━+$/);
  });

  it('leaves a short waitUntil out of the bars above it', () => {
    const output = renderTerminal(
      trace(
        span('Invoke Middleware', 10, 80),
        span('middleware', 10, 70, 'Invoke Middleware'),
        span('waitUntil', 80, 0.3, 'Invoke Middleware')
      ),
      options
    );

    expect(barOf(output, '─ Invoke Middleware')).not.toContain('·');
    expect(barOf(output, '─ waitUntil').trim()).toBe('•');
    expect(output).not.toContain('Timeline');
  });

  it.each([
    'first',
    'second',
  ])('keeps a grouped row solid where a sibling is still working: waiting span %s', position => {
    // Two calls of the same name share a row. One spends its second half in
    // waitUntil; the other works for the whole 200ms.
    const waiting = { ...span('call', 0, 200), spanId: 'waiting' };
    const working = { ...span('call', 0, 200), spanId: 'working' };
    const output = renderTerminal(
      trace(
        ...(position === 'first' ? [waiting, working] : [working, waiting]),
        span('handler', 0, 100, 'waiting'),
        span('waitUntil', 100, 100, 'waiting')
      ),
      options
    );
    const row = barOf(output, '─ call ×2');

    expect(row).toBe('━'.repeat(row.length));
    expect(barOf(output, '─ waitUntil').trim()).toMatch(/^·+$/);
  });

  it('keeps missing timing visible with an empty bar field', () => {
    const child = span('unknown start', 0, 40);
    delete child.startTime;
    const output = renderTerminal(trace(child), options);

    expect(barOf(output, '└─ unknown start').trim()).toBe('');
    expect(output).toMatch(/└─ unknown start\s+40ms/);
  });

  it.each([
    [NaN, 0],
    [Infinity, 0],
    [-Infinity, 0],
    [0, NaN],
    [0],
  ])('rejects invalid timing tuple %j', (...tuple) => {
    const invalid = tuple as [number, number];
    const child = { ...span('invalid', 0, 40), duration: invalid };
    const output = renderTerminal(trace(child), options);

    expect(barOf(output, '─ invalid').trim()).toBe('');
    expect(output).toMatch(/─ invalid\s+\+0ms\s+<unknown>/);
    child.duration = [0, 40_000_000];
    child.startTime = invalid;
    const missingStart = renderTerminal(trace(child), options);
    expect(barOf(missingStart, '─ invalid').trim()).toBe('');
    expect(missingStart).toMatch(/─ invalid\s+40ms/);
  });

  it('falls back to a tree when timing is missing or the envelope is zero', () => {
    const input = trace(span('child', 0, 0));
    input.spans[0].duration = [0, 0];
    expect(renderTerminal(input, options)).not.toContain('Elapsed');
    for (const item of input.spans) delete item.startTime;
    input.spans[0].duration = [0, 100_000_000];
    const output = renderTerminal(input, options);
    expect(output).not.toContain('Elapsed');
    expect(output).toContain('100ms');
    expect(output).toContain('└─ child');
  });

  it('uses microsecond and second rulers when appropriate', () => {
    const input = trace();
    input.spans[0].duration = [0, 500_000];
    expect(renderTerminal(input, options)).toContain('Elapsed μs');
    input.spans[0].duration = [2, 0];
    expect(renderTerminal(input, options)).toContain('Elapsed s');
  });

  it('renders cycle members as flat orphan rows', () => {
    const output = renderTerminal(
      trace(
        span('cycle-a', 0, 10, 'cycle-b'),
        span('cycle-b', 0, 10, 'cycle-a')
      ),
      options
    );
    const orphans = output.split('Orphan spans')[1];

    expect(orphans).toContain('  cycle-a');
    expect(orphans).toContain('  cycle-b');
    expect(orphans).not.toMatch(/[├└│]/);
  });

  it('groups same-name siblings into one row and draws every call on it', () => {
    const flags = [0, 30, 60].map((start, index) => ({
      ...span('flag', start, 10),
      spanId: `flag-${index}`,
    }));
    const output = renderTerminal(trace(...flags), options);

    expect(output.match(/[├└]─ flag/g)).toHaveLength(1);
    expect(output).toMatch(/└─ flag ×3\s+\+0ms\s+30ms/);
    // Three separate runs of bar cells, with gaps between the calls.
    expect(barOf(output, '└─ flag').trim().split(/\s+/)).toHaveLength(3);
  });

  it('merges children of grouped spans one level down', () => {
    const spans: Span[] = [];
    for (let i = 0; i < 3; i++) {
      spans.push({ ...span('fetch', i * 30, 20), spanId: `f${i}` });
      spans.push({ ...span('dns', i * 30, 2, `f${i}`), spanId: `d${i}` });
    }
    const output = renderTerminal(trace(...spans), options);

    expect(output).toContain('└─ fetch ×3');
    expect(output).toContain('  └─ dns ×3');
  });

  it('gives every span its own row with full', () => {
    const flags = [0, 30, 60].map((start, index) => ({
      ...span('flag', start, 10),
      spanId: `flag-${index}`,
    }));
    const output = renderTerminal(trace(...flags), { ...options, full: true });

    expect(output.match(/[├└]─ flag/g)).toHaveLength(3);
    expect(output).not.toContain('×3');
  });

  it('keeps the count visible when the name is truncated', () => {
    const children = Array.from({ length: 120 }, (_, index) => ({
      ...span('y'.repeat(100), index / 2, 0),
      spanId: `c${index}`,
    }));
    const output = renderTerminal(trace(...children), options);

    expect(output).toMatch(/└─ y+…y+ ×120/);
  });

  it('summarizes repeated operations with their share of the trace', () => {
    const output = renderTerminal(
      trace(
        { ...span('db.query', 10, 20), spanId: 'q1' },
        { ...span('db.query', 40, 30), spanId: 'q2' }
      ),
      options
    );
    const section = output.split('Repeated operations')[1].split('\n\n')[0];

    expect(section).toMatch(
      /db\.query\s+2×\s+50ms\s+25ms each\s+━{5}·{5}\s+50%/
    );
    expect(output.indexOf('Repeated operations')).toBeLessThan(
      output.indexOf('Elapsed')
    );
  });

  it('keeps the share meter short on a wide terminal', () => {
    const output = renderTerminal(
      trace(
        { ...span('db.query', 10, 20), spanId: 'q1' },
        { ...span('db.query', 40, 30), spanId: 'q2' }
      ),
      { ...options, columns: 200 }
    );
    const section = output.split('Repeated operations')[1].split('\n\n')[0];

    expect(section.trim()).toBe(
      'db.query          2×  50ms  25ms each  ━━━━━·····  50%'
    );
    // The meter's dots are not dimmed, the same as waitUntil in the chart.
    const colored = renderTerminal(
      trace(
        { ...span('db.query', 10, 20), spanId: 'q1' },
        { ...span('db.query', 40, 30), spanId: 'q2' }
      ),
      { ...options, columns: 200, color: true }
    );
    expect(colored).toContain('━━━━━·····  50%');
    expect(colored).not.toContain('\u001b[2m·');
  });

  it('counts spans that run at the same time once', () => {
    const flags = Array.from({ length: 10 }, (_, index) => ({
      ...span('flag', 10, 50),
      spanId: `flag-${index}`,
    }));
    const output = renderTerminal(trace(...flags), options);
    const section = output.split('Repeated operations')[1].split('\n\n')[0];

    // Ten 50ms calls at once take 50ms of a 100ms trace, not 500ms.
    expect(section).toMatch(/flag\s+10×\s+50ms\s+50ms each\s+━+·+\s+50%/);
    expect(output).toMatch(/└─ flag ×10\s+\+10ms\s+50ms/);
    expect(output).not.toContain('500ms');
  });

  it('measures shares against the whole timeline when spans outlive the root', () => {
    const output = renderTerminal(
      trace(
        { ...span('db.query', 10, 40), spanId: 'q1' },
        // Ends at 200ms, 100ms after the root span.
        { ...span('db.query', 60, 140), spanId: 'q2' }
      ),
      options
    );
    const section = output.split('Repeated operations')[1].split('\n\n')[0];

    expect(output).toContain('100ms · 3 spans');
    expect(section).toMatch(/db\.query\s+2×\s+180ms\s+90ms each\s+━{9}·\s+90%/);
    // The heading says what the shares are of, since it is not the 100ms above.
    expect(output).toContain(
      '\n  Repeated operations, as a share of the 200ms timeline\n'
    );
    expect(output).not.toContain('Timeline ');
  });

  it('leaves the heading plain when the trace is no longer than its root', () => {
    const output = renderTerminal(
      trace(
        { ...span('db.query', 10, 20), spanId: 'q1' },
        { ...span('db.query', 40, 30), spanId: 'q2' }
      ),
      options
    );

    expect(output).toContain('\n  Repeated operations\n');
  });

  it.each([
    28, 40, 50, 59,
  ])('fits repeated operations into %i columns by dropping columns', columns => {
    const output = renderTerminal(
      trace(
        { ...span('db.query users by id', 10, 20), spanId: 'q1' },
        { ...span('db.query users by id', 40, 30), spanId: 'q2' }
      ),
      { ...options, columns }
    );
    const section = output.split('Repeated operations')[1].split('\n\n')[0];

    // The count and total always stay; the bar goes first.
    expect(section).toMatch(/2×\s+50ms/);
    expect(section).not.toMatch(/[━─]/);
    expect(section.includes('25ms each')).toBe(columns >= 50);
    expect(section.includes('50%')).toBe(columns >= 40);
    for (const row of output.split('\n')) {
      expect(stringWidth(row)).toBeLessThanOrEqual(columns - RIGHT_MARGIN);
    }
  });

  it('puts an ID on its own line when it does not fit beside its label', () => {
    const input = trace();
    input.traceId = 'e5c0d1efb3904155472b01692c7f2d00';
    const output = renderTerminal(input, { requestId: 'req_abc', columns: 50 });

    expect(output).toContain(
      '\n  Trace id\n  e5c0d1efb3904155472b01692c7f2d00\n'
    );
    expect(output).toContain('\n  Request id      req_abc\n');
  });

  it('keeps two decimals for seconds', () => {
    const input = trace(span('slow', 1460, 1650), span('later', 1620, 20));
    input.spans[0].duration = [3, 146_000_000];
    const output = renderTerminal(input, options);

    expect(output).toContain('3.15s · 3 spans');
    expect(output).toMatch(/─ slow\s+\+1\.46s\s+1\.65s/);
    expect(output).toMatch(/─ later\s+\+1\.62s\s+20ms/);
  });

  it('shows the incomplete-trace warning in the summary', () => {
    expect(renderTerminal(trace(), { ...options, partial: true })).toContain(
      'Incomplete      Exceeded the span limit, so some spans are missing.'
    );
    expect(renderTerminal(trace(), options)).not.toContain('Incomplete');
  });

  it('shows errors without color and wraps full names, messages, and ordered hints', () => {
    const name = `fetch-${'long-name-'.repeat(10)}`;
    const child = {
      ...span(name, 10, 40),
      status: { code: 'Error' as const, message: '503 Service Unavailable' },
      attributes: {
        'http.url': `${'x'.repeat(100)}?token=secret_tok`,
        'http.target': '/charge?apiKey=secret_key',
        'db.statement': "SELECT * FROM users WHERE email = 'alice@secret.com'",
        'http.status_code': 503,
        secret: 'must-not-print',
      },
    };
    const output = renderTerminal(trace(child), options);
    const details = output.split('Errors (1)')[1];

    expect(output).toContain('2 spans · 1 error');
    expect(output).toMatch(/━+!\n/);
    expect(details.replace(/\s/g, '')).toContain(name);
    expect(details).toContain('503 Service Unavailable');
    expect(details.replace(/\s/g, '')).toContain(`${'x'.repeat(79)}…`);
    expect(details).toContain(
      'db.statement: SELECT * FROM users WHERE email = ?'
    );
    expect(details.indexOf('http.url')).toBeLessThan(
      details.indexOf('http.target')
    );
    expect(details.indexOf('http.target')).toBeLessThan(
      details.indexOf('db.statement')
    );
    expect(details.indexOf('db.statement')).toBeLessThan(
      details.indexOf('http.status_code')
    );
    expect(output).not.toContain('must-not-print');
    expect(output).not.toContain('secret_tok');
    expect(output).not.toContain('secret_key');
    expect(output).not.toContain('alice@secret.com');
    expect(output).not.toContain('\u001b');
    for (const row of output.split('\n')) {
      expect(stringWidth(row)).toBeLessThanOrEqual(74);
    }
    // Only an error's first line starts at the section's indent, so wrapped
    // names and hints read as part of it.
    const [first, ...rest] = details.trim().split('\n');
    expect(first.startsWith('fetch-')).toBe(true);
    expect(rest.length).toBeGreaterThan(4);
    for (const row of rest) {
      expect(row).toMatch(/^ {4}/);
    }
    expect(details).toContain('\n    http.target: /charge?<redacted>\n');
    const colored = renderTerminal(trace(child), { ...options, color: true });
    expect(colored).toContain('\u001b[31m');
    expect(colored).toContain('\u001b[2m░');
    expect(stripAnsi(colored)).toBe(output);
    const rootError = trace(child);
    rootError.spans[0].status = { code: 'Error' };
    const coloredRootError = renderTerminal(rootError, {
      ...options,
      color: true,
    });
    expect(coloredRootError).toContain('\u001b[31m░');
    expect(coloredRootError).not.toContain('\u001b[2m░');
  });

  it('uses ASCII glyphs and units when Unicode is disabled', () => {
    const child = {
      ...span('tiny', 88, 0.1),
      status: { code: 'Error' as const },
    };
    const output = renderTerminal(
      trace(
        child,
        { ...span('db.query', 10, 20), spanId: 'q1' },
        { ...span('db.query', 40, 30), spanId: 'q2' }
      ),
      { ...options, unicode: false }
    );

    expect(output).toContain('='.repeat(20));
    expect(output).toContain('\\- tiny');
    expect(output).toMatch(/100us\s+\*\s*!/);
    expect(output).not.toMatch(/100us\s+\|/);
    expect(output).toMatch(/#{5}\.{5}\s+50%/);
    expect(output).not.toMatch(/[^\x00-\x7f]/);
  });

  it('wraps complete endpoints and identifiers without truncation', () => {
    const input = trace();
    input.traceId = 'a'.repeat(96);
    input.spans[0].attributes!['http.target'] = `/${'long-path/'.repeat(12)}`;
    const requestId = 'b'.repeat(96);
    const output = renderTerminal(input, { requestId, columns: 40 });
    const compact = output.replace(/\s/g, '');

    expect(compact).toContain(input.traceId);
    expect(compact).toContain(requestId);
    expect(compact).toContain(`/${'long-path/'.repeat(12)}`);
    for (const row of output.split('\n')) {
      expect(row === '' || row.startsWith('  ')).toBe(true);
      expect(stringWidth(row)).toBeLessThanOrEqual(40);
    }
  });

  it('reads current OpenTelemetry attribute names for the endpoint', () => {
    const input = trace();
    input.spans[0].attributes = {
      'http.request.method': 'POST',
      'url.path': '/api/new',
      'http.response.status_code': 201,
    };

    expect(renderTerminal(input, options)).toContain('POST /api/new → 201');
  });

  it('removes ANSI escapes and remote control characters before layout', () => {
    const child = {
      ...span('fetch\u001b[2J\n\r\t\u0085\u202eupstream', 10, 40),
      status: {
        code: 'Error' as const,
        message: '\u001b[31mFailed\u001b[0m\nagain',
      },
      attributes: { 'http.url': '\u001b]0;title\u0007https://example.com\t/a' },
    };
    const input = trace(child);
    input.traceId = 'trace\r001';
    input.spans[0].attributes!['http.target'] = '/api\n/hello';
    const output = renderTerminal(input, {
      ...options,
      columns: 120,
      requestId: 'req\nabc',
    });

    expect(output).toContain('fetch\\nupstream');
    expect(output).toContain('Failed\\nagain');
    expect(output).toContain('https://example.com/a');
    expect(output).toContain('trace001');
    expect(output).toContain('req\\nabc');
    expect(output).not.toMatch(
      /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e]/
    );
  });

  it('handles empty traces and does not mutate inputs', () => {
    const empty = renderTerminal({ traceId: 'empty', spans: [] }, options);
    expect(empty).toContain('<unknown>');
    expect(empty).toContain('0 spans');
    expect(empty).toContain('No spans.');
    expect(empty).not.toContain('Elapsed');
    expect(empty.endsWith('\n\n')).toBe(false);

    const input = trace(span('child', 20, 40));
    const before = structuredClone(input);
    renderTerminal(input, options);
    expect(input).toEqual(before);
  });
});
