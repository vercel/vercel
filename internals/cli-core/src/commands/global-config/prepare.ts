import { mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'path';
import chalk from 'chalk';
import { loadEnvConfig } from '@next/env';
import { prepareGlobalConfigSnapshots } from '@vercel-internals/cli-builder-integration/global-config-snapshots';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { exitWithNonInteractiveError } from '../../util/agent-output';
import output from '../../output-manager';
import ua from '../../util/ua';
import { GlobalConfigPrepareTelemetryClient } from '../../util/telemetry/commands/global-config/prepare';
import { prepareSubcommand } from './command';

const DEFAULT_SNAPSHOTS_DIR = join(
  '.vercel',
  'output',
  'snapshots',
  'global-config'
);

export default async function prepareCmd(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetry = new GlobalConfigPrepareTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      argv,
      getFlagsSpecification(prepareSubcommand.options)
    );
  } catch (error) {
    if (client.nonInteractive) {
      exitWithNonInteractiveError(client, error, 2, {
        variant: 'global-config',
      });
    }
    printError(error);
    return 2;
  }

  const { args, flags } = parsedArgs;
  if (args.length > 0) {
    output.error(
      `Unexpected argument ${chalk.bold(args[0])}. ${chalk.bold('global-config prepare')} takes no arguments.`
    );
    return 2;
  }

  telemetry.trackCliOptionOutput(flags['--output']);
  telemetry.trackCliFlagJson(flags['--json']);

  const customOutput = flags['--output'];
  const snapshotsDir = resolve(
    client.cwd,
    customOutput ?? DEFAULT_SNAPSHOTS_DIR
  );
  const relativeToCwd = relative(client.cwd, snapshotsDir);
  const insideCwd =
    relativeToCwd !== '..' &&
    !relativeToCwd.startsWith(`..${sep}`) &&
    !isAbsolute(relativeToCwd);
  const root = insideCwd ? client.cwd : dirname(snapshotsDir);

  let localEnv: Record<string, string | undefined> = {};
  try {
    localEnv = loadEnvConfig(client.cwd, true).combinedEnv;
  } catch (err) {
    output.debug(`Failed to load local env files: ${err}`);
  }

  let results;
  try {
    if (!insideCwd) {
      await mkdir(root, { recursive: true });
    }
    results = await prepareGlobalConfigSnapshots({
      env: { ...localEnv, ...process.env },
      snapshotsDir,
      root,
      userAgent: ua,
      output,
    });
  } catch (err) {
    exitWithNonInteractiveError(client, err, 1, { variant: 'global-config' });
    printError(err);
    return 1;
  }

  if (flags['--json']) {
    client.stdout.write(
      `${JSON.stringify({ snapshotsDir, globalConfigs: results }, null, 2)}\n`
    );
    return 0;
  }

  if (results.length === 0) {
    output.log(
      'No Global Config connection strings found in the environment. No snapshots written.'
    );
    return 0;
  }

  const written = results.filter(result => result.outcome === 'written');
  const skipped = results.filter(result => result.outcome === 'skipped');
  if (written.length > 0) {
    output.success(
      `Wrote ${written.length} Global Config snapshot${written.length === 1 ? '' : 's'} to ${chalk.bold(snapshotsDir)}.`
    );
  }
  if (skipped.length > 0) {
    output.warning(
      `Skipped ${skipped.map(result => chalk.bold(result.id)).join(', ')}: the Global Config could not be read with its connection token. Run with ${chalk.bold('--debug')} for details.`
    );
  }
  return 0;
}
