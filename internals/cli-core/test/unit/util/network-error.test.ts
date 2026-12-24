import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  getNetworkFailureCause,
  isRequestNotSent,
} from '../../../src/util/network-error';

function systemError(code: string) {
  return Object.assign(new Error(code), { code });
}

describe('getNetworkFailureCause', () => {
  it('names the cause of a real refused connection', async () => {
    // A port nothing listens on: bind one, then close it.
    const server = createServer();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    await new Promise(resolve => server.close(resolve));

    const err = await fetch(`http://127.0.0.1:${port}/`).catch(e => e);

    expect(err).toBeInstanceOf(TypeError);
    expect(getNetworkFailureCause(err)).toBe('The connection was refused.');
  });

  it.each([
    ['ENOTFOUND', 'The hostname could not be resolved.'],
    ['EAI_AGAIN', 'The hostname could not be resolved.'],
    ['ECONNRESET', 'The connection was reset.'],
    ['UND_ERR_SOCKET', 'The connection was reset.'],
    ['UND_ERR_CONNECT_TIMEOUT', 'The connection timed out.'],
    ['ETIMEDOUT', 'The connection timed out.'],
    ['ENETUNREACH', 'The network is unreachable.'],
  ])('names %s', (code, cause) => {
    const err = new TypeError('fetch failed', { cause: systemError(code) });
    expect(getNetworkFailureCause(err)).toBe(cause);
  });

  it('finds the code a few causes down', () => {
    const err = new TypeError('fetch failed', {
      cause: new Error('Request was cancelled.', {
        cause: systemError('ECONNREFUSED'),
      }),
    });
    expect(getNetworkFailureCause(err)).toBe('The connection was refused.');
  });

  it.each([
    ['a TypeError from a bug', new TypeError("Cannot read 'id' of undefined")],
    [
      'a TypeError with another cause',
      new TypeError('fetch failed', { cause: systemError('EACCES') }),
    ],
    [
      'an inherited property name',
      new TypeError('fetch failed', { cause: systemError('constructor') }),
    ],
    ['a system error that is not a TypeError', systemError('ECONNREFUSED')],
    ['a string', 'fetch failed'],
  ])('ignores %s', (_label, err) => {
    expect(getNetworkFailureCause(err)).toBeUndefined();
  });
});

describe('isRequestNotSent', () => {
  it('is true for a real refused connection', async () => {
    // A port nothing listens on: bind one, then close it.
    const server = createServer();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    await new Promise(resolve => server.close(resolve));

    const err = await fetch(`http://127.0.0.1:${port}/`, {
      method: 'PATCH',
      body: '{}',
    }).catch(e => e);

    expect(isRequestNotSent(err)).toBe(true);
  });

  it.each([
    'ENOTFOUND',
    'EAI_AGAIN',
    'ECONNREFUSED',
    'UND_ERR_CONNECT_TIMEOUT',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'ENETDOWN',
  ])('is true for %s, which comes before the request', code => {
    const err = new TypeError('fetch failed', { cause: systemError(code) });
    expect(isRequestNotSent(err)).toBe(true);
  });

  // The server can have the request when the connection was open.
  it.each([
    'ECONNRESET',
    'EPIPE',
    'UND_ERR_SOCKET',
    'ETIMEDOUT',
  ])('is false for %s, which can come after the request', code => {
    const err = new TypeError('fetch failed', { cause: systemError(code) });
    expect(isRequestNotSent(err)).toBe(false);
  });

  it('finds the code a few causes down', () => {
    const err = new TypeError('fetch failed', {
      cause: new Error('Request was cancelled.', {
        cause: systemError('ECONNREFUSED'),
      }),
    });
    expect(isRequestNotSent(err)).toBe(true);
  });

  it.each([
    ['a TypeError from a bug', new TypeError("Cannot read 'id' of undefined")],
    [
      'a TypeError with another cause',
      new TypeError('fetch failed', { cause: systemError('EACCES') }),
    ],
    ['a system error that is not a TypeError', systemError('ECONNREFUSED')],
    ['a string', 'fetch failed'],
  ])('is false for %s', (_label, err) => {
    expect(isRequestNotSent(err)).toBe(false);
  });
});
