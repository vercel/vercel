import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import getProjectByCwdOrLink from '../../util/projects/get-project-by-cwd-or-link';
import { printError } from '../../util/error';
import { isErrnoException } from '@vercel/error-utils';
import ms from 'ms';
import requestRollback from './request-rollback';
import rollbackStatus from './status';
import { help } from '../help';
import { rollbackCommand, statusSubcommand } from './command';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { RollbackTelemetryClient } from '../../util/telemetry/commands/rollback';
import output from '../../output-manager';
import { runWithJsonOutput, writeJsonUsageError } from '../../util/json-output';

/**
 * `vc rollback` command
 * @param {Client} client
 * @returns {Promise<number>} Resolves an exit code; 0 on success
 */
export default async (client: Client): Promise<number> => {
  if (client.argv.includes('--json')) {
    return runWithJsonOutput(client, () => rollbackDeployment(client, true));
  }
  return rollbackDeployment(client, false);
};

async function rollbackDeployment(
  client: Client,
  json: boolean
): Promise<number> {
  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(rollbackCommand.options);
  try {
    parsedArgs = parseArguments(client.argv.slice(2), flagsSpecification);
  } catch (error) {
    if (json) {
      return writeJsonUsageError(client, error);
    }
    printError(error);
    return 2;
  }

  const telemetry = new RollbackTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  telemetry.trackCliOptionTimeout(parsedArgs.flags['--timeout']);
  telemetry.trackCliFlagYes(parsedArgs.flags['--yes']);
  telemetry.trackCliFlagJson(parsedArgs.flags['--json']);

  const needHelp = parsedArgs.flags['--help'];

  if (!parsedArgs.args[1] && needHelp) {
    telemetry.trackCliFlagHelp('rollback');
    output.print(
      help(rollbackCommand, {
        stream: client.stderr,
        columns: client.stderr.columns,
      })
    );
    return 0;
  }

  // validate the timeout
  const timeout = parsedArgs.flags['--timeout'];
  if (timeout && ms(timeout) === undefined) {
    output.error(`Invalid timeout "${timeout}"`);
    return 1;
  }

  const actionOrDeployId = parsedArgs.args[1] || 'status';

  try {
    if (actionOrDeployId === 'status') {
      if (needHelp) {
        telemetry.trackCliFlagHelp('rollback', 'status');
        output.print(
          help(statusSubcommand, {
            stream: client.stderr,
            columns: client.stderr.columns,
            parent: rollbackCommand,
          })
        );
        return 0;
      }
      telemetry.trackCliSubcommandStatus();
      const project = await getProjectByCwdOrLink({
        autoConfirm: parsedArgs.flags['--yes'],
        client,
        commandName: 'rollback',
        projectNameOrId: parsedArgs.args[2],
        skipOwnerLookup: true,
      });

      return await rollbackStatus({
        client,
        project,
        timeout,
        json,
      });
    }

    return await requestRollback({
      client,
      deployId: actionOrDeployId,
      timeout,
      json,
    });
  } catch (err) {
    if (json) {
      // `runWithJsonOutput` turns it into the error document.
      throw err;
    }
    if (isErrnoException(err)) {
      if (err.code === 'ERR_CANCELED') {
        return 0;
      }
      if (err.code === 'ERR_INVALID_CWD' || err.code === 'ERR_LINK_PROJECT') {
        // do not show the message
        return 1;
      }
    }

    output.prettyError(err);
    return 1;
  }
}
