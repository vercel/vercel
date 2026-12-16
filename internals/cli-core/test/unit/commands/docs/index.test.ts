import { afterEach, describe, expect, it, vi } from 'vitest';
import docs from '../../../../src/commands/docs';
import { parseDocsSelector } from '../../../../src/commands/docs/api';
import ua from '../../../../src/util/ua';
import { client } from '../../../mocks/client';

const pages = [
  {
    title: 'Rewrites on Vercel',
    url: 'https://vercel.com/docs/routing/rewrites',
    path: 'routing/rewrites',
    description: 'Serve content from another path or origin.',
    section: {
      title: 'Rewrites to a service',
      url: 'https://vercel.com/docs/routing/rewrites#rewrites-to-a-service',
    },
  },
  {
    title: 'Create a new project',
    url: 'https://vercel.com/docs/rest-api/projects/create-a-new-project',
    path: 'rest-api/projects/create-a-new-project',
    description: null,
    section: null,
  },
];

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

describe('docs search', () => {
  it('searches the docs without authorization and prints each page', async () => {
    const fetchMock = mockJson({ items: pages, query: 'rewrites' });
    client.setArgv('docs', 'search', 'rewrites');

    expect(await docs(client)).toBe(0);

    expect(requestedUrl(fetchMock)).toBe(
      'https://vercel.com/api/docs/search?q=rewrites&limit=5'
    );
    const headers = new Headers(fetchMock.mock.calls[0][1]?.headers);
    expect(headers.get('user-agent')).toBe(ua);
    expect(headers.has('authorization')).toBe(false);

    const stdout = client.stdout.getFullOutput();
    expect(stdout).toContain(
      [
        '  Rewrites on Vercel',
        '  Rewrites to a service',
        '  https://vercel.com/docs/routing/rewrites#rewrites-to-a-service',
        '  Serve content from another path or origin.',
      ].join('\n')
    );
    expect(stdout).toContain(
      '  Create a new project\n  https://vercel.com/docs/rest-api/projects/create-a-new-project'
    );
  });

  it('joins a multi-word query and passes --limit through', async () => {
    const fetchMock = mockJson({ items: pages, query: 'function timeout' });
    client.setArgv('docs', 'search', 'function', 'timeout', '--limit', '3');

    expect(await docs(client)).toBe(0);
    expect(requestedUrl(fetchMock)).toBe(
      'https://vercel.com/api/docs/search?q=function+timeout&limit=3'
    );
  });

  it('clamps --limit above the maximum with a warning', async () => {
    const fetchMock = mockJson({ items: pages, query: 'rewrites' });
    client.setArgv('docs', 'search', 'rewrites', '--limit', '50', '--json');

    expect(await docs(client)).toBe(0);
    expect(requestedUrl(fetchMock)).toBe(
      'https://vercel.com/api/docs/search?q=rewrites&limit=20'
    );
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      docs: pages,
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
    client.setArgv('docs', 'search', 'rewrites', '--limit', limit);

    expect(await docs(client)).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requires a query', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    client.setArgv('docs', 'search', '--json');

    expect(await docs(client)).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(stderrJson()).toMatchObject({ reason: 'missing_arguments' });
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('rejects a query over 200 characters', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    client.setArgv('docs', 'search', 'a'.repeat(201));

    expect(await docs(client)).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('points to guides and templates when nothing matches', async () => {
    mockJson({ items: [], query: 'nothing' });
    client.setArgv('docs', 'search', 'nothing', 'here');

    expect(await docs(client)).toBe(0);
    expect(client.stdout.getFullOutput()).toBe('');
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      [
        '  No docs pages match this search.',
        '',
        '  Next steps:',
        '    Search Knowledge Base guides:',
        "    vercel kb search 'nothing here'",
        '',
        '    Search templates:',
        "    vercel templates search 'nothing here'",
        '',
      ].join('\n')
    );
    expect(stderr).not.toContain('> ');
  });

  it('offers the guides and templates searches after results', async () => {
    mockJson({ items: pages, query: 'rewrites' });
    client.setArgv('docs', 'search', 'rewrites');

    expect(await docs(client)).toBe(0);
    expect(client.stdout.getFullOutput()).not.toContain('Search');
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      [
        '  Next steps:',
        '    Search Knowledge Base guides:',
        '    vercel kb search rewrites',
        '',
        '    Search templates:',
        '    vercel templates search rewrites',
        '',
      ].join('\n')
    );
    expect(stderr).not.toContain('Search the docs');
  });

  it('offers no other searches when guidance is off or with --json', async () => {
    vi.stubEnv('VERCEL_GUIDANCE_DISABLED', '1');
    mockJson({ items: [], query: 'nothing' });
    client.setArgv('docs', 'search', 'nothing');
    expect(await docs(client)).toBe(0);
    expect(client.stderr.getFullOutput()).toContain(
      'No docs pages match this search.'
    );
    expect(client.stderr.getFullOutput()).not.toContain('Next steps');
    vi.unstubAllEnvs();

    mockJson({ items: pages, query: 'rewrites' });
    client.setArgv('docs', 'search', 'rewrites', '--json');
    expect(await docs(client)).toBe(0);
    expect(client.stderr.getFullOutput()).not.toContain('Next steps');
    expect(client.stderr.getFullOutput()).not.toContain('vercel kb');
  });

  it('reports rate limits as retryable with a rerun command', async () => {
    mockJson({ error: { code: 'rate_limited' } }, 429);
    client.setArgv('docs', 'search', 'rewrites', '--json');

    expect(await docs(client)).toBe(1);
    expect(stderrJson()).toMatchObject({
      reason: 'rate_limited',
      retryable: true,
    });
    expect(stderrJson().next[0].argv).toEqual([
      'vercel',
      'docs',
      'search',
      'rewrites',
      '--json',
    ]);
  });

  it('reports network failures', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    client.setArgv('docs', 'search', 'rewrites');

    expect(await docs(client)).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      "Couldn't reach vercel.com."
    );
  });

  it('reports an unexpected response', async () => {
    mockJson({ items: [{ title: 'Missing fields' }] });
    client.setArgv('docs', 'search', 'rewrites', '--json');

    expect(await docs(client)).toBe(1);
    expect(stderrJson()).toMatchObject({ reason: 'api_error' });
  });
});

