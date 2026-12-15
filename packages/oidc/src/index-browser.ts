import { VercelAppTokenError } from './auth-errors';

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
export {
  createVercelAppAuthHeaders,
  createVercelAppTokenProvider,
  type VercelAppTokenProviderOptions,
} from './create-vercel-app-token-provider';

export async function getVercelOidcToken(): Promise<string> {
  return '';
}

export function getVercelOidcTokenSync(): string {
  return '';
}

export async function getVercelToken(): Promise<string> {
  throw new Error('getVercelToken is not supported in browser environments');
}

/**
 * Fails only when the token is read, so a provider created at module scope
 * does not break a bundle that is shared with the browser.
 */
export function oidcTokenFromFile(_filePath: string): () => Promise<string> {
  return async () => {
    throw new VercelAppTokenError(
      'oidcTokenFromFile is not supported in browser environments'
    );
  };
}
