import { afterEach, describe, expect, it, vi } from 'vitest';
import kb from '../../../../src/commands/kb';
import { parseGuideSelector } from '../../../../src/commands/kb/api';
import ua from '../../../../src/util/ua';
import { client } from '../../../mocks/client';

const guides = [
  {
    authors: ['Ada Lovelace'],
    publishedAt: '2026-11-04',
    slug: 'ai-sdk-and-evlog',
    summary: 'Record AI SDK usage with evlog.',
    title: 'Capture AI SDK token usage with evlog',
    url: 'https://vercel.com/kb/guide/ai-sdk-and-evlog',
  },
  {
    authors: [],
    publishedAt: '2023-11-07T00:00:00.000Z',
    slug: 'secure-redirects',
    summary: null,
    title: 'Enhancing Security for Redirects',
    url: 'https://vercel.com/kb/guide/secure-redirects',
  },
];

const searchResults = guides.map(guide => ({
  ...guide,
  content: `The full body of ${guide.slug}.`,
}));

function mockJson(body: unknown, status = 200) {
  return vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  );
}

function mockText(body: string, status = 200) {
  return vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(body, {
      status,
      headers: { 'content-type': 'text/markdown; charset=utf-8' },
    })
  );
}

function requestedUrl(fetchMock: ReturnType<typeof mockJson>) {
  return String(fetchMock.mock.calls[0][0]);
}

