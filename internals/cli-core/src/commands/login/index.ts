import chalk from 'chalk';
import { parseArguments } from '../../util/get-args';
import type Client from '../../util/client';
import { help } from '../help';
import { loginCommand } from './command';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import output from '../../output-manager';
import { rejectPassedToken } from '../../util/login/reject-passed-token';
import { LoginTelemetryClient } from '../../util/telemetry/commands/login';
import { login as future } from './future';

export default async function login(
  client: Client,
  options: {
    /**
     * In addition to `vercel login`, this command is also called inline in some cases, to trigger
     * re-authentication flows. In those cases, we don't want to parse the args.
     */
    shouldParseArgs: boolean;
  }
): Promise<number> {
  let parsedArgs = null;

  const flagsSpecification = getFlagsSpecification(loginCommand.options);

  const telemetry = new LoginTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  // Parse CLI args
  try {
    if (options.shouldParseArgs) {
      parsedArgs = parseArguments(client.argv.slice(2), flagsSpecification);
    }
  } catch (error) {
    printError(error);
    return 2;
  }

  if (parsedArgs?.flags['--help']) {
    telemetry.trackCliFlagHelp('login');
    output.print(
      help(loginCommand, {
        stream: client.stderr,
        columns: client.stderr.columns,
      })
    );
    return 0;
  }

  if (options.shouldParseArgs) {
    const passedTokenExitCode = rejectPassedToken(client, 'login');
    if (passedTokenExitCode !== undefined) {
      return passedTokenExitCode;
    }
  }

  if (options.shouldParseArgs && parsedArgs) {
    const obsoleteFlags = Object.keys(parsedArgs.flags).filter(flag => {
      const flagKey = flag.replace('--', '');
      const option = loginCommand.options.find(o => o.name === flagKey);
      if (!option || typeof option === 'number') return;
      return 'deprecated' in option && option.deprecated;
    });

    if (obsoleteFlags.length) {
      const flags = obsoleteFlags.map(f => chalk.bold(f)).join(', ');
      output.warn(`The following options are deprecated: ${flags}`);
    }

    const obsoleteArguments = parsedArgs.args.slice(1);
    if (obsoleteArguments.length) {
      const args = obsoleteArguments.map(a => chalk.bold(a)).join(', ');
      output.warn(`The following arguments are deprecated: ${args}`);
    }

    if (obsoleteArguments.length || obsoleteFlags.length) {
      output.print(
        `Read more in our ${output.link('changelog', 'https://vercel.com/changelog/new-vercel-cli-login-flow')}.\n`
      );
    }
  }

  telemetry.trackState('started');

  const scope = parsedArgs?.flags['--scope'] || parsedArgs?.flags['--team'];
  return await future(client, telemetry, options.shouldParseArgs, scope);
}
