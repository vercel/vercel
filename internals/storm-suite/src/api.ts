import type { Container, ContainerRequestInit } from '#storm/testserver-sdk';

// Server-state reads for checking what a CLI write did (front: fetchData).
// Requests go straight to the container with the current login's token,
// bypassing the CLI and the proxy.

/** Who `api()` reads as: a `Login` satisfies it. */
export interface ApiIdentity {
  readonly token: { readonly secretString: string };
  readonly team: { readonly id: string };
}

export interface Api {
  <T = unknown>(path: string, init?: ContainerRequestInit): Promise<T>;
  raw: (path: string, init?: ContainerRequestInit) => Promise<Response>;
}

/**
 * `api(path)` fetches `path` from the container as the current login, with
 * `teamId` defaulting to its team, and returns the JSON body (unchecked: the
 * caller names the type it expects). `api.raw` returns the response as is.
 */
export function createApi(
  target: Pick<Container, 'fetch'>,
  current: () => ApiIdentity | undefined
): Api {
  const raw = async (path: string, init?: ContainerRequestInit) => {
    const identity = current();
    if (!identity) {
      throw new Error('call login() before api()');
    }
    const url = new URL(path, 'http://placeholder');
    if (!url.searchParams.has('teamId')) {
      url.searchParams.set('teamId', identity.team.id);
    }
    const headers = new Headers(init?.headers);
    headers.set('authorization', `Bearer ${identity.token.secretString}`);
    return target.fetch(`${url.pathname}${url.search}`, { ...init, headers });
  };

  const api = async <T = unknown>(
    path: string,
    init?: ContainerRequestInit
  ) => {
    const response = await raw(path, init);
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(
        `api ${init?.method ?? 'GET'} ${path} failed with HTTP ${response.status}: ${body.slice(0, 300)}`
      );
    }
    return (await response.json()) as T;
  };

  return Object.assign(api, { raw });
}