function stderrJson() {
  const lines = client.stderr.getFullOutput().trim().split('\n');
  return JSON.parse(lines[lines.length - 1]);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('kb', () => {
  it('lists the latest guides as summaries without authorization', async () => {
    const fetchMock = mockJson({ items: guides });
    client.setArgv('kb');

    expect(await kb(client)).toBe(0);

    expect(requestedUrl(fetchMock)).toBe('https://vercel.com/api/kb?limit=5');
    const headers = new Headers(fetchMock.mock.calls[0][1]?.headers);
    expect(headers.get('user-agent')).toBe(ua);
    expect(headers.has('authorization')).toBe(false);

    const stdout = client.stdout.getFullOutput();
    expect(stdout).toContain(
      'Nov 4, 2026   Capture AI SDK token usage with evlog'
    );
    expect(stdout).toContain('https://vercel.com/kb/guide/ai-sdk-and-evlog');
    expect(stdout).toContain('Record AI SDK usage with evlog.');
    expect(stdout).toContain('Nov 7, 2023   Enhancing Security for Redirects');
  });

  it('passes --limit through', async () => {
    const fetchMock = mockJson({ items: guides });
    client.setArgv('kb', '--limit', '12');

    expect(await kb(client)).toBe(0);
    expect(requestedUrl(fetchMock)).toBe('https://vercel.com/api/kb?limit=12');
  });

  it('clamps --limit above the maximum with a warning', async () => {
    const fetchMock = mockJson({ items: guides });
    client.setArgv('kb', '--limit', '50', '--json');

    expect(await kb(client)).toBe(0);

    expect(requestedUrl(fetchMock)).toBe('https://vercel.com/api/kb?limit=20');
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      guides,
      warnings: [
        {
          reason: 'limit_clamped',
          message: '--limit 50 is above the maximum of 20. Using 20.',
        },
      ],
    });
  });

  it.each([
    '0',
    '-1',
    '2.5',
    'many',
  ])('rejects --limit %s before any request', async limit => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    client.setArgv('kb', '--limit', limit);

    expect(await kb(client)).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns the next-page cursor in JSON', async () => {
    mockJson({
      items: guides,
      pagination: { hasMore: true, limit: 5, nextCursor: '5' },
    });
    client.setArgv('kb', '--json');

    expect(await kb(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      guides,
      pagination: { next: '5' },
    });
  });

  it('prints the next-page command on stderr', async () => {
    mockJson({
      items: guides,
      pagination: { hasMore: true, limit: 5, nextCursor: '5' },
    });
    client.setArgv('kb');

    expect(await kb(client)).toBe(0);
    expect(client.stdout.getFullOutput()).not.toContain('Next page');
    expect(client.stderr.getFullOutput()).toContain(
      'Next page:\n    vercel kb --next 5'
    );
  });

  it('offers the docs and templates searches after a list', async () => {
    mockJson({
      items: guides,
      pagination: { hasMore: true, limit: 5, nextCursor: '5' },
    });
    client.setArgv('kb');

    expect(await kb(client)).toBe(0);
    expect(client.stdout.getFullOutput()).not.toContain('Search');
    expect(client.stderr.getFullOutput()).toContain(
      [
        '  Next steps:',
        '    Next page:',
        '    vercel kb --next 5',
        '',
        '    Search the docs:',
        '    vercel docs search <query>',
        '',
        '    Search templates:',
        '    vercel templates search <query>',
        '',
      ].join('\n')
    );
  });

  it('carries the search query to the docs and templates searches', async () => {
    mockJson({ items: searchResults });
    client.setArgv('kb', 'search', 'token', 'usage');

    expect(await kb(client)).toBe(0);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      [
        '  Next steps:',
        '    Search the docs:',
        "    vercel docs search 'token usage'",
        '',
        '    Search templates:',
        "    vercel templates search 'token usage'",
        '',
      ].join('\n')
    );
    expect(stderr).not.toContain('Knowledge Base');
  });

  it('offers the other searches when no guide matches', async () => {
    mockJson({ items: [] });
    client.setArgv('kb', 'search', 'nothing-matches');

    expect(await kb(client)).toBe(0);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('vercel docs search nothing-matches');
    expect(stderr).toContain('vercel templates search nothing-matches');
  });

  it('keeps the other searches on stderr in a non-interactive run', async () => {
    mockJson({ items: searchResults });
    client.nonInteractive = true;
    client.setArgv('kb', 'search', 'token');

    expect(await kb(client)).toBe(0);
    expect(client.stdout.getFullOutput()).not.toContain('vercel docs');
    expect(client.stderr.getFullOutput()).toContain(
      'Search the docs:\n    vercel docs search token'
    );
  });

  it('keeps only the next page when guidance is off', async () => {
    vi.stubEnv('VERCEL_GUIDANCE_DISABLED', '1');
    mockJson({
      items: guides,
      pagination: { hasMore: true, limit: 5, nextCursor: '5' },
    });
    client.setArgv('kb');

    expect(await kb(client)).toBe(0);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('\n  Next page:\n    vercel kb --next 5\n');
    expect(stderr).not.toContain('Next steps');
    expect(stderr).not.toContain('Search');
  });

  it('offers no other searches with --json', async () => {
    mockJson({ items: searchResults });
    client.setArgv('kb', 'search', 'token', '--json');
    expect(await kb(client)).toBe(0);
    expect(client.stderr.getFullOutput()).not.toContain('Search');
    expect(JSON.parse(client.stdout.getFullOutput())).not.toHaveProperty(
      'next'
    );
  });

  it('continues from --next and keeps a custom --limit', async () => {
    const fetchMock = mockJson({
      items: guides,
      pagination: { hasMore: true, limit: 3, nextCursor: '13' },
    });
    client.setArgv('kb', '--next', '10', '--limit', '3');

    expect(await kb(client)).toBe(0);
    expect(requestedUrl(fetchMock)).toBe(
      'https://vercel.com/api/kb?limit=3&cursor=10'
    );
    expect(client.stderr.getFullOutput()).toContain(
      'vercel kb --next 13 --limit 3'
    );
  });

  it('reports the last page', async () => {
    mockJson({
      items: guides,
      pagination: { hasMore: false, limit: 5, nextCursor: null },
    });
    client.setArgv('kb', '--next', '10', '--json');

    expect(await kb(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput()).pagination).toEqual({
      next: null,
    });
  });

  it('says when a page past the end is empty', async () => {
    mockJson({
      items: [],
      pagination: { hasMore: false, limit: 5, nextCursor: null },
    });
    client.setArgv('kb', '--next', '500');

    expect(await kb(client)).toBe(0);
    expect(client.stderr.getFullOutput()).toContain('No more guides.');
  });

  it.each([
    'has spaces',
    'semi;colon',
    '',
  ])('rejects --next %j before any request', async cursor => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    client.setArgv('kb', '--next', cursor);

    expect(await kb(client)).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports a cursor the API rejects as a usage error', async () => {
    mockJson({ error: { code: 'invalid_query' } }, 400);
    client.setArgv('kb', '--next', '99999', '--json');

    expect(await kb(client)).toBe(2);
    expect(stderrJson()).toMatchObject({ reason: 'invalid_arguments' });
  });

  it('does not take --next for search', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    client.setArgv('kb', 'search', 'redirects', '--next', '5');

    expect(await kb(client)).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('searches with a multi-word query and prints summaries only', async () => {
    const fetchMock = mockJson({ items: searchResults });
    client.setArgv('kb', 'search', 'edge', 'config', '--limit', '2');

    expect(await kb(client)).toBe(0);

    expect(requestedUrl(fetchMock)).toBe(
      'https://vercel.com/api/kb/search?q=edge+config&limit=2'
    );
    const stdout = client.stdout.getFullOutput();
    expect(stdout).toContain('Capture AI SDK token usage with evlog');
    expect(stdout).not.toContain('The full body of');
  });

  it('includes search content in JSON', async () => {
    mockJson({ items: searchResults });
    client.setArgv('kb', 'search', 'evlog', '--json');

    expect(await kb(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      guides: searchResults,
    });
  });

  it('requires a search query', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    client.setArgv('kb', 'search', '--json');

    expect(await kb(client)).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(stderrJson()).toMatchObject({
      status: 'error',
      reason: 'missing_arguments',
    });
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('rejects a search query over 200 characters', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    client.setArgv('kb', 'search', 'a'.repeat(201));

    expect(await kb(client)).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('prints an empty state on stderr', async () => {
    mockJson({ items: [] });
    client.setArgv('kb', 'search', 'nothing-matches');

    expect(await kb(client)).toBe(0);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).toContain(
      'No guides match this search.'
    );
  });

  it.each([
    ['ai-sdk-and-evlog', 'ai-sdk-and-evlog'],
    ['https://vercel.com/kb/guide/ai-sdk-and-evlog', 'ai-sdk-and-evlog'],
    [
      'https://vercel.com/kb/guide/how-to-optimize-next.js-sitecore',
      'how-to-optimize-next.js-sitecore',
    ],
  ])('inspects a guide given as %s', async (input, slug) => {
    const fetchMock = mockText('---\ntitle: A guide\n---\n\n# Body');
    client.setArgv('kb', 'inspect', input);

    expect(await kb(client)).toBe(0);
    expect(requestedUrl(fetchMock)).toBe(
      `https://vercel.com/kb/guide/${slug}.md`
    );
    expect(client.stdout.getFullOutput()).toBe(
      '---\ntitle: A guide\n---\n\n# Body\n'
    );
  });

  it('removes terminal escape codes from Markdown on a TTY', async () => {
    mockText('# Title\u001b[2J\u0007\n\tcode\n');
    client.setArgv('kb', 'inspect', 'ai-sdk-and-evlog');

    expect(await kb(client)).toBe(0);
    expect(client.stdout.getFullOutput()).toBe('# Title\n\tcode\n');
  });

  it('returns a guide as JSON', async () => {
    mockText('# Body\n');
    client.setArgv('kb', 'inspect', 'ai-sdk-and-evlog', '--format', 'json');

    expect(await kb(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      guide: {
        slug: 'ai-sdk-and-evlog',
        url: 'https://vercel.com/kb/guide/ai-sdk-and-evlog',
        content: '# Body\n',
      },
    });
  });

  it.each([
    'https://example.com/kb/guide/ai-sdk-and-evlog',
    'https://vercel.com/docs/functions',
    '../secrets',
    '',
  ])('rejects the guide %j before any request', async input => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    client.setArgv('kb', 'inspect', input);

    expect(await kb(client)).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requires a guide to inspect', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    client.setArgv('kb', 'inspect');

    expect(await kb(client)).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports a missing guide as not found', async () => {
    mockText('', 404);
    client.setArgv('kb', 'inspect', 'not-a-real-guide', '--json');

    expect(await kb(client)).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(stderrJson()).toMatchObject({
      status: 'error',
      reason: 'not_found',
      message: "Couldn't find guide not-a-real-guide.",
      data: { slug: 'not-a-real-guide' },
    });
    expect(stderrJson().next).toEqual([
      expect.objectContaining({
        command: 'vercel kb search <query>',
        argv: ['vercel', 'kb', 'search', '<query>'],
      }),
    ]);
  });

  it('reports rate limits as retryable', async () => {
    mockJson({ error: { code: 'rate_limited' } }, 429);
    client.setArgv('kb', 'search', 'redirects', '--json');

    expect(await kb(client)).toBe(1);
    expect(stderrJson()).toMatchObject({
      reason: 'rate_limited',
      retryable: true,
    });
    expect(stderrJson().next[0].argv).toEqual([
      'vercel',
      'kb',
      'search',
      'redirects',
      '--json',
    ]);
  });

  it('reports network failures', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    client.setArgv('kb');

    expect(await kb(client)).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      "Couldn't reach vercel.com."
    );
  });

  it('reports an unexpected response', async () => {
    mockJson({ items: [{ title: 'Missing fields' }] });
    client.setArgv('kb', '--json');

    expect(await kb(client)).toBe(1);
    expect(stderrJson()).toMatchObject({ reason: 'api_error' });
  });

  it('searches for words that are not a command', async () => {
    const fetchMock = mockJson({ items: searchResults });
    client.setArgv('kb', 'slack', 'bot', '--limit', '3');

    expect(await kb(client)).toBe(0);
    expect(requestedUrl(fetchMock)).toBe(
      'https://vercel.com/api/kb/search?q=slack+bot&limit=3'
    );
    expect(client.stdout.getFullOutput()).toContain(
      'Capture AI SDK token usage with evlog'
    );
    expect(client.stderr.getFullOutput()).not.toContain('Unknown command');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:search', value: 'default' },
      { key: 'option:limit', value: '3' },
      { key: 'argument:query', value: '[REDACTED]' },
    ]);
  });

  it('returns the default search as JSON', async () => {
    mockJson({ items: searchResults });
    client.setArgv('kb', 'evlog', '--json');

    expect(await kb(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput()).guides).toHaveLength(2);
  });

  it('keeps search and inspect as commands, not queries', async () => {
    const fetchMock = mockText('# Guide');
    client.setArgv('kb', 'inspect', 'ai-sdk-and-evlog');

    expect(await kb(client)).toBe(0);
    expect(requestedUrl(fetchMock)).toBe(
      'https://vercel.com/kb/guide/ai-sdk-and-evlog.md'
    );
  });

  it('still lists the latest guides with no words', async () => {
    const fetchMock = mockJson({ items: guides });
    client.setArgv('kb', '--limit', '2');

    expect(await kb(client)).toBe(0);
    expect(requestedUrl(fetchMock)).toBe('https://vercel.com/api/kb?limit=2');
  });

  it('rejects --next for a default search', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    client.setArgv('kb', 'rewrites', '--next', '5');

    expect(await kb(client)).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the query quoted in the rerun command', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    client.setArgv('kb', 'search', '<div>');

    expect(await kb(client)).toBe(1);
    expect(client.stderr.getFullOutput()).toContain("vercel kb search '<div>'");
  });

  it('rejects an option the subcommand does not take', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    client.setArgv('kb', 'inspect', 'ai-sdk-and-evlog', '--limit', '3');

    expect(await kb(client)).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an invalid output format', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    client.setArgv('kb', '--format', 'yaml');

    expect(await kb(client)).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('parseGuideSelector', () => {
  it.each([
    ['ai-sdk-and-evlog', 'ai-sdk-and-evlog'],
    ['  ai-sdk-and-evlog  ', 'ai-sdk-and-evlog'],
    ['https://www.vercel.com/kb/guide/ai-sdk-and-evlog/', 'ai-sdk-and-evlog'],
    ['https://vercel.com/kb/guide/ai-sdk-and-evlog.md', 'ai-sdk-and-evlog'],
    ['http://vercel.com/kb/guide/ai-sdk-and-evlog', null],
    ['https://vercel.com/kb/bulletin/cve-2026-0001', null],
    ['-starts-with-dash', null],
    ['has spaces', null],
  ])('parses %j as %j', (input, expected) => {
    expect(parseGuideSelector(input)).toBe(expected);
  });
});
