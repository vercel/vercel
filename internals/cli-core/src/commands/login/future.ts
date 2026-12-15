import readline from 'node:readline';
import chalk from 'chalk';
import { errorToString } from '@vercel/error-utils';
import * as open from 'open';
import { eraseLines } from 'ansi-escapes';
import { KNOWN_AGENTS } from '@vercel/detect-agent';
import type { DpopPrivateKey } from '@vercel/cli-config';
import type Client from '../../util/client';
import { printError } from '../../util/error';
import getTeams from '../../util/teams/get-teams';
import getTeamByIdOrSlug from '../../util/teams/get-team-by-id-or-slug';
import { updateCurrentTeamAfterLogin } from '../../util/login/update-current-team-after-login';
import hp from '../../util/humanize-path';
import { getCommandName } from '../../util/pkg-name';
import {
  deviceAuthorizationRequest,
  processDeviceAuthorizationResponse,
  deviceAccessTokenRequest,
  processTokenResponse,
  refreshTokenRequest,
  isOAuthError,
} from '../../util/oauth';
import {
  createDpopKey,
  deleteDpopKey,
  DpopKeyUnavailableError,
  getDpopLoginMode,
  isDpopLoginEnabled,
} from '../../util/dpop';
import { removeDpopLogin, setDpopLoginMark } from '../../util/config/files';
import o from '../../output-manager';
import { LoginTelemetryClient } from '../../util/telemetry/commands/login';
import {
  startSignInWelcome,
  markSignInWelcomeSeen,
  usePlainSignInWait,
  canShowSignInWelcome,
  reserveSignInWelcome,
  canShowSignInIntroduction,
  markSignInIntroductionSeen,
} from '../../util/login/welcome';
import { createWelcomeThemeInput } from '../../util/login/welcome-theme';
import { getCachedUsername } from '../../util/get-user';
import { formatSignInReceipt } from '../../util/login/receipt';
import {
  keepLegacyLoginOfSameUserOnly,
  offerToRevokeLegacyAuth,
} from '../../util/login/revoke-legacy-auth';
import {
  persistReplacingSavedSession,
  revokeSupersededToken,
} from '../../util/login/revoke-superseded-session';

export interface DeviceCodeTokens {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  /** Set when the tokens are bound to `key` with DPoP. */
  dpop?: { key: DpopPrivateKey };
  /** The server asked for this DPoP login. Never saved with the login. */
  serverAsked?: boolean;
}

interface DeviceCodeFlowOptions {
  /** Presentation is opted into by first-login callers, not reauthentication. */
  welcomeShown?: () => void;
  welcomeReady?: (
    welcome: NonNullable<ReturnType<typeof startSignInWelcome>>,
    closeInput: () => Promise<void>
  ) => void;
  teamId?: string;
  refreshToken?: string;
  acrValues?: string;
  /**
   * Make a DPoP login when the server asks for one. Only for a caller that
   * saves the login with `saveDeviceCodeTokens`, which marks the machine.
   */
  acceptDpopOffer?: boolean;
  /**
   * A CLI version before 56.4.1 could persist the rotated access token after
   * step-up without persisting its matching refresh token. Recover those
   * sessions, along with authorizations that predate the `offline_access`
   * requirement, by starting a full device login.
   */
  fallbackToLoginOnStepUpFailure?: boolean;
  /**
   * When provided, the browser is sent to the signup page with this email
   * prefilled and `next` pointing at the device authorization page, so
   * creating the account and approving the CLI happens in one browser flow.
   */
  signupEmail?: string;
}

/**
 * Builds the signup URL that, once the account is created, redirects
 * back to the device authorization page for `verificationUriComplete`.
 */
export function getSignupVerificationUrl(
  verificationUriComplete: string,
  email: string
): string {
  const deviceUrl = new URL(verificationUriComplete);
  const signupUrl = new URL('/signup', deviceUrl.origin);
  signupUrl.searchParams.set('email', email);
  signupUrl.searchParams.set('autoSubmit', '1');
  signupUrl.searchParams.set(
    'next',
    `${deviceUrl.pathname}${deviceUrl.search}`
  );
  return signupUrl.toString();
}

