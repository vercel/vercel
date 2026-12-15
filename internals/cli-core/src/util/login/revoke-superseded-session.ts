import type { AuthConfig } from '@vercel-internals/types';
import { errorToString } from '@vercel/error-utils';
import type Client from '../client';
import {
  getSavedLoginLockPath,
  readLegacyAuthConfigs,
  readSavedLoginToReplace,
  usesServerAskedDpopLogin,
} from '../config/files';
import { deleteDpopKey, isSameDpopKey } from '../dpop';
import { revokeLegacyLogins } from './revoke-legacy-auth';
import { withLoginRefreshLock } from './refresh-lock';
import { revocationRequest } from '../oauth';
import output from '../../output-manager';

const REVOKE_TIMEOUT_MS = 5_000;

/**
 * Returns whether `authConfig` represents an OAuth CLI session that can be
 * revoked via RFC 7009 when superseded by a new login or SAML step-up.
 * Classic tokens and explicit `--token` / `VERCEL_TOKEN` credentials return false.
 */
export function isRevocableOAuthSession(
  authConfig: AuthConfig | undefined
): boolean {
  if (!authConfig) {
    return false;
  }
  if (authConfig.tokenSource === 'flag' || authConfig.tokenSource === 'env') {
    return false;
  }
  return Boolean(
    authConfig.refreshToken ||
      authConfig.expiresAt !== undefined ||
      authConfig.dpop
  );
}

/**
 * Returns the token string to send to RFC 7009 revocation for a superseded
 * session, or `undefined` when nothing should be revoked.
 *
 * Prefers the refresh token over the access token so revocation still cascades
 * to the whole session if the access token already expired and was TTL-deleted.
 */
export function getSupersededTokenToRevoke(
  previous: AuthConfig | undefined,
  current: AuthConfig
): string | undefined {
  if (!isRevocableOAuthSession(previous)) {
    return undefined;
  }
  // A DPoP login is saved apart from the login in auth.json, and never
  // replaces it.
  if (current.dpop && !previous?.dpop) {
    return undefined;
  }
  const candidate = previous?.refreshToken || previous?.token;
  if (!candidate) {
    return undefined;
  }
  if (
    candidate === current.token ||
    (current.refreshToken && candidate === current.refreshToken)
  ) {
    return undefined;
  }
  return candidate;
}

/**
 * Saves the login of `client`. A normal login that replaces a DPoP login
 * that the server asked for also overwrites the login kept in auth.json.
 * That login is revoked, or its session stays live with no file that holds
 * it. It is revoked only after the new login is saved: a save that fails
 * leaves it valid for the tools that read auth.json.
 */
export async function saveLoginOverLegacyLogin(client: Client): Promise<void> {
  const { dpop, skipWrite } = client.authConfig;
  const overwritten =
    !dpop && !skipWrite && usesServerAskedDpopLogin(client.config)
      ? readLegacyAuthConfigs()
      : [];
  client.persistAuthConfig();
  await revokeLegacyLogins(client, overwritten);
}

/**
 * Persists the client's updated auth config under the login lock and returns
 * the superseded session's token to revoke (if any), without waiting on network
 * revocation.
 *
 * Persisting before revoking guarantees that another running CLI process can
 * immediately reload the new saved login if its in-flight request gets 401/403.
 */
export async function persistReplacingSavedSession(
  client: Client,
  startupAuth: AuthConfig | undefined
): Promise<string | undefined> {
  const newAuth = client.authConfig;
  let superseded: AuthConfig | undefined;

  if (newAuth.skipWrite) {
    client.persistAuthConfig();
    superseded = startupAuth;
  } else {
    const lockPath = getSavedLoginLockPath(newAuth);
    superseded = await withLoginRefreshLock(lockPath, async () => {
      const saved = readSavedLoginToReplace(newAuth, client.config);
      await saveLoginOverLegacyLogin(client);
      if (saved.status === 'found') {
        // This run did not start with the DPoP login that it replaces, so
        // nothing else deletes the key of that login.
        const replacedKey = saved.authConfig.dpop?.key;
        if (
          replacedKey &&
          !startupAuth?.dpop &&
          !isSameDpopKey(replacedKey, newAuth.dpop?.key)
        ) {
          deleteDpopKey(replacedKey);
        }
        return saved.authConfig;
      }
      // If disk was unreadable, fall back to the session loaded at startup.
      // If disk was missing, another process already logged out.
      return saved.status === 'unreadable' ? startupAuth : undefined;
    });
  }

  return getSupersededTokenToRevoke(superseded, newAuth);
}

/**
 * Best-effort RFC 7009 revocation of a superseded OAuth token. Never throws.
 */
export async function revokeSupersededToken(
  tokenToRevoke: string | undefined
): Promise<void> {
  if (!tokenToRevoke) {
    return;
  }

  try {
    const response = await revocationRequest({
      token: tokenToRevoke,
      signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
    });
    if (!response.ok) {
      output.debug(
        `Failed to revoke superseded CLI session (HTTP ${response.status}).`
      );
    }
  } catch (err: unknown) {
    output.debug(
      `Failed to revoke superseded CLI session: ${errorToString(err)}`
    );
  }
}

/**
 * Persists the client's updated auth config under the login lock and then
 * revokes the superseded session best-effort after releasing the lock.
 */
export async function persistAndRevokeSupersededSession(
  client: Client,
  startupAuth: AuthConfig | undefined
): Promise<void> {
  const tokenToRevoke = await persistReplacingSavedSession(client, startupAuth);
  await revokeSupersededToken(tokenToRevoke);
}
