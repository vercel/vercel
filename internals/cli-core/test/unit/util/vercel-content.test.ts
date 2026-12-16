import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  VercelContentError,
  createFailureReporter,
  fetchMarkdown,
  markdownForStdout,
  readJson,
  requestVercelContent,
  responseError,
} from '../../../src/util/vercel-content';
import ua from '../../../src/util/ua';
import { client } from '../../mocks/client';

const messages = {
  rateLimited: 'Too many requests.',
  unexpected: 'Unexpected response.',
};

const notFound = () =>
  new VercelContentError('not_found', "Couldn't find it.", {
    data: { path: 'x' },
  });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('requestVercelContent', () => {
  it('sends the CLI user agent without authorization', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('ok'));

    await requestVercelContent(new URL('https://vercel.com/x'), 'text/plain');

    const headers = new Headers(fetchMock.mock.calls[0][1]?.headers);
    expect(headers.get('user-agent')).toBe(ua);
    expect(headers.get('accept')).toBe('text/plain');
    expect(headers.has('authorization')).toBe(false);
  });

  it('reports a network failure', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));

    await expect(
      requestVercelContent(new URL('https://vercel.com/x'), 'text/plain')
    ).rejects.toMatchObject({ reason: 'network_error' });
  });
});

describe('responseError', () => {
  it('reports a 429 as retryable', () => {
    expect(
      responseError(new Response('', { status: 429 }), messages)
    ).toMatchObject({
      reason: 'rate_limited',
      message: 'Too many requests.',
      options: { retryable: true },
    });
  });

  it('reports other statuses as unexpected, with the status', () => {
    expect(
      responseError(new Response('', { status: 503 }), messages)
    ).toMatchObject({
      reason: 'api_error',
      message: 'Unexpected response.',
      options: { data: { status: 503 } },
    });
  });
});

describe('readJson', () => {
  it('reports a body that is not JSON as unexpected', async () => {
    await expect(
      readJson(new Response('<html>'), messages)
    ).rejects.toMatchObject({ reason: 'api_error', options: {} });
  });
});

describe('fetchMarkdown', () => {
  it.each([
    [404, 'not_found'],
    [429, 'rate_limited'],
    [500, 'api_error'],
  ])('reports a %i as %s', async (status, reason) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('', { status })
    );

    await expect(
      fetchMarkdown(new URL('https://vercel.com/x.md'), messages, notFound)
    ).rejects.toMatchObject({ reason });
  });
});

describe('markdownForStdout', () => {
  it('removes escape codes on a terminal, keeping tabs and line breaks', () => {
    expect(markdownForStdout(client, '# Title\u001b[2J\n\tcode')).toBe(
      '# Title\n\tcode\n'
    );
  });

  it('keeps the exact bytes when piped', () => {
    const isTTY = client.stdout.isTTY;
    client.stdout.isTTY = false;
    try {
      expect(markdownForStdout(client, '# Title\u001b[2J\n')).toBe(
        '# Title\u001b[2J\n'
      );
    } finally {
      client.stdout.isTTY = isTTY;
    }
  });
});

describe('createFailureReporter', () => {
  function reporter() {
    client.setArgv('kb', 'search', 'redirects', '--json');
    return createFailureReporter(client, {
      json: () => true,
      helpArgs: () => ['kb', '--help'],
      warnings: [],
    });
  }

  function stderrJson() {
    const lines = client.stderr.getFullOutput().trim().split('\n');
    return JSON.parse(lines[lines.length - 1]);
  }

  it.each([
    ['rate_limited', ['vercel', 'kb', 'search', 'redirects', '--json']],
    ['network_error', ['vercel', 'kb', 'search', 'redirects', '--json']],
    ['api_error', ['vercel', 'health']],
  ])('gives %s its recovery command', (reason, argv) => {
    const { failWithError } = reporter();

    expect(failWithError(new VercelContentError(reason, 'Failed.'))).toBe(1);
    expect(stderrJson()).toMatchObject({ reason, message: 'Failed.' });
    expect(
      stderrJson().next.map((step: { argv: string[] }) => step.argv)
    ).toEqual([argv]);
  });

  it('gives other reasons no recovery command', () => {
    const { failWithError } = reporter();

    failWithError(new VercelContentError('invalid_arguments', 'Bad cursor.'));

    expect(stderrJson()).not.toHaveProperty('next');
  });

  it('uses the given recovery for a missing page, keeping placeholders unquoted', () => {
    const { failWithError } = reporter();

    failWithError(notFound(), {
      label: 'Search',
      args: ['kb', 'search', '<query>'],
    });

    expect(stderrJson()).toMatchObject({
      reason: 'not_found',
      data: { path: 'x' },
    });
    expect(stderrJson().next[0].command).toBe('vercel kb search <query>');
  });

  it('exits 2 for a usage error, pointing to help', () => {
    const { usageError } = reporter();

    expect(usageError('Bad flag.')).toBe(2);
    expect(stderrJson()).toMatchObject({ reason: 'invalid_arguments' });
    expect(stderrJson().next[0].argv).toEqual(['vercel', 'kb', '--help']);
  });
});
