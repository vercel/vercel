import * as path from 'path';
import * as fs from 'fs';
import { execVercelCli, VercelCliError } from '@vercel/cli-exec';
import {
  getGlobalPathConfig,
  tryReadAuthConfig,
  writeAuthConfig,
  type AuthConfig,
} from '@vercel/cli-config';
import { VercelOidcTokenError } from './token-error';
import { findRootDir, getUserDataDir } from './token-io';
import {
  refreshTokenRequest,
  processTokenResponse,
  OAuthTokenError,
} from './oauth';
import {
  AccessTokenMissingError,
  RefreshAccessTokenFailedError,
} from './auth-errors';

export interface GetVercelTokenOptions {
  /**
   * Optional time buffer in milliseconds before token expiry to consider it expired.
   * When provided, the token will be refreshed if it expires within this buffer time.
   * @default 0
   */
  expirationBufferMs?: number;
}

// In-flight OAuth refreshes, keyed by the auth config directory.
const inFlightTokenRefreshes = new Map<string, Promise<string>>();

export async function getVercelToken(
  options?: GetVercelTokenOptions
): Promise<string> {
  const configDir = getGlobalPathConfig();
  const authConfig = tryReadAuthConfig(configDir);

  if (!authConfig || (!authConfig.token && !authConfig.refreshToken)) {
    throw new AccessTokenMissingError();
  }

  if (isValidAccessToken(authConfig, options?.expirationBufferMs)) {
    return authConfig.token!;
  }

  if (!authConfig.refreshToken) {
    // No refresh token available. Another process may have saved a fresh login
    // in the meantime. Otherwise leave `auth.json` untouched and throw.
    const rotatedToken = getRotatedAccessToken(
      configDir,
      authConfig,
      options?.expirationBufferMs
    );
    if (rotatedToken) return rotatedToken;
    throw new RefreshAccessTokenFailedError('No refresh token available');
  }

  // Single-flight at the token-acquisition level: the OAuth refresh token
  // rotates, so concurrent refreshes (whatever the caller's project/team or
  // buffer) must share one request instead of double-spending it.
  const inFlight = inFlightTokenRefreshes.get(configDir);
  if (inFlight) {
    await inFlight;
    // Re-read the login the leader saved and validate it against this
    // caller's own expiration buffer.
    const latest = tryReadAuthConfig(configDir);
    if (latest && isValidAccessToken(latest, options?.expirationBufferMs)) {
      return latest.token!;
    }
    return getVercelToken(options);
  }

  const refresh = refreshAccessToken(
    configDir,
    authConfig,
    options?.expirationBufferMs
  ).finally(() => {
    inFlightTokenRefreshes.delete(configDir);
  });
  inFlightTokenRefreshes.set(configDir, refresh);
  return refresh;
}

async function refreshAccessToken(
  configDir: string,
  authConfig: AuthConfig,
  expirationBufferMs?: number
): Promise<string> {
  try {
    const tokenResponse = await refreshTokenRequest({
      refresh_token: authConfig.refreshToken!,
    });

    const [tokensError, tokens] = await processTokenResponse(tokenResponse);

    if (tokensError || !tokens) {
      throw new RefreshAccessTokenFailedError(tokensError);
    }

    // Update auth config with new tokens. A refresh response can omit
    // `refresh_token` (RFC 6749, section 6). Keep the stored refresh token in
    // that case, as the CLI does, because `writeAuthConfig` replaces the file.
    const updatedConfig: AuthConfig = {
      token: tokens.access_token,
      expiresAt: Math.floor(Date.now() / 1000) + tokens.expires_in,
      refreshToken: tokens.refresh_token || authConfig.refreshToken,
    };

    writeAuthConfig(configDir, updatedConfig);
    // Token is guaranteed to be defined since we just set it from tokens.access_token
    return updatedConfig.token!;
  } catch (error) {
    // The refresh failed. If another process saved a fresh login in the
    // meantime (the refresh token rotated), use it.
    const rotatedToken = getRotatedAccessToken(
      configDir,
      authConfig,
      expirationBufferMs
    );
    if (rotatedToken) return rotatedToken;

    // A definitive `invalid_grant` means the refresh token is revoked or
    // expired, so the login can never recover: clear it so the next call
    // reports a missing login (re-login hint) instead of failing forever.
    // Transient failures (network errors, 5xx, ...) keep the login.
    const cause = (error as { cause?: unknown } | undefined)?.cause;
    if (cause instanceof OAuthTokenError && cause.code === 'invalid_grant') {
      writeAuthConfig(configDir, {});
    }

    if (
      error instanceof AccessTokenMissingError ||
      error instanceof RefreshAccessTokenFailedError
    ) {
      throw error;
    }
    throw new RefreshAccessTokenFailedError(error);
  }
}