/**
 * Core device code flow: initiates the device authorization request,
 * displays the verification URL, opens the browser, and polls for
 * the token. Returns the token set on success or `null` on failure.
 *
 * @param options.teamId - The ID of the team that the current token
 *   lacks access to. When provided, `&team_id={id}` is appended to the
 *   verification URL so the device flow page enforces authorization
 *   for that team (e.g., SAML) before completing the request.
 */
export async function performDeviceCodeFlow(
  client: Client,
  options?: DeviceCodeFlowOptions
): Promise<DeviceCodeTokens | null> {
  const dpopKey = getDpopKeyForLogin(client, options);
  const isNewKey = dpopKey !== client.authConfig.dpop?.key;
  let tokens: DeviceCodeTokens | null = null;
  try {
    tokens = await runDeviceCodeFlow(client, options, dpopKey);
    if (tokens?.serverAsked && !tokens.dpop) {
      // Only a login that gets bound keeps the flag.
      const { serverAsked: _, ...normal } = tokens;
      tokens =
        options?.acceptDpopOffer &&
        !options.refreshToken &&
        getDpopLoginMode() === 'auto'
          ? await bindLoginWithDpop(client, normal)
          : normal;
    }
    return tokens;
  } finally {
    // Delete a new key when no login ended up bound to it.
    if (dpopKey && isNewKey && !tokens) {
      deleteDpopKey(dpopKey);
    }
  }
}

const BIND_TIMEOUT_MS = 10_000;
const BIND_RETRY_DELAY_MS = 500;

/**
 * The server asked for a DPoP login: bind the new login to a new key, with a
 * refresh that carries a proof. The login stays a normal login when no key
 * can be made or sign, or when the server refuses the first request. After a
 * request with no answer, the server can have replaced the first tokens, so
 * the login then fails unless a later request succeeds.
 */
async function bindLoginWithDpop(
  client: Client,
  tokens: DeviceCodeTokens
): Promise<DeviceCodeTokens | null> {
  const refreshToken = tokens.refresh_token;
  if (!refreshToken) {
    return tokens;
  }
  let key: DpopPrivateKey;
  try {
    const telemetry = new LoginTelemetryClient({
      opts: { store: client.telemetryEventStore },
    });
    key = createDpopKey(storage => telemetry.trackDpopKey(storage), {
      quiet: true,
    });
  } catch (error) {
    o.debug(`Couldn't create a DPoP key: ${errorToString(error)}`);
    return tokens;
  }

  let unanswered = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      await wait(BIND_RETRY_DELAY_MS);
    }
    let response: Response;
    try {
      response = await refreshTokenRequest({
        refresh_token: refreshToken,
        dpopKey: key,
        signal: AbortSignal.timeout(BIND_TIMEOUT_MS),
      });
    } catch (error) {
      o.debug(`Couldn't bind the login with DPoP: ${errorToString(error)}`);
      // The key could not sign, so the request was not sent.
      if (error instanceof DpopKeyUnavailableError && !unanswered) {
        deleteDpopKey(key);
        return tokens;
      }
      unanswered = true;
      continue;
    }
    if (response.status >= 500) {
      o.debug(`The server answered the DPoP bind with ${response.status}.`);
      unanswered = true;
      continue;
    }
    if (!response.ok) {
      o.debug(`The server refused the DPoP bind with ${response.status}.`);
      if (unanswered) {
        break;
      }
      deleteDpopKey(key);
      return tokens;
    }
    let error: Error | null;
    let bound: Awaited<ReturnType<typeof processTokenResponse>>[1];
    try {
      [error, bound] = await processTokenResponse(response, { dpop: true });
    } catch (readError) {
      o.debug(
        `Couldn't read the DPoP bind answer: ${errorToString(readError)}`
      );
      unanswered = true;
      continue;
    }
    if (error || !bound) {
      o.debug(`The DPoP bind answer is not valid: ${errorToString(error)}`);
      break;
    }
    return {
      access_token: bound.access_token,
      expires_in: bound.expires_in,
      refresh_token: bound.refresh_token,
      dpop: { key },
      serverAsked: true,
    };
  }
  deleteDpopKey(key);
  printError(
    new Error(
      `Couldn't finish the login. Run ${getCommandName('login')} again.`
    )
  );
  return null;
}

