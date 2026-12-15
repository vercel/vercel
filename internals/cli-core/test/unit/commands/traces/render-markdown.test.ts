import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../../../../src/commands/traces/render-markdown';
import type { Trace } from '../../../../src/commands/traces/types';

const REQUEST_ID = 'req_abc123';

describe('renderMarkdown', () => {
  it('renders a happy-path trace with nested spans', () => {
    const trace: Trace = {
      traceId: 'trace_abcdef0123456789',
      rootSpanId: 'span_root',
      spans: [
        {
          spanId: 'span_root',
          name: 'GET /api/hello',
          startTime: [0, 0],
          duration: [0, 250_000_000], // 250ms
          attributes: {
            'http.method': 'GET',
            'http.target': '/api/hello',
            'http.status_code': 200,
          },
          status: { code: 'Unset' },
        },
        {
          spanId: 'span_mw',
          parentSpanId: 'span_root',
          name: 'middleware',
          startTime: [0, 10_000_000],
          duration: [0, 50_000_000],
          status: { code: 'Ok' },
        },
        {
          spanId: 'span_fetch',
          parentSpanId: 'span_root',
          name: 'fetch upstream',
          startTime: [0, 80_000_000],
          duration: [0, 120_000_000],
          attributes: { 'http.url': 'https://api.example.com/users' },
          status: { code: 'Unset' },
        },
      ],
    };
    expect(
      renderMarkdown(trace, { requestId: REQUEST_ID })
    ).toMatchInlineSnapshot(`
      "# Trace \`trace_abcdef…\`

      - **Trace id:** \`trace_abcdef0123456789\`
      - **Request id:** \`req_abc123\`
      - **Endpoint:** \`GET /api/hello\` → 200
      - **Duration:** 250.0ms
      - **Spans:** 3

      ## Slowest by self time

      | Span             | Self time | Duration | % of trace |
      | ---------------- | --------: | -------: | ---------: |
      | \`fetch upstream\` |   120.0ms |  120.0ms |        48% |
      | \`GET /api/hello\` |    80.0ms |  250.0ms |        32% |
      | \`middleware\`     |    50.0ms |   50.0ms |        20% |

      ## Span tree

      Rows marked ×N group N sibling spans with the same name. Their times are wall-clock, so spans that overlap count once.

      | Depth |   Start | Duration | Self time | % of trace | Span               | Status | Details |
      | ----: | ------: | -------: | --------: | ---------: | ------------------ | ------ | ------- |
      |     0 |    +0ms |  250.0ms |    80.0ms |       100% | \`GET /api/hello\`   | unset  | http.status_code: 200 |
      |     1 | +10.0ms |   50.0ms |    50.0ms |        20% | ↳ \`middleware\`     | ok     |         |
      |     1 | +80.0ms |  120.0ms |   120.0ms |        48% | ↳ \`fetch upstream\` | unset  | http.url: \`https://api.example.com/users\` |
      "
    `);
  });

  it('renders an errored trace with the Errors section', () => {
    const trace: Trace = {
      traceId: 'trace_err',
      rootSpanId: 'r',
      spans: [
        {
          spanId: 'r',
          name: 'POST /api/checkout',
          startTime: [0, 0],
          duration: [0, 500_000_000],
          attributes: {
            'http.method': 'POST',
            'http.target': '/api/checkout',
            'http.status_code': 500,
          },
          status: { code: 'Unset' },
        },
        {
          spanId: 'fetch',
          parentSpanId: 'r',
          name: 'fetch upstream',
          startTime: [0, 50_000_000],
          duration: [0, 400_000_000],
          attributes: {
            'http.url': 'https://api.example.com/charge',
            'http.status_code': 503,
          },
          status: { code: 'Error', message: '503 Service Unavailable' },
        },
      ],
    };
    expect(
      renderMarkdown(trace, { requestId: REQUEST_ID })
    ).toMatchInlineSnapshot(`
      "# Trace \`trace_err\`

      - **Trace id:** \`trace_err\`
      - **Request id:** \`req_abc123\`
      - **Endpoint:** \`POST /api/checkout\` → 500
      - **Duration:** 500.0ms
      - **Spans:** 2 (1 error)

      ## Errors (1)

      - \`fetch upstream\` — \`503 Service Unavailable\`
        - http.url: \`https://api.example.com/charge\`
        - http.status_code: 503

      ## Slowest by self time

      | Span                 | Self time | Duration | % of trace |
      | -------------------- | --------: | -------: | ---------: |
      | \`fetch upstream\`     |   400.0ms |  400.0ms |        80% |
      | \`POST /api/checkout\` |   100.0ms |  500.0ms |        20% |

      ## Span tree

      Rows marked ×N group N sibling spans with the same name. Their times are wall-clock, so spans that overlap count once.

      | Depth |   Start | Duration | Self time | % of trace | Span                 | Status           | Details |
      | ----: | ------: | -------: | --------: | ---------: | -------------------- | ---------------- | ------- |
      |     0 |    +0ms |  500.0ms |   100.0ms |       100% | \`POST /api/checkout\` | unset            | http.status_code: 500 |
      |     1 | +50.0ms |  400.0ms |   400.0ms |        80% | ↳ \`fetch upstream\`   | error: \`503 Service Unavailable\` | http.url: \`https://api.example.com/charge\` |
      "
    `);
  });

  it('renders a Repeated operations section when names repeat', () => {
    const trace: Trace = {
      traceId: 'trace_repeat',
      rootSpanId: 'r',
      spans: [
        {
          spanId: 'r',
          name: 'GET /api/users',
          startTime: [0, 0],
          duration: [0, 1_000_000_000], // 1s
          attributes: {
            'http.method': 'GET',
            'http.target': '/api/users',
            'http.status_code': 200,
          },
        },
        {
          spanId: 'q1',
          parentSpanId: 'r',
          name: 'db.query users',
          startTime: [0, 100_000_000],
          duration: [0, 50_000_000],
        },
        {
          spanId: 'q2',
          parentSpanId: 'r',
          name: 'db.query users',
          startTime: [0, 200_000_000],
          duration: [0, 60_000_000],
        },
        {
          spanId: 'q3',
          parentSpanId: 'r',
          name: 'db.query users',
          startTime: [0, 300_000_000],
          duration: [0, 70_000_000],
        },
      ],
    };
    expect(
      renderMarkdown(trace, { requestId: REQUEST_ID })
    ).toMatchInlineSnapshot(`
      "# Trace \`trace_repeat\`

      - **Trace id:** \`trace_repeat\`
      - **Request id:** \`req_abc123\`
      - **Endpoint:** \`GET /api/users\` → 200
      - **Duration:** 1000ms
      - **Spans:** 4

      ## Slowest by self time

      | Span             | Self time | Duration | % of trace |
      | ---------------- | --------: | -------: | ---------: |
      | \`GET /api/users\` |   820.0ms |   1000ms |        82% |
      | \`db.query users\` |    70.0ms |   70.0ms |         7% |
      | \`db.query users\` |    60.0ms |   60.0ms |         6% |
      | \`db.query users\` |    50.0ms |   50.0ms |         5% |

      ## Repeated operations

      Total is wall-clock time, so calls that overlap count once.

      | Operation        | Count |   Total | Per call | % of trace |
      | ---------------- | ----: | ------: | -------: | ---------: |
      | \`db.query users\` |     3 | 180.0ms |   60.0ms |        18% |

      ## Span tree

      Rows marked ×N group N sibling spans with the same name. Their times are wall-clock, so spans that overlap count once.

      | Depth |    Start | Duration | Self time | % of trace | Span                  | Status | Details |
      | ----: | -------: | -------: | --------: | ---------: | --------------------- | ------ | ------- |
      |     0 |     +0ms |   1000ms |   820.0ms |       100% | \`GET /api/users\`      | unset  | http.status_code: 200 |
      |     1 | +100.0ms |  180.0ms |   180.0ms |        18% | ↳ \`db.query users\` ×3 | unset  |         |
      "
    `);
  });

  it('keeps one long span name from widening every row of the tree', () => {
    const baseUrl = `https://api.example.com/v1/invoices/${'upcoming/'.repeat(6)}list`;
    const url = `${baseUrl}?teamId=${'t'.repeat(20)}`;
    const redactedUrl = `${baseUrl}?<redacted>`;
    const trace: Trace = {
      traceId: 'trace_wide',
      rootSpanId: 'r',
      spans: [
        {
          spanId: 'r',
          name: 'GET /page',
          startTime: [0, 0],
          duration: [0, 100_000_000],
        },
        {
          spanId: 'q',
          parentSpanId: 'r',
          name: 'db.query',
          startTime: [0, 10_000_000],
          duration: [0, 20_000_000],
        },
        {
          spanId: 'f',
          parentSpanId: 'r',
          name: `fetch GET ${url}`,
          startTime: [0, 40_000_000],
          duration: [0, 50_000_000],
          attributes: { 'http.url': url, 'http.status_code': 200 },
        },
      ],
    };
    const output = renderMarkdown(trace, { requestId: REQUEST_ID });
    const tree = output.slice(output.indexOf('## Span tree')).split('\n');
    const row = (name: string) => tree.find(line => line.includes(name));

    // Padded to 40 characters, not to the width of the longest name.
    expect(row('db.query')).toBe(
      `|     1 | +10.0ms |   20.0ms |    20.0ms |        20% | ↳ \`db.query\`${' '.repeat(28)} | unset  |         |`
    );
    // The long row keeps its redacted URL. Since the URL is in the name
    // already, the details give the next attribute.
    expect(row('fetch GET')).toBe(
      `|     1 | +40.0ms |   50.0ms |    50.0ms |        50% | ↳ \`fetch GET ${redactedUrl}\` | unset  | http.status_code: 200 |`
    );

    // Summary tables also cap Span/Operation padding at 40 characters.
    const selfTimeSection = output
      .slice(
        output.indexOf('## Slowest by self time'),
        output.indexOf('## Span tree')
      )
      .split('\n');
    expect(selfTimeSection.find(line => line.includes('db.query'))).toBe(
      `| \`db.query\`${' '.repeat(30)} |    20.0ms |   20.0ms |        20% |`
    );

    const repeatedTrace: Trace = {
      traceId: 'trace_wide_repeat',
      rootSpanId: 'r',
      spans: [
        {
          spanId: 'r',
          name: 'GET /page',
          startTime: [0, 0],
          duration: [0, 100_000_000],
        },
        {
          spanId: 'q1',
          parentSpanId: 'r',
          name: 'db.query',
          startTime: [0, 10_000_000],
          duration: [0, 10_000_000],
        },
        {
          spanId: 'q2',
          parentSpanId: 'r',
          name: 'db.query',
          startTime: [0, 20_000_000],
          duration: [0, 10_000_000],
        },
        {
          spanId: 'f1',
          parentSpanId: 'r',
          name: `fetch GET ${url}`,
          startTime: [0, 30_000_000],
          duration: [0, 20_000_000],
        },
        {
          spanId: 'f2',
          parentSpanId: 'r',
          name: `fetch GET ${url}`,
          startTime: [0, 60_000_000],
          duration: [0, 20_000_000],
        },
      ],
    };
    const repeatedOut = renderMarkdown(repeatedTrace, {});
    const repeatedSection = repeatedOut
      .slice(
        repeatedOut.indexOf('## Repeated operations'),
        repeatedOut.indexOf('## Span tree')
      )
      .split('\n');
    expect(repeatedSection.find(line => line.includes('db.query'))).toBe(
      `| \`db.query\`${' '.repeat(30)} |     2 | 20.0ms |   10.0ms |        20% |`
    );
  });

  it('keeps every time and percentage within the trace when spans overlap or outlive the root', () => {
    const ms = (value: number): [number, number] => [0, value * 1_000_000];
    const trace: Trace = {
      traceId: 'trace_overlap',
      rootSpanId: 'r',
      spans: [
        { spanId: 'r', name: 'GET /page', startTime: ms(0), duration: ms(100) },
        // Ten flag checks at once: 50ms of the trace, 500ms if added up.
        ...Array.from({ length: 10 }, (_, index) => ({
          spanId: `flag-${index}`,
          parentSpanId: 'r',
          name: 'flag',
          startTime: ms(10),
          duration: ms(50),
        })),
        // Runs until 200ms, 100ms after the root span ends.
        {
          spanId: 'late',
          parentSpanId: 'r',
          name: 'waitUntil',
          startTime: ms(80),
          duration: ms(120),
        },
      ],
    };
    const output = renderMarkdown(trace, { requestId: REQUEST_ID });

    expect(output).toContain('- **Duration:** 100.0ms');
    expect(output).toContain(
      '- **Timeline:** 200.0ms, because `waitUntil` ran for 100.0ms after the response. Percentages are of the timeline.'
    );
    // Any other span that outlasts the root gets the general reason.
    const renamed = {
      ...trace,
      spans: trace.spans.map(span =>
        span.spanId === 'late' ? { ...span, name: 'stream body' } : span
      ),
    };
    expect(renderMarkdown(renamed, { requestId: REQUEST_ID })).toContain(
      '- **Timeline:** 200.0ms, because spans run outside the root span. Percentages are of the timeline.'
    );
    expect(output).toMatch(
      /\| `flag` +\| +10 \| +50\.0ms \| +50\.0ms \| +25% \|/
    );
    expect(output).toMatch(
      /\| +0 \| +\+0ms \| +100\.0ms \| +30\.0ms \| +50% \| `GET \/page`/
    );
    expect(output).toMatch(
      /\| +1 \| +\+10\.0ms \| +50\.0ms \| +50\.0ms \| +25% \| ↳ `flag` ×10/
    );
    expect(output).toMatch(
      /\| +1 \| +\+80\.0ms \| +120\.0ms \| +120\.0ms \| +60% \| ↳ `waitUntil`/
    );
    const percentages = [...output.matchAll(/(\d+)%/g)].map(match =>
      Number(match[1])
    );
    expect(Math.max(...percentages)).toBeLessThanOrEqual(100);
  });

  it('leaves out the timeline line when spans stay within the root', () => {
    const trace: Trace = {
      traceId: 'trace_inside',
      rootSpanId: 'r',
      spans: [
        {
          spanId: 'r',
          name: 'GET /page',
          startTime: [0, 0],
          duration: [0, 100_000_000],
        },
        {
          spanId: 'c',
          parentSpanId: 'r',
          name: 'render',
          startTime: [0, 10_000_000],
          // Ends 0.4ms after the root: start times are whole milliseconds.
          duration: [0, 90_400_000],
        },
      ],
    };

    expect(renderMarkdown(trace, { requestId: REQUEST_ID })).not.toContain(
      'Timeline'
    );
  });

  it('shows a span starting no earlier than its parent', () => {
    const ms = (value: number): [number, number] => [0, value * 1_000_000];
    const trace: Trace = {
      traceId: 'trace_skew',
      rootSpanId: 'r',
      spans: [
        { spanId: 'r', name: 'GET /page', startTime: ms(0), duration: ms(100) },
        {
          spanId: 'invoke',
          parentSpanId: 'r',
          name: 'Invoke Function',
          startTime: ms(32),
          duration: ms(60),
        },
        // Recorded 4ms before its parent, by a machine with another clock.
        {
          spanId: 'handler',
          parentSpanId: 'invoke',
          name: 'handler',
          startTime: ms(28),
          duration: ms(50),
        },
        {
          spanId: 'query',
          parentSpanId: 'handler',
          name: 'db.query',
          startTime: ms(40),
          duration: ms(10),
        },
      ],
    };
    const output = renderMarkdown(trace, { requestId: REQUEST_ID });

    expect(output).toMatch(
      /\| +1 \| +\+32\.0ms \| +60\.0ms \|.*↳ `Invoke Function`/
    );
    expect(output).toMatch(/\| +2 \| +\+32\.0ms \| +50\.0ms \|.*↳ `handler`/);
    expect(output).toMatch(/\| +3 \| +\+40\.0ms \| +10\.0ms \|.*↳ `db\.query`/);
    expect(output).not.toContain('+28.0ms');
  });

  it('names the root span when the trace is not an HTTP request', () => {
    const trace: Trace = {
      traceId: 'trace_stream',
      rootSpanId: 'r',
      spans: [
        {
          spanId: 'r',
          name: 'stream.ws.write_frame',
          startTime: [0, 0],
          duration: [0, 7_000_000],
        },
      ],
    };
    const output = renderMarkdown(trace, { requestId: REQUEST_ID });

    expect(output).toContain('- **Root span:** `stream.ws.write_frame`');
    expect(output).not.toContain('Endpoint');
    expect(output).not.toContain('<unknown>');
  });

  it('renders an empty trace with a placeholder', () => {
    const trace: Trace = { traceId: 'trace_empty', spans: [] };
    expect(
      renderMarkdown(trace, { requestId: REQUEST_ID })
    ).toMatchInlineSnapshot(`
      "# Trace \`trace_empty\`

      - **Trace id:** \`trace_empty\`
      - **Request id:** \`req_abc123\`
      - **Endpoint:** <unknown>
      - **Duration:** <unknown>
      - **Spans:** 0

      ## Span tree

      _No spans._
      "
    `);
  });

  it('caps the tree, keeping errors and slow branches, and says what was cut', () => {
    const spans: Trace['spans'] = [
      {
        spanId: 'root',
        name: 'GET /',
        startTime: [0, 0],
        duration: [1, 0],
        status: { code: 'Unset' },
      },
    ];
    for (let i = 0; i < 150; i++) {
      spans.push({
        spanId: `s${i}`,
        parentSpanId: 'root',
        name: `step ${i}`,
        startTime: [0, i * 1_000_000],
        duration: [0, (i + 1) * 1_000],
        status: { code: 'Unset' },
      });
    }
    // The shortest span, but an error, so it must survive the cap.
    spans.push({
      spanId: 'fail',
      parentSpanId: 'root',
      name: 'charge card',
      startTime: [0, 0],
      duration: [0, 1],
      status: { code: 'Error', message: 'declined' },
    });

    const out = renderMarkdown({ traceId: 't', rootSpanId: 'root', spans }, {});
    const tree = out.slice(out.indexOf('## Span tree'));
    const rows = tree.split('\n').filter(line => /^\| +\d+ \| +\+/.test(line));
    expect(rows).toHaveLength(96);
    expect(tree).toContain('`charge card` | error: `declined`');
    expect(tree).toContain('`step 149`');
    expect(tree).not.toContain('`step 0`');
    expect(tree).toContain(
      '_56 spans omitted to keep the tree short. Errors and the slowest branches are kept. Run with --full to list every span, or --json for the raw trace._'
    );
  });

  it('lists every span with full, without grouping or a cap', () => {
    const spans: Trace['spans'] = [
      {
        spanId: 'root',
        name: 'GET /',
        startTime: [0, 0],
        duration: [1, 0],
        status: { code: 'Unset' },
      },
    ];
    for (let i = 0; i < 150; i++) {
      spans.push({
        spanId: `s${i}`,
        parentSpanId: 'root',
        name: 'db.query',
        startTime: [0, i * 1_000_000],
        duration: [0, 1_000_000],
        status: { code: 'Unset' },
      });
    }
    const trace = { traceId: 't', rootSpanId: 'root', spans };
    const rowsOf = (out: string) =>
      out
        .slice(out.indexOf('## Span tree'))
        .split('\n')
        .filter(line => line.includes('db.query'));

    expect(rowsOf(renderMarkdown(trace, {}))).toEqual([
      '|     1 |  +0ms |  150.0ms |   150.0ms |        15% | ↳ `db.query` ×150 | unset  |         |',
    ]);
    const full = renderMarkdown(trace, { full: true });
    expect(rowsOf(full)).toHaveLength(150);
    expect(full).not.toContain('omitted');
  });

  it('reads current OpenTelemetry attribute names', () => {
    const trace: Trace = {
      traceId: 't',
      rootSpanId: 'root',
      spans: [
        {
          spanId: 'root',
          name: 'GET /api',
          startTime: [0, 0],
          duration: [0, 10_000_000],
          attributes: {
            'http.request.method': 'GET',
            'url.path': '/api',
            'http.response.status_code': 200,
            'url.full': 'https://example.com/api',
          },
          status: { code: 'Unset' },
        },
      ],
    };
    const out = renderMarkdown(trace, {});
    expect(out).toContain('- **Endpoint:** `GET /api` → 200');
    expect(out).toContain('url.full: `https://example.com/api`');
  });

  it('fences remote text so span names and messages cannot inject active Markdown', () => {
    const trace: Trace = {
      traceId: '[tid](https://evil.example)',
      rootSpanId: 'r',
      spans: [
        {
          spanId: 'r',
          name: '[click](https://evil.example)',
          startTime: [0, 0],
          duration: [0, 50_000_000],
          status: {
            code: 'Error',
            message:
              'bad `code` | [phish](https://evil.example) www.evil.example\n\u001b[31mnext',
          },
          attributes: {
            'http.url': 'https://evil.example/a|b',
          },
        },
        {
          spanId: 'bs',
          parentSpanId: 'r',
          name: 'bad \\| [escape1](https://evil.example) and \\\\| [escape2](https://evil.example)',
          startTime: [0, 10_000_000],
          duration: [0, 20_000_000],
        },
      ],
    };
    const out = renderMarkdown(trace, {
      requestId: '[req](https://evil.example)',
    });

    expect(out).toContain(
      '- `[click](https://evil.example)` — ``bad `code` | [phish](https://evil.example) www.evil.example\\nnext``'
    );
    expect(out).toContain('  - http.url: `https://evil.example/a|b`');
    expect(out).toContain(
      'error: ``bad `code` \\| [phish](https://evil.example) www.evil.example\\nnext``'
    );
    expect(out).toContain('http.url: `https://evil.example/a\\|b`');
    expect(out).toContain(
      '`bad \\\\\\| [escape1](https://evil.example) and \\\\\\\\\\| [escape2](https://evil.example)`'
    );
    expect(out).not.toContain('\u001b');
    // Every GFM table row must keep the same number of unescaped-pipe cells as
    // its header (a pipe preceded by an even number of backslashes splits cells).
    const countGfmCells = (row: string) => {
      let cells = 0;
      let backslashes = 0;
      for (let i = 0; i < row.length; i++) {
        if (row[i] === '\\') {
          backslashes++;
        } else {
          if (row[i] === '|' && backslashes % 2 === 0) {
            cells++;
          }
          backslashes = 0;
        }
      }
      return cells - 1;
    };
    let expectedCols: number | null = null;
    for (const line of out.split('\n')) {
      if (line.startsWith('| ')) {
        const cols = countGfmCells(line);
        if (expectedCols === null) {
          expectedCols = cols;
        } else {
          expect(cols).toBe(expectedCols);
        }
      } else {
        expectedCols = null;
      }
    }
    // Strip properly fenced inline code spans (double then single) and confirm
    // no raw Markdown links remain outside code spans.
    const outsideCode = out
      .replace(/``[^`]+(?:`[^`]+)*``/g, '')
      .replace(/`[^`]+`/g, '');
    expect(outsideCode).not.toContain('](');
  });

  it('redacts sensitive URL components and SQL literals in trace summaries', () => {
    const trace: Trace = {
      traceId: 'trace_redact',
      rootSpanId: 'r',
      spans: [
        {
          spanId: 'r',
          name: 'GET /checkout?apiKey=key_secret',
          startTime: [0, 0],
          duration: [0, 100_000_000],
          attributes: {
            'http.method': 'GET',
            'http.target': '/checkout?apiKey=key_secret#frag',
            'http.status_code': 500,
          },
          status: { code: 'Unset' },
        },
        {
          spanId: 'pay',
          parentSpanId: 'r',
          name: 'fetch POST https://admin:topsecret@api.example.com/v1/pay?token=tok_secret#frag',
          startTime: [0, 10_000_000],
          duration: [0, 40_000_000],
          attributes: {
            'url.full':
              'https://admin:topsecret@api.example.com/v1/pay?token=tok_secret#frag',
            'db.query.text':
              "SELECT * FROM users WHERE email = 'alice@secret.com' AND pin = 9876 -- comment_secret",
          },
          status: {
            code: 'Error',
            message:
              'Upstream https://u:pass_secret@upstream.internal/a?k=v_secret failed',
          },
        },
      ],
    };
    const out = renderMarkdown(trace, {});

    expect(out).toContain('- **Endpoint:** `GET /checkout?<redacted>` → 500');
    expect(out).toContain('https://api.example.com/v1/pay?<redacted>');
    expect(out).toContain(
      'db.query.text: `SELECT * FROM users WHERE email = ? AND pin = ?`'
    );
    expect(out).toContain(
      'Upstream https://upstream.internal/a?<redacted> failed'
    );
    for (const secret of [
      'key_secret',
      'topsecret',
      'tok_secret',
      'frag',
      'alice@secret.com',
      '9876',
      'pass_secret',
      'v_secret',
      'comment_secret',
    ]) {
      expect(out).not.toContain(secret);
    }
  });

  it('warns in the output when the trace is incomplete', () => {
    const trace: Trace = { traceId: 't', spans: [] };
    expect(renderMarkdown(trace, { partial: true })).toContain(
      '> **Warning:** This trace is incomplete. It exceeded the span limit, so some spans are missing.'
    );
    expect(renderMarkdown(trace, {})).not.toContain('Warning');
  });
});
