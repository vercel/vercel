import { printError } from '../../util/error';
import { persistAuthConfig, writeToConfigFile } from '../../util/config/files';
import { parseArguments } from '../../util/get-args';
import type Client from '../../util/client';
import { getCommandName } from '../../util/pkg-name';
import { isAPIError } from '../../util/errors-ts';
import { errorToString } from '@vercel/error-utils';
import { help } from '../help';
import { logoutCommand } from './command';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import output from '../../output-manager';
import { LogoutTelemetryClient } from '../../util/telemetry/commands/logout';
import { logout as future } from './future';
import { rejectPassedToken } from '../../util/login/reject-passed-token';

export default async function logout(client: Client): Promise<number> {
  const { authConfig, config } = client;

  let parsedArgs = null;

  const flagsSpecification = getFlagsSpecification(logoutCommand.options);

  const telemetry = new LogoutTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  // Parse CLI args
  try {
    parsedArgs = parseArguments(client.argv.slice(2), flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }

  if (parsedArgs.flags['--help']) {
    telemetry.trackCliFlagHelp('logout');
    output.print(
      help(logoutCommand, {
        stream: client.stderr,
        columns: client.stderr.columns,
      })
    );
    return 0;
  }

  // A passed token replaces the saved login, so logging out would revoke the
  // passed token and leave the saved login in place.
  const passedTokenExitCode = rejectPassedToken(client, 'logout');
  if (passedTokenExitCode !== undefined) {
    return passedTokenExitCode;
  }

  // Unless the authConfig has a refreshToken, fall back to legacy logout
  if ('refreshToken' in authConfig) {
    return await future(client);
  }

  output.debug('Falling back to legacy logout');

  if (!authConfig.token) {
    output.note(
      `Not currently logged in, so ${getCommandName('logout')} did nothing`
    );
    return 0;
  }

  output.spinner('Logging out…', 200);
  let exitCode = 0;

  try {
    await client.fetch('/v3/user/tokens/current', {
      method: 'DELETE',
      useCurrentTeam: false,
    });
  } catch (err: unknown) {
    if (isAPIError(err)) {
      if (err.status === 403) {
        output.debug('Token is invalid so it cannot be revoked');
      } else if (err.status !== 200) {
        output.debug(err?.message ?? '');
        exitCode = 1;
      }
    }
  }

  delete config.currentTeam;
  client.savedTeam = undefined;

  delete authConfig.token;
  delete authConfig.userId;
  delete authConfig.cachedUser;

  try {
    if (!authConfig.skipWrite) {
      writeToConfigFile(config);
      persistAuthConfig(authConfig, config);
    }
    output.debug('Configuration has been deleted');
  } catch (err: unknown) {
    output.debug(errorToString(err));
    exitCode = 1;
  }

  if (exitCode === 0) {
    output.log('Logged out!');
  } else {
    output.error('Failed during logout');
  }

  return exitCode;
}
