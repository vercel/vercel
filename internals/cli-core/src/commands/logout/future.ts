import { errorToString } from '@vercel/error-utils';
import type Client from '../../util/client';
import { getCommandName } from '../../util/pkg-name';
import { revocationRequest, processRevocationResponse } from '../../util/oauth';
import {
  setDpopLoginMark,
  usesServerAskedDpopLogin,
} from '../../util/config/files';
import { logoutLegacyAuth } from '../../util/login/revoke-legacy-auth';
import o from '../../output-manager';

export async function logout(client: Client): Promise<number> {
  const { authConfig } = client;

  if (!authConfig.token) {
    o.note(
      `Not currently logged in, so ${getCommandName('logout')} did nothing`
    );
    return 0;
  }

  // A DPoP login that the server asked for is saved next to the login in
  // auth.json. For the person they are one login, so both are logged out.
  const isDpopLogin = Boolean(authConfig.dpop);
  const logsOutLegacyLogin =
    isDpopLogin && usesServerAskedDpopLogin(client.config);

  o.spinner('Logging out…', 200);

  const revocationResponse = await revocationRequest({
    token: authConfig.token,
  });

  o.debug(`'Revocation response:', ${await revocationResponse.clone().text()}`);

  const [revocationError] = await processRevocationResponse(revocationResponse);
  let logoutError = false;
  if (revocationError) {
    o.error(revocationError.message);
    o.debug(revocationError.cause);
    o.error('Failed during logout');
    logoutError = true;
  }

  try {
    client.updateConfig({ currentTeam: undefined });
    client.writeToConfigFile();

    client.emptyAuthConfig();
    client.persistAuthConfig();
    // With `__VERCEL_FF_DPOP=1` too, the mark must not outlive the login.
    if (isDpopLogin && client.config.dpopLogin) {
      setDpopLoginMark(client.config, false);
    }
    o.debug('Configuration has been deleted');

    if (logsOutLegacyLogin && !(await logoutLegacyAuth(client))) {
      if (!logoutError) o.error('Failed during logout');
      logoutError = true;
    }

    if (!logoutError) {
      o.success('Logged out!');
      return 0;
    }
  } catch (err: unknown) {
    o.debug(errorToString(err));
    o.error('Failed during logout');
  }
  return 1;
}
