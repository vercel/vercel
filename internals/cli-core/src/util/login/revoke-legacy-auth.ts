import type { AuthConfig } from '@vercel-internals/types';
import { errorToString } from '@vercel/error-utils';
import type Client from '../client';
import { isInteractiveHumanRun } from '../agent/is-interactive-human-run';
import {
  clearLegacyAuthConfig,
  getAuthConfigFilePath,
  readLegacyAuthConfigs,
} from '../config/files';
import { withLoginRefreshLock } from './refresh-lock';
import fetch from '../fetch';
import getUser from '../get-user';
import { introspectTokenUserId } from '../introspect-token';
import { quoteArg } from '../flags/quote-arg';
import { parseArguments } from '../get-args';
import { revocationRequest } from '../oauth';
import cmd from '../output/cmd';
import { packageName } from '../pkg-name';
import ua from '../ua';
import output from '../../output-manager';

const REVOKE_TIMEOUT_MS = 5_000;
const INERT_WINDOWS_PATH = /^[A-Za-z0-9_./\\@:+,-][A-Za-z0-9_./\\@:+=,~-]*$/;
const UNSAFE_WINDOWS_DOUBLE_QUOTED = /["%!$`\r\n\0]/;

function quoteGlobalConfigPath(
  value: string,
  platform: NodeJS.Platform
): string {
  if (platform !== 'win32') {
    return quoteArg(value);
  }
  if (INERT_WINDOWS_PATH.test(value)) {
    return value;
  }
  if (!UNSAFE_WINDOWS_DOUBLE_QUOTED.test(value)) {
    return `"${value.replace(/(\\+)$/, '$1$1')}"`;
  }
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Formats the shell command to log out of the legacy `auth.json` session,
 * preserving `--global-config` / `-Q` when passed. `__VERCEL_FF_DPOP=0` makes
 * the command use that login on every machine: without the variable, a run
 * can use a DPoP login that the server asked for.
 */
export function formatLegacyLogoutCommand(
  client: Client,
  platform: NodeJS.Platform = process.platform
): string {
  const parsedGlobalConfig = (() => {
    try {
      return parseArguments(
        client.argv.slice(2),
        { '--global-config': String, '-Q': '--global-config' },
        { permissive: true, warnDeprecated: false }
      ).flags['--global-config'];
    } catch {
      return undefined;
    }
  })();
  const globalConfigArg =
    typeof parsedGlobalConfig === 'string' && parsedGlobalConfig.length > 0
      ? ` --global-config ${quoteGlobalConfigPath(parsedGlobalConfig, platform)}`
      : '';
  if (platform === 'win32') {
    return `$env:__VERCEL_FF_DPOP='0'; ${packageName} logout${globalConfigArg}`;
  }
  return `__VERCEL_FF_DPOP=0 ${packageName} logout${globalConfigArg}`;
}

async function revokeLegacyToken(
  client: Client,
  legacyAuth: AuthConfig
): Promise<boolean> {
  const signal = AbortSignal.timeout(REVOKE_TIMEOUT_MS);

  try {
    if ('refreshToken' in legacyAuth && legacyAuth.refreshToken) {
      // Send the refresh token so revocation still cascades to the whole
      // session even if the access token already expired and was TTL-deleted.
      const response = await revocationRequest({
        token: legacyAuth.refreshToken,
        signal,
      });
      if (!response.ok) {
        output.debug(
          `Legacy auth.json OAuth revocation returned HTTP ${response.status}.`
        );
        return false;
      }
      return true;
    }

    if (!legacyAuth.token) {
      return true;
    }

    const url = new URL('/v3/user/tokens/current', client.apiUrl);
    const response = await fetch(url, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${legacyAuth.token}`,
        'user-agent': ua,
      },
      signal,
    });
    if (response.ok || response.status === 401 || response.status === 403) {
      return true;
    }
    output.debug(
      `Legacy auth.json token deletion returned HTTP ${response.status}.`
    );
    return false;
  } catch (err: unknown) {
    output.debug(`Legacy auth.json revocation failed: ${errorToString(err)}`);
    return false;
  }
}

/**
 * Revokes and removes each login in `auth.json` and the legacy keyring entry.
 * A login that can't be revoked is removed too, so no run uses it after a
 * logout. Returns `false` when a login was not revoked.
 */
export async function logoutLegacyAuth(client: Client): Promise<boolean> {
  return withLoginRefreshLock(`${getAuthConfigFilePath()}.lock`, async () => {
    let revoked = true;
    for (const legacyAuth of readLegacyAuthConfigs()) {
      if (!(await revokeLegacyToken(client, legacyAuth))) {
        revoked = false;
      }
    }
    clearLegacyAuthConfig();
    return revoked;
  });
}

/**
 * Revokes logins that a new login already replaced in `auth.json`. Never
 * throws: a login that can't be revoked expires on its own.
 */
export async function revokeLegacyLogins(
  client: Client,
  legacyLogins: AuthConfig[]
): Promise<void> {
  for (const legacyAuth of legacyLogins) {
    await revokeLegacyToken(client, legacyAuth);
  }
}

function legacyLoginHeading(configs: AuthConfig[]): string {
  const username = configs.find(c => c.cachedUser?.username)?.cachedUser
    ?.username;
  return username
    ? `The login for ${username} in auth.json isn't tied to this device.`
    : "The login in auth.json isn't tied to this device.";
}

/**
 * After a standalone hardware-backed DPoP login, checks whether a legacy login
 * is still active in `auth.json` or the legacy OS keyring entry. In an
 * interactive human terminal, explains what stops working and offers to revoke
 * and remove it (default No). Otherwise prints a warning with the manual logout
 * command without prompting or touching `auth.json`.
 */
export async function offerToRevokeLegacyAuth(client: Client): Promise<void> {
  if (client.authConfig.skipWrite) {
    return;
  }

  const initialConfigs = readLegacyAuthConfigs();
  if (initialConfigs.length === 0) {
    return;
  }

  const manualLogoutCmd = cmd(formatLegacyLogoutCommand(client));
  const heading = legacyLoginHeading(initialConfigs);

  if (!isInteractiveHumanRun(client, 'login')) {
    output.warning(
      `${heading}\n  Revoke it if older CLIs don't need it:\n    ${manualLogoutCmd}`
    );
    return;
  }

  output.warning(
    `${heading}\n  Revoking it logs out:\n    older Vercel CLIs\n    ${packageName} commands without the DPoP flag\n    tools that read auth.json (sandbox, @vercel/oidc)`
  );

  let shouldRevoke = false;
  try {
    shouldRevoke = await client.input.confirm(
      'Revoke the login in auth.json?',
      false
    );
  } catch {
    output.note('Canceled. Left auth.json unchanged.');
    return;
  }

  if (!shouldRevoke) {
    output.note(
      `Kept the login in auth.json. To revoke it later:\n    ${manualLogoutCmd}`
    );
    return;
  }

  // Lock auth.json across re-read -> revoke -> clear so another non-DPoP
  // process cannot refresh auth.json while revocation is in flight and have its
  // new token deleted unrevoked. Use `getAuthConfigFilePath()` explicitly
  // because `__VERCEL_FF_DPOP=1` is active in this process.
  await withLoginRefreshLock(`${getAuthConfigFilePath()}.lock`, async () => {
    const currentConfigs = readLegacyAuthConfigs();
    if (currentConfigs.length === 0) {
      output.note('No login left in auth.json.');
      return;
    }

    for (const legacyAuth of currentConfigs) {
      const revoked = await revokeLegacyToken(client, legacyAuth);
      if (!revoked) {
        output.warning(
          `Couldn't revoke the login on Vercel. Left auth.json unchanged.\n  Run this to try again:\n    ${manualLogoutCmd}`
        );
        return;
      }
    }
    output.success('Revoked the login on Vercel.');

    try {
      clearLegacyAuthConfig();
      output.success('Removed auth.json.');
    } catch (err: unknown) {
      output.debug(`Couldn't clear auth.json: ${errorToString(err)}`);
      output.warning(
        `Couldn't remove auth.json.\n  Run this to clean it up:\n    ${manualLogoutCmd}`
      );
    }
  });
}

/**
 * The login in auth.json stays next to a DPoP login that the server asked
 * for only when both are logins of one user. Else the CLI and the tools that
 * read auth.json would use different accounts. A login that isn't saved
 * leaves the saved logins as they are.
 */
export async function keepLegacyLoginOfSameUserOnly(
  client: Client
): Promise<void> {
  if (client.authConfig.skipWrite) {
    return;
  }
  const legacyLogins = readLegacyAuthConfigs();
  if (legacyLogins.length === 0) {
    return;
  }
  try {
    const { id } = await getUser(client);
    const users = await Promise.all(
      legacyLogins.map(
        async ({ userId, token }) =>
          userId ??
          (token
            ? await introspectTokenUserId(client.apiUrl, token)
            : undefined)
      )
    );
    if (users.every(user => user === id)) {
      return;
    }
  } catch (err: unknown) {
    output.debug(
      `Could not read the user of the new login: ${errorToString(err)}`
    );
  }
  await logoutLegacyAuth(client);
}
