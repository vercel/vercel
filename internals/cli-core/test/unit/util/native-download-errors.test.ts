import { describe, expect, it } from 'vitest';
import { parseNpmrc, toDownloadError } from '../../../src/native-download';

describe('parseNpmrc', () => {
  it('reads key = value lines and skips comments', () => {
    expect(
      parseNpmrc(
        [
          '# comment',
          '; comment',
          'registry = https://npm.mirror.example/',
          '  Strict-SSL=false  ',
          '@vercel:registry=https://a.example/?x=1',
          'no equals sign',
          '=no key',
        ].join('\n')
      )
    ).toEqual([
      ['registry', 'https://npm.mirror.example/'],
      ['strict-ssl', 'false'],
      ['@vercel:registry', 'https://a.example/?x=1'],
    ]);
  });

  it('stays linear on whitespace a repository could use to stall a regex', () => {
    // Whitespace inside a value made the old regex rescan it quadratically.
    const line = `registry = a${' '.repeat(200_000)}b`;
    const started = performance.now();
    expect(parseNpmrc(`${line}\n${line}`)).toHaveLength(2);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

// undici reports network failures as `fetch failed`, with the real error a few
// causes deep.
function fetchFailed(cause: unknown) {
  return new TypeError('fetch failed', {
    cause: Object.assign(new Error('Request was cancelled.'), { cause }),
  });
}

describe('toDownloadError', () => {
  it.each([
    [
      'a connect timeout',
      fetchFailed(
        Object.assign(new Error('Connect Timeout Error'), {
          name: 'ConnectTimeoutError',
          code: 'UND_ERR_CONNECT_TIMEOUT',
        })
      ),
      'connect_timeout',
    ],
    [
      'ETIMEDOUT',
      fetchFailed(Object.assign(new Error('connect'), { code: 'ETIMEDOUT' })),
      'connect_timeout',
    ],
    [
      'a refusing proxy',
      fetchFailed(
        new Error('Proxy response (403) !== 200 when HTTP Tunneling')
      ),
      'proxy_refused',
    ],
    [
      'a proxy that wants credentials',
      fetchFailed(
        new Error('Proxy response (407) !== 200 when HTTP Tunneling')
      ),
      'proxy_auth_required',
    ],
    [
      'a DNS failure',
      fetchFailed(
        Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' })
      ),
      'dns',
    ],
    [
      'an untrusted certificate',
      fetchFailed(
        Object.assign(new Error('self-signed certificate in chain'), {
          code: 'SELF_SIGNED_CERT_IN_CHAIN',
        })
      ),
      'tls',
    ],
    [
      'a socket error',
      fetchFailed(
        Object.assign(new Error('other side closed'), {
          code: 'UND_ERR_SOCKET',
        })
      ),
      'network',
    ],
    ['an error without a code', new Error('boom'), 'other'],
  ])('classifies %s', (_, error, kind) => {
    expect(toDownloadError(error).kind).toBe(kind);
  });

  it('keeps the code behind a kind, never a message', () => {
    const failure = toDownloadError(
      fetchFailed(
        Object.assign(new Error('permission denied, open /home/me/x'), {
          code: 'EACCES',
        })
      )
    );
    expect(failure.kind).toBe('filesystem');
    expect(failure.code).toBe('EACCES');
    expect(toDownloadError(new Error('boom')).code).toBeUndefined();
  });

  it('reports the launcher hitting its own time limit as timed_out', () => {
    const deadline = AbortSignal.abort();
    expect(toDownloadError(new Error('aborted'), deadline).kind).toBe(
      'timed_out'
    );
  });
});
