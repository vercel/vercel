import type Client from '../../../util/client';
import { parseArguments } from '../../../util/get-args';
import { getFlagsSpecification } from '../../../util/get-flags-specification';
import { printError } from '../../../util/error';
import { canPromptOnTerminal } from '../../../util/can-prompt';
import { getCommandNamePlain } from '../../../util/pkg-name';
import { printAlignedLabel } from '../../../util/output/print-aligned-label';
import { addCiEnvVar, type CiEnvVar } from '../../../util/ci/api';
import { CiEnvAddTelemetryClient } from '../../../util/telemetry/commands/ci/env';
import output from '../../../output-manager';
import { envAddSubcommand } from '../command';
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

export default async function add(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetry = new CiEnvAddTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      argv,
      getFlagsSpecification(envAddSubcommand.options)
    );
  } catch (error) {
    printError(error, client);
    return 2;
  }
  const { args, flags } = parsedArgs;

  telemetry.trackCliArgumentName(args[0]);
  telemetry.trackCliOptionType(flags['--type']);
  telemetry.trackCliOptionValue(flags['--value']);
  telemetry.trackCliOptionRemote(flags['--remote']);
  telemetry.trackCliFlagJson(flags['--json']);

  if (args.length > 1) {
    return invalidCiArguments(
      client,
      `\`${getCommandNamePlain('ci env add')}\` takes one name. Pass the value with --value, or --value - to read it from stdin.`
    );
  }

  const asJson = Boolean(flags['--json']) || client.nonInteractive;
  // A script or CI job has no terminal to answer a prompt.
  const canAsk = !asJson && canPromptOnTerminal(client);

  const type = flags['--type'] ?? 'secret';
  if (type !== 'secret' && type !== 'config') {
    return invalidCiArguments(client, '--type must be `secret` or `config`.');
  }

  const name = await resolveCiEnvName(client, args[0], {
    canAsk: canAsk && flags['--value'] !== '-',
    verb: 'add',
    keepArgs: [
      ...(flags['--type'] ? ['--type', type] : []),
      ...passedCiEnvArgs(flags),
    ],
  });
  if (typeof name === 'number') {
    return name;
  }

  const action = `add Vercel CI environment variable ${name}`;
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
    retryArgs: [
      'add',
      name,
      ...(flags['--type'] ? ['--type', type] : []),
      ...target.remoteArgs,
    ],
    masked: type === 'secret',
  });
  if (typeof value === 'number') {
    return value;
  }

  if (!asJson) {
    output.spinner('Adding Vercel CI environment variable…');
  }
  let variable: CiEnvVar;
  try {
    variable = await addCiEnvVar(
      client,
      target.repo,
      { key: name, value, visibility: type },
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
      outcome: 'added',
      message: `Added Vercel CI environment variable ${name} to ${target.repoName}.`,
    });
  }

  printAlignedLabel('Added', name, { gutter: '✓' });
  printAlignedLabel('Repository', target.repoName);
  printAlignedLabel('Type', formatCiEnvType(variable.visibility));
  return 0;
}