async function runDeviceCodeFlow(
  client: Client,
  options: DeviceCodeFlowOptions | undefined,
  dpopKey: DpopPrivateKey | undefined
): Promise<DeviceCodeTokens | null> {
  const deviceAuthorizationResponse = await deviceAuthorizationRequest({
    refresh_token: options?.refreshToken,
    acr_values: options?.acrValues,
  });

  o.debug(
    `Device Authorization response: HTTP ${deviceAuthorizationResponse.status}`
  );

  const [deviceAuthorizationError, deviceAuthorization] =
    await processDeviceAuthorizationResponse(deviceAuthorizationResponse);

  if (deviceAuthorizationError) {
    if (
      options?.fallbackToLoginOnStepUpFailure &&
      options.refreshToken &&
      isOAuthError(deviceAuthorizationError) &&
      (deviceAuthorizationError.code === 'invalid_grant' ||
        deviceAuthorizationError.code === 'invalid_scope')
    ) {
      o.debug(
        `Step-up device authorization failed: ${deviceAuthorizationError.cause.message}`
      );
      o.log("Couldn't refresh the saved login. Starting a new login.");
      return performDeviceCodeFlow(client, {
        ...(options.teamId && { teamId: options.teamId }),
        ...(options.acceptDpopOffer && { acceptDpopOffer: true }),
      });
    }

    printError(
      isOAuthError(deviceAuthorizationError)
        ? deviceAuthorizationError.cause
        : deviceAuthorizationError
    );
    return null;
  }

  const { device_code, user_code, verification_uri, expiresAt, interval } =
    deviceAuthorization;

  let { verification_uri_complete } = deviceAuthorization;

  // When re-authenticating for a missing scope (e.g., a SAML-enforced team),
  // append the team ID as a `team_id` query parameter so the device flow
  // page requires the user to authorize that team before completing.
  if (options?.teamId) {
    const url = new URL(verification_uri_complete);
    url.searchParams.set('team_id', options.teamId);
    verification_uri_complete = url.toString();
  }

  // Determine if we should skip opening the browser (only in CI, but not in Cursor)
  const isCursorAgent =
    client.agentName === KNOWN_AGENTS.CURSOR ||
    client.agentName === KNOWN_AGENTS.CURSOR_CLI;
  const shouldSkipBrowser = process.env.CI && !isCursorAgent;

  let browserUrl = verification_uri_complete;
  let authInstructions: string;

  if (options?.signupEmail) {
    browserUrl = getSignupVerificationUrl(
      verification_uri_complete,
      options.signupEmail
    );
    authInstructions = `\n  Visit ${chalk.bold(
      o.link(new URL(browserUrl).host + '/signup', browserUrl, {
        color: false,
        fallback: () => browserUrl,
      })
    )} to create your account with ${chalk.bold(options.signupEmail)} (device code ${chalk.bold(user_code)}).\n`;
  } else {
    authInstructions = `\n  Visit ${chalk.bold(
      o.link(
        verification_uri.replace('https://', ''),
        verification_uri_complete,
        { color: false, fallback: () => verification_uri_complete }
      )
    )}${o.supportsHyperlink ? ` and enter ${chalk.bold(user_code)}` : ''}\n`;
  }
  const welcomeLayout = options?.welcomeShown
    ? reserveSignInWelcome(
        client,
        options.signupEmail
          ? authInstructions
          : `\n  Visit ${chalk.bold(verification_uri_complete)}\n`
      )
    : undefined;
  if (!welcomeLayout) o.log(authInstructions);

  // Open browser automatically unless we're in CI (excluding Cursor)
  if (!shouldSkipBrowser) {
    try {
      const browserProcess = await open.default(browserUrl);
      browserProcess.on('error', (error: Error) => {
        // ignore errors if this fails and prompt user to open browser manually
        o.debug(`Failed to open browser: ${error}`);
      });
    } catch (error) {
      // Fail gracefully if browser can't be opened
      o.debug(`Failed to open browser: ${error}`);

      // If in non-interactive agent mode, provide specific instructions
      if (client.isAgent && client.nonInteractive) {
        o.log(
          `\n${chalk.yellow('⚠')} ${chalk.bold('Browser could not be opened automatically.')}\n`
        );
        o.log(
          `Please ask the user to manually visit the URL above and complete the authentication process.\n`
        );
      }
    }
  }

  const themeInput =
    welcomeLayout && canShowSignInWelcome(client)
      ? createWelcomeThemeInput(client.stdin, o.stream)
      : null;
  const rl = readline
    .createInterface({
      input: themeInput?.input ?? process.stdin,
      // Authentication only reads Ctrl+C here. Keep raw input active without
      // letting typeahead or Enter move the banner's cursor. Piped stdin gets
      // no output so readline never echoes it to the terminal.
      output:
        welcomeLayout || !process.stdin.isTTY ? undefined : process.stdout,
      terminal: welcomeLayout ? true : undefined,
    })
    // HACK: https://github.com/SBoudrias/Inquirer.js/issues/293#issuecomment-172282009, https://github.com/SBoudrias/Inquirer.js/pull/569
    .on('SIGINT', async () => {
      welcome?.stop();
      try {
        await closeInput();
      } finally {
        // New welcome-owned input uses the cancellation code. Other callers
        // retain their existing behavior; received tokens are not saved auth.
        process.exit(welcome ? 130 : 0);
      }
    });
  rl.once('close', () => themeInput?.dispose());
  let closing: Promise<void> | undefined;
  const closeInput = () =>
    (closing ??= (async () => {
      try {
        await themeInput?.drain();
      } catch {
        o.debug('Could not drain terminal color replies.');
      } finally {
        rl.close();
      }
    })());

  const welcome = welcomeLayout
    ? startSignInWelcome(
        client,
        closeInput,
        themeInput?.colors,
        themeInput?.query,
        welcomeLayout
      )
    : null;
  if (!welcome) {
    if (welcomeLayout) o.log(authInstructions);
    if (usePlainSignInWait() && !o.spinnersHidden)
      o.log('Waiting for authentication...');
    else o.spinner('Waiting for authentication...');
  }

  let intervalMs = interval * 1000;
  let result: DeviceCodeTokens | null = null;
  let flowError: Error | undefined = new Error(
    'Timed out waiting for authentication. Please try again.'
  );

  async function pollForToken(): Promise<Error | undefined> {
    while (Date.now() < expiresAt) {
      const [tokenResponseError, tokenResponse] =
        await deviceAccessTokenRequest({ device_code, dpopKey });

      if (tokenResponseError) {
        // 2x backoff on connection timeouts per spec https://datatracker.ietf.org/doc/html/rfc8628#section-3.5
        if (tokenResponseError.message.includes('timeout')) {
          intervalMs *= 2;
          o.debug(
            `Connection timeout. Slowing down, polling every ${intervalMs / 1000}s...`
          );
          await wait(intervalMs);
          continue;
        }
        return tokenResponseError;
      }

      o.debug(`Device Access Token response: HTTP ${tokenResponse.status}`);

      const [tokensError, tokens] = await processTokenResponse(tokenResponse, {
        dpop: Boolean(dpopKey),
      });

      if (isOAuthError(tokensError)) {
        const { code } = tokensError;
        switch (code) {
          case 'authorization_pending':
            await wait(intervalMs);
            continue;
          case 'slow_down':
            intervalMs += 5 * 1000;
            o.debug(
              `Authorization server requests to slow down. Polling every ${intervalMs / 1000}s...`
            );
            await wait(intervalMs);
            continue;
          default:
            return tokensError.cause;
        }
      }

      if (tokensError) return tokensError;

      // The welcome owns its rows; retain the auth URL/code above them.
      // The legacy spinner's two-line cleanup is preserved for other callers.
      if (!welcome) o.print(eraseLines(2));

      result = {
        access_token: tokens.access_token,
        expires_in: tokens.expires_in,
        refresh_token: tokens.refresh_token,
        dpop: dpopKey && { key: dpopKey },
        ...(tokens.dpop_upgrade === true && !dpopKey && { serverAsked: true }),
      };

      return;
    }
  }

  try {
    flowError = await pollForToken();
  } finally {
    const carryWelcome =
      result && !flowError && welcome?.wasShown() && options?.welcomeReady;
    if (carryWelcome && welcome) options?.welcomeReady?.(welcome, closeInput);
    else {
      // Cancel the 300ms entrance timer before slow persistence can display a
      // waiting animation for authentication that has already completed.
      if (result && !flowError && welcome && !welcome.wasShown())
        await welcome.finish();
      o.stopSpinner();
      await closeInput();
    }
    if (welcome?.wasShown()) options?.welcomeShown?.();
  }

  if (flowError) {
    printError(flowError);
    return null;
  }

  return result;
}

