import type { Container } from '#storm/testserver-sdk';
import { describe, expect, test } from 'vitest';
import { type ApiIdentity, createApi } from './api.ts';

// `api` over a fake container (`fetch` only).

function fakeContainer(status = 200): {
  target: Pick<Container, 'fetch'>;
  paths: string[];
  headers: Headers[];
} {
  const paths: string[] = [];
  const headers: Headers[] = [];
  const target: Pick<Container, 'fetch'> = {
    fetch: async (path, init) => {
      paths.push(path);
      headers.push(new Headers(init?.headers));
      return status === 200
        ? Response.json({ ok: true })
        : new Response('nope', { status });
    },
  };
  return { target, paths, headers };
}

const identity: ApiIdentity = {
  token: { secretString: 'secret_1' },
  team: { id: 'team_1' },
};

describe('createApi', () => {
  test('reads as the current login, defaulting teamId to its team', async () => {
    const { target, paths, headers } = fakeContainer();
    const api = createApi(target, () => identity);

    expect(await api('/v2/user?x=1')).toEqual({ ok: true });
    expect(paths.at(-1)).toBe('/v2/user?x=1&teamId=team_1');
    expect(headers.at(-1)?.get('authorization')).toBe('Bearer secret_1');

    await api('/v2/user?teamId=other');
    expect(paths.at(-1)).toBe('/v2/user?teamId=other');
  });

  test('reads the current login at each call', async () => {
    const { target, headers } = fakeContainer();
    let current: ApiIdentity | undefined;
    const api = createApi(target, () => current);
    await expect(api('/x')).rejects.toThrow('call login() before api()');

    current = identity;
    await api('/x');
    expect(headers.at(-1)?.get('authorization')).toBe('Bearer secret_1');
  });

  test('throws on an HTTP error with a body excerpt, and raw returns it', async () => {
    const { target } = fakeContainer(500);
    const api = createApi(target, () => identity);
    await expect(api('/x')).rejects.toThrow(
      'api GET /x failed with HTTP 500: nope'
    );
    expect((await api.raw('/x')).status).toBe(500);
  });
});