/**
 * Re-reads `auth.json` and returns its access token if it differs from the
 * login we started with and is still valid, which means another caller or
 * process has already refreshed the login.
 */
function getRotatedAccessToken(
  configDir: string,
  previous: AuthConfig,
  expirationBufferMs?: number
): string | undefined {
  const latest = tryReadAuthConfig(configDir);
  if (
    latest &&
    (latest.token !== previous.token ||
      latest.refreshToken !== previous.refreshToken) &&
    isValidAccessToken(latest, expirationBufferMs)
  ) {
    return latest.token;
  }
  return undefined;
}

function isValidAccessToken(
  authConfig: AuthConfig,
  expirationBufferMs = 0
): boolean {
  if (!authConfig.token) return false;

  // When `--token` is passed to a command, `expiresAt` will be missing.
  // We assume the token is valid in this case and handle errors further down.
  if (typeof authConfig.expiresAt !== 'number') return true;

  const nowInSeconds = Math.floor(Date.now() / 1000);
  const bufferInSeconds = expirationBufferMs / 1000;
  return authConfig.expiresAt >= nowInSeconds + bufferInSeconds;
}

interface VercelTokenResponse {
  token: string;
}

/**
 * Project and team IDs and slugs, such as `prj_abc`, `team_abc`, or `my-app`.
 * They come from `.vercel/project.json`, which can arrive with a cloned
 * repository, and are passed to the CLI as arguments. Anything else, such as
 * `--api=https://example.com`, would be read by the CLI as an option.
 */
const CLI_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function assertCliId(value: string, kind: 'project' | 'team'): void {
  if (!CLI_ID_PATTERN.test(value)) {
    throw new VercelOidcTokenError(
      `Failed to refresh OIDC token: ${JSON.stringify(value)} is not a valid ${kind} ID or name. Try re-linking your project with \`vc link\``
    );
  }
}

export async function getVercelOidcTokenFromCli(
  projectId: string,
  teamId?: string
): Promise<VercelTokenResponse> {
  assertCliId(projectId, 'project');
  if (teamId) {
    assertCliId(teamId, 'team');
  }

  const args = ['project', 'token', projectId, '--format=json'];

  if (teamId) {
    args.push('--scope', teamId);
  }

  try {
    // A project-local CLI comes from the checkout, so it is not trusted here.
    const { stdout } = await execVercelCli(args, { localBin: false });
    let parsedOutput: unknown;

    if (typeof stdout !== 'string') {
      throw new VercelOidcTokenError(
        'Failed to refresh OIDC token: `vercel project token` did not return stdout'
      );
    }

    try {
      parsedOutput = JSON.parse(stdout);
    } catch {
      throw new VercelOidcTokenError(
        'Failed to refresh OIDC token: `vercel project token` returned invalid JSON: ' +
          stdout
      );
    }

    assertVercelOidcTokenResponse(parsedOutput);
    return parsedOutput;
  } catch (error) {
    if (error instanceof VercelOidcTokenError) {
      throw error;
    }

    let message = error instanceof Error ? error.message : '';
    const stderr =
      error instanceof VercelCliError ? error.stderr?.trim() : undefined;

    if (stderr && !message.includes(stderr)) {
      message = `${message}\n${stderr}`.trim();
    }

    throw new VercelOidcTokenError(
      message
        ? `Failed to refresh OIDC token with the Vercel CLI: ${message}`
        : 'Failed to refresh OIDC token with the Vercel CLI'
    );
  }
}

