import type Client from './client';
import {
  type AccessToken,
  inspectTokenRequest,
  processInspectTokenResponse,
} from './oauth';

export type TokenIntrospectionResponse = AccessToken;

const VERCEL_API_ORIGIN = 'https://api.vercel.com';

/**
 * Introspects the client's token. The result is cached per client and token,
 * so the app-token checks a command makes share one request. Failures are not
 * cached.
 */
export async function introspectToken(
  client: Client
): Promise<TokenIntrospectionResponse> {
  const token = client.authConfig.token;

  if (!token) {
    throw new Error('No token to introspect');
  }

  if (new URL(client.apiUrl).origin !== VERCEL_API_ORIGIN) {
    throw new Error(
      'Token introspection is unavailable for custom API origins'
    );
  }

  const cached = client.tokenIntrospection;
  if (cached && cached.token === token) {
    return cached.promise;
  }

  const promise = requestIntrospection(token);
  const entry = { token, promise };
  client.tokenIntrospection = entry;
  promise.catch(() => {
    if (client.tokenIntrospection === entry) {
      client.tokenIntrospection = undefined;
    }
  });
  return promise;
}

/**
 * The id of the user that `token` belongs to, as the server reports it.
 * `undefined` when the token isn't active, when the request fails, and for a
 * custom API origin, as for `introspectToken`.
 */
export async function introspectTokenUserId(
  apiUrl: string,
  token: string
): Promise<string | undefined> {
  try {
    if (new URL(apiUrl).origin !== VERCEL_API_ORIGIN) {
      return undefined;
    }
    const introspection = await requestIntrospection(token);
    return introspection.active ? introspection.sub : undefined;
  } catch {
    return undefined;
  }
}

async function requestIntrospection(
  token: string
): Promise<TokenIntrospectionResponse> {
  const [error, introspection] = await processInspectTokenResponse(
    await inspectTokenRequest(token)
  );

  if (error) {
    throw error;
  }

  return introspection;
}
