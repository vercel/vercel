import { resolve } from 'path';
import { loadEnvConfig } from '@next/env';
import { prepareFlagsDefinitions } from '@vercel/prepare-flags-definitions';
import output from '../../output-manager';
import type Client from '../../util/client';
import { printError } from '../../util/error';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import ua from '../../util/ua';
import { FlagsPrepareTelemetryClient } from '../../util/telemetry/commands/flags/prepare';
import { prepareSubcommand } from './command';

export default async function emitDatafiles(client: Client): Promise<number> {
  const telemetry = new FlagsPrepareTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      client.argv.slice(4),
      getFlagsSpecification(prepareSubcommand.options)
    );
  } catch (err) {
    printError(err);
    return 2;
  }

  const snapshotsOutput = parsedArgs.flags['--output'];
  telemetry.trackCliOptionOutput(snapshotsOutput);

  try {
    let localEnv: Record<string, string | undefined> = {};
    try {
      localEnv = loadEnvConfig(client.cwd, true).combinedEnv;
    } catch (err) {
      output.debug(`Failed to load local env files: ${err}`);
    }

    await prepareFlagsDefinitions({
      cwd: client.cwd,
      env: { ...localEnv, ...process.env },
      userAgentSuffix: ua,
      output,
      snapshotsDir: snapshotsOutput
        ? resolve(client.cwd, snapshotsOutput)
        : undefined,
    });
    return 0;
  } catch (err) {
    printError(err);
    return 1;
  }
}
