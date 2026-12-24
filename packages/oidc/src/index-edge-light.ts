import {
  exchangeVercelOidcToken,
  ExchangeVercelOidcTokenOptions,
} from './exchange-vercel-oidc-token';
import { getVercelOidcTokenSync } from './get-vercel-oidc-token-sync';
import { VercelAppTokenError } from './auth-errors';

export { getContext } from './get-context';
export {
  AccessTokenMissingError,
  RefreshAccessTokenFailedError,
  VercelAppTokenError,
} from './auth-errors';
export {
  createVercelAppAuthHeaders,
  createVercelAppTokenProvider,
  type VercelAppTokenProviderOptions,
} from './create-vercel-app-token-provider';
export { getVercelOidcTokenSync } from './get-vercel-oidc-token-sync';
export {
  exchangeVercelOidcToken,
  type ExchangeVercelOidcTokenOptions,
} from './exchange-vercel-oidc-token';

/**
 * Gets the current OIDC token in Edge Runtime.
 *
 * Edge Runtime does not support automatic token refresh, so this returns the
 * request-scoped token without checking expiration.
 */
export async function getVercelOidcToken(
  options?: ExchangeVercelOidcTokenOptions
): Promise<string> {
  let token = getVercelOidcTokenSync();
  if (options?.audience) {
    token = await exchangeVercelOidcToken({
      token,
      audience: options.audience,
      jti: options.jti,
    });
  }
  return token;
}

export async function getVercelToken(): Promise<string> {
  throw new Error('getVercelToken is not supported in Edge Runtime');
}

/**
 * Fails only when the token is read, so a provider created at module scope
 * does not break a bundle that is shared with Edge Runtime.
 */
export function oidcTokenFromFile(_filePath: string): () => Promise<string> {
  return async () => {
    throw new VercelAppTokenError(
      'oidcTokenFromFile is not supported in Edge Runtime'
    );
  };
}
