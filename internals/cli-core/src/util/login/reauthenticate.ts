import readline from 'node:readline';
import chalk, { bold } from 'chalk';
import * as open from 'open';
import { KNOWN_AGENTS } from '@vercel/detect-agent';
import type { Team } from '@vercel-internals/types';
import type { LoginResult, SAMLError } from './types';
import type Client from '../client';
import { isSAMLError } from '../client';
import output from '../../output-manager';
import { performDeviceCodeFlow } from '../../commands/login/future';
import { usesServerAskedDpopLogin } from '../config/files';
import { usePlainSignInWait } from './welcome';
import { isAPIError } from '../errors-ts';
import { printError } from '../error';
import sleep from '../sleep';
import { teamCache } from '../teams/get-team-by-id-or-slug';
import { DpopKeyUnavailableError, DpopRefreshError } from '../dpop';
import { LoginRefreshError } from './refresh-error';
import { wantsMachineReadableOutput } from '../output-format';
import { keepLegacyLoginOfSameUserOnly } from './revoke-legacy-auth';
import {
  persistReplacingSavedSession,
  revokeSupersededToken,
} from './revoke-superseded-session';

const DEFAULT_POLL_INTERVAL_MS = 2000;
const MAX_POLL_INTERVAL_MS = 15_000;
/** Upper bound on polling time so a slow local clock cannot poll past the 10-minute server TTL. */
const MAX_SESSION_REQUEST_TTL_MS = 10 * 60 * 1000 + 30_000;

const TRUSTED_SSO_HOSTS = new Set(['vercel.com', 'www.vercel.com']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

interface SsoSessionRequestResponse {
  url: string;
  expiresAt: number;
}

export interface ReauthenticateOptions {
  pollIntervalMs?: number;
}

function isLoopbackUrl(rawUrl: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(rawUrl).hostname);
  } catch {
    return false;
  }
}

export function isAllowedBrowserUrl(rawUrl: string, apiUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.pathname.startsWith('/sso/session-requests/')) {
      return false;
    }
    if (
      parsed.protocol === 'https:' &&
      TRUSTED_SSO_HOSTS.has(parsed.hostname)
    ) {
      return true;
    }
    return (
      isLoopbackUrl(apiUrl) &&
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      LOOPBACK_HOSTS.has(parsed.hostname)
    );
  } catch {
    return false;
  }
}

function clearTeamCaches(
  client: Client,
  keys: 'all' | Array<string | null | undefined>
): void {
  client.teams = undefined;
  client.teamsPromise = undefined;
  if (keys === 'all') {
    teamCache.clear();
    return;
  }
  for (const key of keys) {
    if (key) {
      teamCache.delete(key);
    }
  }
}