export async function getVercelOidcToken(
  authToken: string,
  projectId: string,
  teamId?: string
): Promise<VercelTokenResponse | null> {
  const url = `https://api.vercel.com/v1/projects/${projectId}/token?source=vercel-oidc-refresh${teamId ? `&teamId=${teamId}` : ''}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${authToken}`,
    },
  });
  if (!res.ok) {
    throw new VercelOidcTokenError(
      `Failed to refresh OIDC token: ${res.statusText}`
    );
  }
  const tokenRes = await res.json();
  assertVercelOidcTokenResponse(tokenRes);
  return tokenRes;
}

export function assertVercelOidcTokenResponse(
  res: unknown
): asserts res is VercelTokenResponse {
  if (!res || typeof res !== 'object') {
    throw new TypeError('Vercel OIDC token is malformed. Expected an object.');
  }
  if (!('token' in res) || typeof res.token !== 'string') {
    throw new TypeError(
      'Vercel OIDC token is malformed. Expected a string-valued token property.'
    );
  }
}

export function findProjectInfo(): { projectId: string; teamId: string } {
  const dir = findRootDir();
  if (!dir) {
    throw new VercelOidcTokenError(
      'Unable to find project root directory. Have you linked your project with `vc link?`'
    );
  }
  const prjPath = path.join(dir, '.vercel', 'project.json');
  if (!fs.existsSync(prjPath)) {
    throw new VercelOidcTokenError(
      'project.json not found, have you linked your project with `vc link?`'
    );
  }
  const prj = JSON.parse(fs.readFileSync(prjPath, 'utf8'));
  if (typeof prj.projectId !== 'string' && typeof prj.orgId !== 'string') {
    throw new TypeError(
      'Expected a string-valued projectId property. Try running `vc link` to re-link your project.'
    );
  }
  return { projectId: prj.projectId, teamId: prj.orgId };
}

function getTokenCachePath(dir: string, projectId: string): string {
  assertCliId(projectId, 'project');
  return path.join(dir, 'com.vercel.token', `${projectId}.json`);
}

export function saveToken(token: VercelTokenResponse, projectId: string): void {
  const dir = getUserDataDir();
  if (!dir) {
    throw new VercelOidcTokenError(
      'Unable to find user data directory. Please reach out to Vercel support.'
    );
  }
  const tokenPath = getTokenCachePath(dir, projectId);
  const tokenJson = JSON.stringify(token);
  fs.mkdirSync(path.dirname(tokenPath), { mode: 0o770, recursive: true }); // read/write/exec perms for owner/group only, x required for dir ops
  fs.writeFileSync(tokenPath, tokenJson);
  fs.chmodSync(tokenPath, 0o660); // read/write perms for owner only
  return;
}

export function loadToken(projectId: string): VercelTokenResponse | null {
  const dir = getUserDataDir();
  if (!dir) {
    throw new VercelOidcTokenError(
      'Unable to find user data directory. Please reach out to Vercel support.'
    );
  }
  const tokenPath = getTokenCachePath(dir, projectId);
  if (!fs.existsSync(tokenPath)) {
    return null;
  }
  const token = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
  assertVercelOidcTokenResponse(token);
  return token;
}

interface TokenPayload {
  sub: string;
  name: string;
  exp: number;
}

export function getTokenPayload(token: string): TokenPayload {
  const tokenParts = token.split('.');
  if (tokenParts.length !== 3) {
    throw new VercelOidcTokenError('Invalid token.');
  }

  const base64 = tokenParts[1].replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64.padEnd(
    base64.length + ((4 - (base64.length % 4)) % 4),
    '='
  );
  return JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
}

export function isExpired(token: TokenPayload, bufferMs = 0): boolean {
  return token.exp * 1000 < Date.now() + bufferMs;
}