/** With `__VERCEL_FF_DPOP=1`, a new login is a DPoP login with a new key. */
function getDpopKeyForLogin(
  client: Client,
  options: DeviceCodeFlowOptions | undefined
): DpopPrivateKey | undefined {
  // The server checks a step-up against the key the refresh token is bound to.
  if (options?.refreshToken) {
    return client.authConfig.dpop?.key;
  }
  if (!isDpopLoginEnabled()) {
    return undefined;
  }
  const telemetry = new LoginTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  return createDpopKey(storage => telemetry.trackDpopKey(storage));
}

export async function login(
  client: Client,
  telemetry: LoginTelemetryClient,
  standalone = true,
  scope?: string
): Promise<number> {
  const introduction = standalone && canShowSignInIntroduction(client);
  let receiptHandled = false;
  let welcomeShown = false;
  const presentation: {
    welcome: ReturnType<typeof startSignInWelcome>;
    closeInput?: () => Promise<void>;
  } = {
    welcome: null,
  };
  let tokens: DeviceCodeTokens | null = null;
  try {
    tokens = await performDeviceCodeFlow(client, {
      acceptDpopOffer: true,
      ...(standalone && {
        welcomeReady: (welcome, closeInput) => {
          presentation.welcome = welcome;
          presentation.closeInput = closeInput;
        },
        welcomeShown: () => {
          welcomeShown = true;
        },
      }),
    });
  } finally {
    // The welcome is handed over before a DPoP bind, which can still fail.
    if (!tokens) {
      try {
        await presentation.welcome?.finish();
      } catch {
        o.debug('Could not finish the sign-in animation.');
      }
      await presentation.closeInput?.();
    }
  }

  if (!tokens) {
    telemetry.trackState('error');
    return 1;
  }

  let tokenToRevoke: string | undefined;
  try {
    tokenToRevoke = await saveDeviceCodeTokens(client, tokens, scope, {
      deferRevocation: true,
    });
    if (welcomeShown) markSignInWelcomeSeen(client);
    // Readline drains outstanding terminal replies alongside the completion;
    // token persistence and OAuth polling never wait for terminal color I/O.
    const inputClosed = presentation.closeInput?.();
    const receipt = standalone
      ? formatSignInReceipt({
          username: getCachedUsername(client.authConfig),
          introduction,
          columns: client.stderr.columns,
          color: !o.colorDisabled && client.stderr.isTTY === true,
        })
      : undefined;
    try {
      if (presentation.welcome)
        receiptHandled = await presentation.welcome.finish(
          receipt,
          introduction ? () => markSignInIntroductionSeen(client) : undefined
        );
    } catch {
      o.debug('Could not finish the sign-in animation.');
    }
    if (receipt !== undefined && !receiptHandled) {
      o.print(receipt);
      if (introduction) markSignInIntroductionSeen(client);
    }
    await inputClosed;
  } finally {
    o.stopSpinner();
    await presentation.closeInput?.();
  }

  if (!standalone) o.success('Logged in.');

  telemetry.trackState('success');

  const revokeSuperseded = revokeSupersededToken(tokenToRevoke);
  try {
    // Only offer to revoke auth.json when DPoP is backed by a hardware key
    // (Secure Enclave or TPM). A software key stores its private key on disk
    // alongside credentials.json, so revoking auth.json adds no off-device
    // protection while still breaking older CLIs and tools.
    // The login in auth.json stays next to a DPoP login that the server
    // asked for, so no question is asked for that login.
    const isHardwareDpopKey = Boolean(tokens.dpop && !('d' in tokens.dpop.key));
    if (standalone && isHardwareDpopKey && !tokens.serverAsked) {
      await offerToRevokeLegacyAuth(client);
    }
  } finally {
    await revokeSuperseded;
  }

  return 0;
}

