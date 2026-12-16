import type Client from './client';
import output from '../output-manager';
import { isAPIError } from './errors-ts';
import { performDeviceCodeFlow } from '../commands/login/future';
import { usesServerAskedDpopLogin } from './config/files';
import { keepLegacyLoginOfSameUserOnly } from './login/revoke-legacy-auth';
import { saveLoginOverLegacyLogin } from './login/revoke-superseded-session';

export const RECOVERABLE_CHALLENGE_CODES: ReadonlySet<string> = new Set([
  'challenge_required',
  'challenge_required_email_otp',
  'user_auth_required',
]);

/**
 * Runs a request that may hit a sensitive-action challenge, recovering by
 * performing a step-up device-code flow when possible, or a full device login
 * for legacy or invalid sessions, and then retrying once. The fresh token pair
 * is persisted so subsequent commands reuse the elevated session until it
 * expires. Recovery does not run for explicit tokens or in non-interactive
 * terminals. `reason` is printed before the login starts.
 */
export async function withChallengeRecovery<T>(
  client: Client,
  fn: () => Promise<T>,
  reason: string
): Promise<T> {
  const hadStoredSession = Boolean(
    client.authConfig.token || client.authConfig.refreshToken
  );

  try {
    return await fn();
  } catch (error) {
    if (!isAPIError(error)) {
      throw error;
    }

    const isRecoverableChallenge = RECOVERABLE_CHALLENGE_CODES.has(error.code);
    const isRejectedStoredSession =
      hadStoredSession && error.invalidToken === true;

    if (!isRecoverableChallenge && !isRejectedStoredSession) {
      throw error;
    }

    if (
      client.authConfig.tokenSource ||
      !client.stdin.isTTY ||
      client.nonInteractive
    ) {
      throw error;
    }

    output.stopSpinner();
    output.log(reason);

    const refreshToken = client.authConfig.refreshToken;
    const acrValues = getAcrValuesFromWWWAuthenticate(error.wwwAuthenticate);
    // On a machine with the mark, the next run reads the DPoP login, so a
    // new login can be a DPoP login again.
    const offer = usesServerAskedDpopLogin(client.config) && {
      acceptDpopOffer: true,
    };
    const tokens =
      isRecoverableChallenge && refreshToken && acrValues
        ? await performDeviceCodeFlow(client, {
            refreshToken,
            acrValues,
            fallbackToLoginOnStepUpFailure: true,
            ...offer,
          })
        : await (offer
            ? performDeviceCodeFlow(client, offer)
            : performDeviceCodeFlow(client));
    if (!tokens) {
      throw error;
    }

    client.updateAuthConfig({
      token: tokens.access_token,
      userId: undefined,
      expiresAt: Math.floor(Date.now() / 1000) + tokens.expires_in,
      refreshToken: tokens.refresh_token,
      dpop: tokens.dpop,
    });
    await saveLoginOverLegacyLogin(client);
    if (tokens.dpop && usesServerAskedDpopLogin(client.config)) {
      await keepLegacyLoginOfSameUserOnly(client);
    }

    return await fn();
  }
}

export function getAcrValuesFromWWWAuthenticate(header: string | undefined) {
  if (!header) {
    return;
  }

  // A DPoP login is challenged with the `DPoP` scheme instead of `Bearer`, so
  // look for it only when there's no `Bearer` challenge.
  const lowerHeader = header.toLowerCase();
  const scheme = lowerHeader.includes('bearer') ? 'bearer' : 'dpop';
  const schemeIndex = lowerHeader.indexOf(scheme);
  if (schemeIndex === -1) {
    return;
  }

  const challenge = header.slice(schemeIndex + scheme.length);
  const match = challenge.match(
    /(?:^|[,\s])acr_values=(?:"((?:\\.|[^"\\])*)"|([^,\s]+))/i
  );

  return match?.[1]?.replace(/\\(.)/g, '$1') ?? match?.[2];
}
