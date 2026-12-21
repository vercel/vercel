import type { GetVercelTokenOptions } from './token-util';

export { getVercelOidcToken } from './get-vercel-oidc-token-with-refresh';
export { getVercelOidcTokenSync } from './get-vercel-oidc-token-sync';
export { getContext } from './get-context';
export {
  AccessTokenMissingError,
  RefreshAccessTokenFailedError,
  VercelAppTokenError,
} from './auth-errors';
export {
  exchangeVercelOidcToken,
  type ExchangeVercelOidcTokenOptions,
} from './exchange-vercel-oidc-token';
export type { GetVercelTokenOptions };
export {
  createVercelAppAuthHeaders,
  createVercelAppTokenProvider,
  type VercelAppTokenProviderOptions,
} from './create-vercel-app-token-provider';
export { oidcTokenFromFile } from './oidc-token-from-file';

export async function getVercelToken(
  options?: GetVercelTokenOptions
): Promise<string> {
  const { getVercelToken: loadVercelToken } = await import('./token-util.js');
  return loadVercelToken(options);
}
