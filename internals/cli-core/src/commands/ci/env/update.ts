import type Client from '../../../util/client';
import { parseArguments } from '../../../util/get-args';
import { getFlagsSpecification } from '../../../util/get-flags-specification';
import { printError } from '../../../util/error';
import { canPromptOnTerminal } from '../../../util/can-prompt';
import { getCommandNamePlain } from '../../../util/pkg-name';
import { printAlignedLabel } from '../../../util/output/print-aligned-label';
import { updateCiEnvVar, type CiEnvVar } from '../../../util/ci/api';
import { CiEnvUpdateTelemetryClient } from '../../../util/telemetry/commands/ci/env';
import output from '../../../output-manager';
import { envUpdateSubcommand } from '../command';
import { invalidCiArguments } from '../errors';
import {
  formatCiEnvType,
  handleCiEnvApiError,
  passedCiEnvArgs,
  resolveCiEnvName,
  resolveCiEnvTarget,
  resolveCiEnvValue,
  writeCiEnvResult,
} from './shared';

export default async function update(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetry = new CiEnvUpdateTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      argv,
      getFlagsSpecification(envUpdateSubcommand.options)
    );
  } catch (error) {
    printError(error, client);
    return 2;
  }
  const { args, flags } = parsedArgs;

  telemetry.trackCliArgumentName(args[0]);
  telemetry.trackCliOptionValue(flags['--value']);
  telemetry.trackCliOptionRemote(flags['--remote']);
  telemetry.trackCliFlagJson(flags['--json']);

  if (args.length > 1) {
    return invalidCiArguments(
      client,
      `\`${getCommandNamePlain('ci env update')}\` takes one name. Pass the new value with --value, or --value - to read it from stdin.`
    );
  }

  const asJson = Boolean(flags['--json']) || client.nonInteractive;
  // A script or CI job has no terminal to answer a prompt.
  const canAsk = !asJson && canPromptOnTerminal(client);

  const name = await resolveCiEnvName(client, args[0], {
    canAsk: canAsk && flags['--value'] !== '-',
    verb: 'update',
    keepArgs: passedCiEnvArgs(flags),
  });
  if (typeof name === 'number') {
    return name;
  }

  const action = `update Vercel CI environment variable ${name}`;
  const target = await resolveCiEnvTarget(client, {
    remote: flags['--remote'],
    asJson,
    action,
  });
  if (typeof target === 'number') {
    return target;
  }

  const value = await resolveCiEnvValue(client, flags['--value'], {
    canAsk,
    action,
    retryArgs: ['update', name, ...target.remoteArgs],
    // The type isn't known until the API answers, so always mask.
    masked: true,
  });
  if (typeof value === 'number') {
    return value;
  }

  if (!asJson) {
    output.spinner('Updating Vercel CI environment variable…');
  }
  let variable: CiEnvVar;
  try {
    variable = await updateCiEnvVar(
      client,
      target.repo,
      { key: name, value },
      target.accountId
    );
  } catch (err) {
    output.stopSpinner();
    return handleCiEnvApiError(client, err, {
      action,
      target,
      name,
      write: true,
    });
  }
  output.stopSpinner();

  if (asJson) {
    return writeCiEnvResult(client, target, {
      variable,
      outcome: 'updated',
      message: `Updated Vercel CI environment variable ${name} for ${target.repoName}.`,
    });
  }

  printAlignedLabel('Updated', name, { gutter: '✓' });
  printAlignedLabel('Repository', target.repoName);
  printAlignedLabel('Type', formatCiEnvType(variable.visibility));
  return 0;
}