/**
 * Persists the tokens from a completed device code flow and resolves the
 * current team, so the CLI is ready to use. A team named by `--scope` is
 * saved even when the previously saved team is still valid.
 */
export async function saveDeviceCodeTokens(
  client: Client,
  tokens: DeviceCodeTokens,
  scope?: string,
  options?: { deferRevocation?: boolean }
): Promise<string | undefined> {
  // The selected team (`vc switch`) survives in the global config even when
  // the auth config was emptied after a failed token refresh, so its presence
  // — not the presence of a token — is the signal that this login is a
  // re-authentication on an already-configured machine. A run that ignores
  // the saved team keeps its own team in `config.currentTeam`, so it reads
  // the saved one instead, and keeps its own team after logging in.
  const runTeam = client.config.currentTeam;
  const previousTeamId = client.ignoresSavedTeam ? client.savedTeam : runTeam;
  const startupAuth = { ...client.authConfig };

  client.updateAuthConfig({
    token: tokens.access_token,
    userId: undefined,
    expiresAt: Math.floor(Date.now() / 1000) + tokens.expires_in,
    refreshToken: tokens.refresh_token,
    dpop: tokens.dpop,
  });

  const scopeTeamId = scope ? await findScopeTeamId(client, scope) : undefined;

  if (scopeTeamId) {
    client.updateConfig({ currentTeam: scopeTeamId });
  } else if (previousTeamId) {
    let isMember = true;
    try {
      const teams = await getTeams(client);
      isMember = teams.some(team => team.id === previousTeamId);
    } catch {
      // Membership could not be verified (e.g. transient API failure). Keep
      // the selection instead of silently switching scope; a stale team can
      // be corrected with `vc switch`.
    }

    if (!isMember) {
      o.warn(
        'Your previously selected team is no longer accessible; switching to your default scope.'
      );
      client.updateConfig({ currentTeam: undefined });
      await updateCurrentTeamAfterLogin(client);
    }
  } else {
    client.updateConfig({ currentTeam: undefined });
    await updateCurrentTeamAfterLogin(client);
  }

  const tokenToRevoke = await persistReplacingSavedSession(client, startupAuth);
  if (tokens.serverAsked && tokens.dpop && !client.authConfig.skipWrite) {
    try {
      setDpopLoginMark(client.config, true);
    } catch (err: unknown) {
      // No later run reads this login without the mark, so it is not kept.
      removeDpopLogin();
      await revokeSupersededToken(tokens.refresh_token ?? tokens.access_token);
      throw err;
    }
    await keepLegacyLoginOfSameUserOnly(client);
  }
  client.writeToConfigFile();
  if (client.ignoresSavedTeam) {
    client.config.currentTeam = runTeam;
  }
  if (!options?.deferRevocation) {
    await revokeSupersededToken(tokenToRevoke);
  }

  o.debug(`Saved credentials in "${hp(client.getGlobalPathConfig())}"`);
  return tokenToRevoke;
}

/** The id of the team `--scope` names, or undefined after warning. */
async function findScopeTeamId(
  client: Client,
  scope: string
): Promise<string | undefined> {
  try {
    const team = await getTeamByIdOrSlug(client, scope, {
      useCurrentTeam: false,
    });
    return team.id;
  } catch (err: unknown) {
    o.debug(`Could not resolve --scope "${scope}": ${errorToString(err)}`);
    o.warn(
      `Couldn't find the team "${scope}", so it wasn't saved. Run ${getCommandName('switch')} to choose a team.`
    );
    return undefined;
  }
}

async function wait(intervalMs: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, intervalMs));
}