async function authorizeTeamWithSessionRequest(
  client: Client,
  teamId: string,
  scope: string,
  options?: ReauthenticateOptions
): Promise<LoginResult | 'fallback'> {
  let sessionRequest: SsoSessionRequestResponse;
  try {
    sessionRequest = await client.fetch<SsoSessionRequestResponse>(
      '/auth/sso/session-requests',
      {
        method: 'POST',
        body: { teamId },
        useCurrentTeam: false,
        skipSamlReauth: true,
        retry: { retries: 0 },
      }
    );
  } catch (err: unknown) {
    // Fall back to device login when the token cannot create a session request
    // (403) or when the endpoint does not recognize the membership or route (404).
    if (isAPIError(err) && (err.status === 403 || err.status === 404)) {
      output.debug(
        `SSO session request returned ${err.status}; falling back to device login.`
      );
      return 'fallback';
    }
    printError(err);
    return 1;
  }

  if (
    typeof sessionRequest?.url !== 'string' ||
    !isAllowedBrowserUrl(sessionRequest.url, client.apiUrl) ||
    typeof sessionRequest?.expiresAt !== 'number' ||
    !Number.isFinite(sessionRequest.expiresAt)
  ) {
    printError(new Error('Received an invalid SSO session request response.'));
    return 1;
  }

  const deadline = Math.min(
    sessionRequest.expiresAt,
    Date.now() + MAX_SESSION_REQUEST_TTL_MS
  );
  if (Date.now() >= deadline) {
    printError(
      new Error('Timed out waiting for authentication. Please try again.')
    );
    return 1;
  }

  const displayUrl = sessionRequest.url.replace(/^https?:\/\//, '');
  output.log(
    `\n  Visit ${bold(
      output.link(displayUrl, sessionRequest.url, {
        color: false,
        fallback: () => sessionRequest.url,
      })
    )} to authorize ${bold(scope)} scope.\n`
  );

  // Open the browser automatically unless CI is set (excluding Cursor).
  const isCursorAgent =
    client.agentName === KNOWN_AGENTS.CURSOR ||
    client.agentName === KNOWN_AGENTS.CURSOR_CLI;
  const shouldSkipBrowser = process.env.CI && !isCursorAgent;

  if (!shouldSkipBrowser) {
    try {
      const browserProcess = await open.default(sessionRequest.url);
      browserProcess.on('error', (err: Error) => {
        output.debug(`Failed to open browser: ${err}`);
      });
    } catch (err) {
      output.debug(`Failed to open browser: ${err}`);
      if (client.isAgent && client.nonInteractive) {
        output.log(
          `\n${chalk.yellow('⚠')} ${bold('Browser could not be opened automatically.')}\n`
        );
        output.log(
          `Please ask the user to manually visit the URL above and complete the authentication process.\n`
        );
      }
    }
  }

  let rl: readline.Interface | undefined;
  const baseIntervalMs = options?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  let intervalMs = baseIntervalMs;

  try {
    // Keep readline output unset so keypresses never write to stdout.
    rl = readline
      .createInterface({
        input: process.stdin,
        output: undefined,
        terminal: Boolean(process.stdin.isTTY),
      })
      .on('SIGINT', () => {
        output.stopSpinner();
        rl?.close();
        process.exit(130);
      });

    if (usePlainSignInWait() && !output.spinnersHidden) {
      output.log('Waiting for authentication...');
    } else {
      output.spinner('Waiting for authentication...');
    }

    while (Date.now() < deadline) {
      const remainingMs = Math.max(0, deadline - Date.now());
      await sleep(Math.min(intervalMs, remainingMs));

      try {
        const team = await client.fetch<Team>(
          `/teams/${encodeURIComponent(teamId)}`,
          {
            useCurrentTeam: false,
            teamOptional: true,
            skipSamlReauth: true,
            retry: { retries: 0 },
          }
        );

        if (team?.limited) {
          intervalMs = baseIntervalMs;
          continue;
        }

        clearTeamCaches(client, [teamId, scope, team?.id, team?.slug]);
        return { token: client.authConfig.token ?? '', email: '' };
      } catch (err: unknown) {
        if (isAPIError(err)) {
          if (err.status === 403 && isSAMLError(err)) {
            intervalMs = baseIntervalMs;
            continue;
          }
          // Token validation runs before MFA checks, so `mfa_enforced` means
          // the SAML grant is now active and only MFA remains.
          if (err.status === 403 && err.code === 'mfa_enforced') {
            clearTeamCaches(client, [teamId, scope]);
            return { token: client.authConfig.token ?? '', email: '' };
          }
          if (err.status === 429) {
            intervalMs =
              typeof err.retryAfterMs === 'number' && err.retryAfterMs > 0
                ? Math.min(err.retryAfterMs, MAX_POLL_INTERVAL_MS)
                : Math.min(
                    intervalMs * 2 || baseIntervalMs,
                    MAX_POLL_INTERVAL_MS
                  );
            continue;
          }
          if (err.status >= 500) {
            intervalMs = Math.min(
              intervalMs * 2 || baseIntervalMs,
              MAX_POLL_INTERVAL_MS
            );
            continue;
          }
          printError(err);
          return 1;
        }

        if (
          err instanceof DpopKeyUnavailableError ||
          err instanceof DpopRefreshError ||
          err instanceof LoginRefreshError ||
          (err instanceof Error && err.name === 'AbortError')
        ) {
          printError(err);
          return 1;
        }

        output.debug(`Transient error while polling SAML status: ${err}`);
        intervalMs = Math.min(
          intervalMs * 2 || baseIntervalMs,
          MAX_POLL_INTERVAL_MS
        );
      }
    }

    printError(
      new Error('Timed out waiting for authentication. Please try again.')
    );
    return 1;
  } finally {
    output.stopSpinner();
    rl?.close();
  }
}

export default async function reauthenticate(
  client: Client,
  error: Pick<SAMLError, 'enforced' | 'scope' | 'teamId'>,
  options?: ReauthenticateOptions
): Promise<LoginResult> {
  // Re-authentication opens a browser when possible, prints the verification
  // URL, and polls for approval. Do not replace an explicit caller token.
  const { tokenSource } = client.authConfig;
  const reauthAction = error.enforced
    ? 'SAML re-authentication is required'
    : 'Re-authentication is required';

  if (tokenSource === 'flag') {
    throw new Error(
      `${reauthAction} for ${bold(error.scope)} scope, but the token provided via \`--token\` does not have access. ` +
        `Provide a token that is authorized for that scope.`
    );
  }

  if (tokenSource === 'env') {
    throw new Error(
      `${reauthAction} for ${bold(error.scope)} scope, but the token provided via the VERCEL_TOKEN environment variable does not have access. ` +
        `Set VERCEL_TOKEN to a token that is authorized for that scope.`
    );
  }

  const separatorIndex = client.argv.indexOf('--');
  const argvBeforeSeparator =
    separatorIndex === -1 ? client.argv : client.argv.slice(0, separatorIndex);
  const wantsJson =
    Boolean(client.jsonMode) ||
    wantsMachineReadableOutput(undefined, argvBeforeSeparator);

  if ((!client.stdin.isTTY && process.env.CI) || wantsJson) {
    throw new Error(
      `${reauthAction} for ${bold(error.scope)} scope, but the current environment is non-interactive so interactive authentication cannot be completed. ` +
        `Run \`vercel login\` in an interactive shell, or set VERCEL_TOKEN / pass \`--token\` with a token that is authorized for that scope.`
    );
  }

  if (error.teamId && error.enforced) {
    output.log(
      `You must re-authenticate with SAML to use ${bold(error.scope)} scope.`
    );
  } else {
    output.log(`You must re-authenticate to use ${bold(error.scope)} scope.`);
  }

  // Use additive SSO session requests for SAML-enforced teams on a saved login.
  // Authorizing this team keeps existing team grants on the same session.
  if (error.teamId && error.enforced && client.authConfig.token) {
    const additiveResult = await authorizeTeamWithSessionRequest(
      client,
      error.teamId,
      error.scope,
      options
    );
    if (additiveResult !== 'fallback') {
      if (typeof additiveResult !== 'number') {
        output.success(
          `Authentication complete for ${bold(error.scope)} scope.`
        );
      }
      return additiveResult;
    }
  }

  // Fall back to device login for non-enforced scopes, personal scope, or
  // tokens that cannot create an SSO session request.
  const tokens = await performDeviceCodeFlow(client, {
    teamId: error.teamId || undefined,
    // On a machine with the mark, the next run reads the DPoP login.
    ...(usesServerAskedDpopLogin(client.config) && { acceptDpopOffer: true }),
  });

  if (!tokens) {
    return 1;
  }

  const startupAuth = { ...client.authConfig };

  client.updateAuthConfig({
    token: tokens.access_token,
    userId: undefined,
    cachedUser: undefined,
    expiresAt: Math.floor(Date.now() / 1000) + tokens.expires_in,
    refreshToken: tokens.refresh_token,
    dpop: tokens.dpop,
  });

  clearTeamCaches(client, 'all');
  const tokenToRevoke = await persistReplacingSavedSession(client, startupAuth);
  if (tokens.dpop && usesServerAskedDpopLogin(client.config)) {
    await keepLegacyLoginOfSameUserOnly(client);
  }

  output.success(`Authentication complete for ${bold(error.scope)} scope.`);

  await revokeSupersededToken(tokenToRevoke);

  return { token: tokens.access_token, email: '' };
}