describe('docs inspect', () => {
  it.each([
    ['functions', 'functions'],
    ['/docs/functions', 'functions'],
    [
      'https://vercel.com/docs/routing/rewrites#rewrites-to-a-service',
      'routing/rewrites',
    ],
  ])('prints the page given as %s', async (input, path) => {
    const fetchMock = mockText('---\ntitle: A page\n---\n\n# Body');
    client.setArgv('docs', 'inspect', input);

    expect(await docs(client)).toBe(0);
    expect(requestedUrl(fetchMock)).toBe(`https://vercel.com/docs/${path}.md`);
    expect(client.stdout.getFullOutput()).toBe(
      '---\ntitle: A page\n---\n\n# Body\n'
    );
  });

  it.each([
    'https://vercel.com/docs',
    'https://vercel.com/docs/',
    '/docs',
  ])('prints the docs home given as %s', async input => {
    const fetchMock = mockText('# Vercel Documentation\n');
    client.setArgv('docs', 'inspect', input, '--json');

    expect(await docs(client)).toBe(0);
    expect(requestedUrl(fetchMock)).toBe('https://vercel.com/docs.md');
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      page: {
        path: '',
        url: 'https://vercel.com/docs',
        content: '# Vercel Documentation\n',
      },
    });
  });

  it('removes terminal escape codes from Markdown on a TTY', async () => {
    mockText('# Title\u001b[2J\u0007\n\tcode\n');
    client.setArgv('docs', 'inspect', 'functions');

    expect(await docs(client)).toBe(0);
    expect(client.stdout.getFullOutput()).toBe('# Title\n\tcode\n');
  });

  it('returns a page as JSON', async () => {
    mockText('# Body\n');
    client.setArgv('docs', 'inspect', 'functions', '--format', 'json');

    expect(await docs(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      page: {
        path: 'functions',
        url: 'https://vercel.com/docs/functions',
        content: '# Body\n',
      },
    });
  });

  it('reports a missing page as not found, with a search command', async () => {
    mockText('# Not found', 404);
    client.setArgv('docs', 'inspect', 'not-a-real-page', '--json');

    expect(await docs(client)).toBe(1);
    expect(stderrJson()).toMatchObject({
      reason: 'not_found',
      message: "Couldn't find docs page not-a-real-page.",
      data: { path: 'not-a-real-page' },
    });
    expect(stderrJson().next[0].command).toBe('vercel docs search <query>');
  });

  it.each([
    'https://example.com/docs/functions',
    'https://vercel.com/kb/guide/a-guide',
    '../secrets',
    'functions/$(id)',
    '',
  ])('rejects the page %j before any request', async input => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    client.setArgv('docs', 'inspect', input);

    expect(await docs(client)).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requires a page', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    client.setArgv('docs', 'inspect');

    expect(await docs(client)).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not take --limit', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    client.setArgv('docs', 'inspect', 'functions', '--limit', '3');

    expect(await docs(client)).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('docs command group', () => {
  it('searches for words that are not a command', async () => {
    const fetchMock = mockJson({ items: pages, query: 'edge config limits' });
    client.setArgv('docs', 'edge', 'config', 'limits', '--limit', '3');

    expect(await docs(client)).toBe(0);
    expect(requestedUrl(fetchMock)).toBe(
      'https://vercel.com/api/docs/search?q=edge+config+limits&limit=3'
    );
    expect(client.stdout.getFullOutput()).toContain('Rewrites on Vercel');
    expect(client.stderr.getFullOutput()).not.toContain('Unknown command');
  });

  it('records a default search as the search subcommand', async () => {
    mockJson({ items: pages, query: 'rewrites' });
    client.setArgv('docs', 'rewrites');

    expect(await docs(client)).toBe(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:search', value: 'default' },
      { key: 'argument:query', value: '[REDACTED]' },
    ]);
  });

  it('returns the default search as JSON', async () => {
    mockJson({ items: pages, query: 'rewrites' });
    client.setArgv('docs', 'rewrites', '--json');

    expect(await docs(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput()).docs).toHaveLength(2);
  });

  it('keeps search and inspect as commands, not queries', async () => {
    const fetchMock = mockText('# Functions');
    client.setArgv('docs', 'inspect', 'functions');

    expect(await docs(client)).toBe(0);
    expect(requestedUrl(fetchMock)).toBe(
      'https://vercel.com/docs/functions.md'
    );
  });

  it('rejects an option the default search does not take', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    client.setArgv('docs', 'rewrites', '--next', '2');

    expect(await docs(client)).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).toContain('vercel docs --help');
  });

  it('shows help on stdout when run with nothing to search for', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    client.setArgv('docs');

    expect(await docs(client)).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    const stdout = client.stdout.getFullOutput();
    expect(stdout).toContain('search');
    expect(stdout).toContain('(default)');
    expect(stdout).toContain('inspect');
  });

  it('rejects an invalid --limit before showing help', async () => {
    client.setArgv('docs', '--limit', '0');

    expect(await docs(client)).toBe(2);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).toContain(
      '--limit must be a whole number of 1 or more.'
    );
  });

  it('reports the missing query with --json and no words', async () => {
    client.setArgv('docs', '--json');

    expect(await docs(client)).toBe(2);
    expect(stderrJson()).toMatchObject({ reason: 'missing_arguments' });
    expect(stderrJson().next[0].argv).toEqual([
      'vercel',
      'docs',
      'search',
      '<query>',
    ]);
    expect(client.stdout.getFullOutput()).toBe('');
  });
});

describe('parseDocsSelector', () => {
  it.each([
    ['functions', 'functions'],
    ['  functions/  ', 'functions'],
    ['docs/functions', 'functions'],
    ['ai-gateway/models-and-providers', 'ai-gateway/models-and-providers'],
    ['functions#limits', 'functions'],
    ['https://www.vercel.com/docs/functions/', 'functions'],
    ['https://vercel.com/docs/functions.md', 'functions'],
    ['http://vercel.com/docs/functions', null],
    ['https://vercel.com/docs', ''],
    ['https://vercel.com/docs/', ''],
    ['https://www.vercel.com/docs#get-started', ''],
    ['https://vercel.com/docs.md', ''],
    ['/docs', ''],
    ['docs/', ''],
    ['https://vercel.com/docsearch', null],
    ['https://vercel.com/pricing', null],
    ['-functions', null],
    ['has spaces', null],
    ['functions//limits', null],
  ])('parses %j as %j', (input, expected) => {
    expect(parseDocsSelector(input)).toBe(expected);
  });
});
