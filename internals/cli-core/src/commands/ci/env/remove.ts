import type Client from '../../../util/client';
import { parseArguments } from '../../../util/get-args';
import { getFlagsSpecification } from '../../../util/get-flags-specification';
import { printError } from '../../../util/error';
import { canPromptOnTerminal } from '../../../util/can-prompt';
import { getCommandNamePlain } from '../../../util/pkg-name';
import { printAlignedLabel } from '../../../util/output/print-aligned-label';
import { requireApproval } from '../../../util/approval';
import {
  listCiEnvVars,
  removeCiEnvVar,
  type CiEnvVar,
} from '../../../util/ci/api';
import { CiEnvRemoveTelemetryClient } from '../../../util/telemetry/commands/ci/env';
import output from '../../../output-manager';
import { envRemoveSubcommand } from '../command';
import { invalidCiArguments } from '../errors';
import {
  envNotFound,
  handleCiEnvApiError,
  passedCiEnvArgs,
  resolveCiEnvName,
  resolveCiEnvTarget,
  writeCiEnvResult,
} from './shared';

export default async function remove(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetry = new CiEnvRemoveTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      argv,
      getFlagsSpecification(envRemoveSubcommand.options)
    );
  } catch (error) {
    printError(error, client);
    return 2;
  }
  const { args, flags } = parsedArgs;

  telemetry.trackCliArgumentName(args[0]);
  telemetry.trackCliOptionConfirmName(flags['--confirm-name']);
  telemetry.trackCliFlagYes(flags['--yes']);
  telemetry.trackCliOptionRemote(flags['--remote']);
  telemetry.trackCliFlagJson(flags['--json']);

  if (args.length > 1) {
    return invalidCiArguments(
      client,
      `\`${getCommandNamePlain('ci env remove')}\` takes one name. Run it once for each variable.`
    );
  }

  const asJson = Boolean(flags['--json']) || client.nonInteractive;
  // A script or CI job has no terminal to answer a prompt.
  const canAsk = !asJson && canPromptOnTerminal(client);

  const name = await resolveCiEnvName(client, args[0], {
    canAsk,
    verb: 'remove',
    keepArgs: passedCiEnvArgs(flags),
  });
  if (typeof name === 'number') {
    return name;
  }

  const action = `remove Vercel CI environment variable ${name}`;
  const target = await resolveCiEnvTarget(client, {
    remote: flags['--remote'],
    asJson,
    action,
  });
  if (typeof target === 'number') {
    return target;
  }
  const errorContext = { action, target, name };

  // Find the variable first, so the approval names something that exists.
  if (!asJson) {
    output.spinner('Fetching Vercel CI environment variable…');
  }
  let variable: CiEnvVar | undefined;
  try {
    const variables = await listCiEnvVars(
      client,
      target.repo,
      target.accountId
    );
    variable = variables.find(candidate => candidate.key === name);
  } catch (err) {
    output.stopSpinner();
    return handleCiEnvApiError(client, err, { ...errorContext, write: false });
  }
  output.stopSpinner();
  if (!variable) {
    return envNotFound(client, target, name);
  }

  const approval = await requireApproval(
    client,
    envRemoveSubcommand.consequence,
    {
      kind: 'remove',
      noun: 'Vercel CI environment variable',
      label: 'Environment Variable',
      target: name,
      effects: [
        `Vercel CI runs of ${target.repoName} stop receiving ${name}, and its value can't be recovered.`,
      ],
    },
    flags,
    // `--json`, a script, and a CI job have no terminal to answer the prompt.
    { canPrompt: canAsk }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  if (!asJson) {
    output.spinner('Removing Vercel CI environment variable…');
  }
  try {
    await removeCiEnvVar(client, target.repo, name, target.accountId);
  } catch (err) {
    output.stopSpinner();
    return handleCiEnvApiError(client, err, { ...errorContext, write: true });
  }
  output.stopSpinner();

  if (asJson) {
    return writeCiEnvResult(client, target, {
      variable,
      outcome: 'removed',
      message: `Removed Vercel CI environment variable ${name} from ${target.repoName}.`,
      warnings: approval.warnings,
    });
  }

  printAlignedLabel('Removed', name, { gutter: '✓' });
  printAlignedLabel('Repository', target.repoName);
  return 0;
}
