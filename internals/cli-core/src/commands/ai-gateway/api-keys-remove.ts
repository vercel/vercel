import chalk from 'chalk';
import type Client from '../../util/client';
import { deleteApiKey, getApiKey } from '../../util/ai-gateway/api-keys';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import { teamName } from '../../util/ai-gateway/private-inference-output';
import { requireApproval } from '../../util/approval';
import { remoteText } from '../../util/output/remote-text';
import { withWarnings } from '../../util/renamed-option';
import stamp from '../../util/output/stamp';
import output from '../../output-manager';
import { AiGatewayApiKeysRemoveTelemetryClient } from '../../util/telemetry/commands/ai-gateway/api-keys-remove';
import { removeSubcommand } from './command';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { isAPIError } from '../../util/errors-ts';
import { getCommandName } from '../../util/pkg-name';
import { validateJsonOutput } from '../../util/output-format';

export default async function remove(client: Client, argv: string[]) {
  const telemetry = new AiGatewayApiKeysRemoveTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(removeSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }
  const { args, flags: opts } = parsedArgs;

  const [id] = args;

  telemetry.trackCliArgumentId(id);
  telemetry.trackCliOptionConfirmName(opts['--confirm-name']);
  telemetry.trackCliFlagYes(opts['--yes']);
  telemetry.trackCliOptionFormat(opts['--format']);
  telemetry.trackCliFlagJson(opts['--json']);

  const formatResult = validateJsonOutput(opts);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  if (!id) {
    output.error(
      `${getCommandName('ai-gateway api-keys revoke <id>')} expects an API key id.`
    );
    return 2;
  }

  if (!(await ensureTeam(client))) {
    return 1;
  }

  // Read the key first, so the approval names it and a missing key fails
  // before anyone is asked.
  let name: string;
  try {
    ({ name } = await getApiKey(client, id));
  } catch (err: unknown) {
    return reportError(err, id);
  }

  const approval = await requireApproval(
    client,
    removeSubcommand.consequence,
    {
      kind: 'revoke',
      noun: 'API key',
      label: 'API Key',
      identifier: 'ID',
      target: id,
      team: () => teamName(client),
      effects: [
        name
          ? `Revokes API key ${remoteText(name)}.`
          : `Revokes API key ${id}.`,
        'Requests that use it stop authenticating with AI Gateway.',
        'This cannot be undone.',
      ],
    },
    opts,
    {
      // What people and scripts got before: an error with exit 1 and no JSON
      // without a terminal, and exit 0 when they answer no.
      legacy: { stopExitCode: 1, stopStatus: false, declineExitCode: 0 },
    }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  const removeStamp = stamp();
  output.spinner('Revoking API key');

  try {
    await deleteApiKey(client, id);
    output.stopSpinner();
    if (asJson) {
      client.stdout.write(
        `${JSON.stringify(withWarnings({ id, removed: true }, approval.warnings), null, 2)}\n`
      );
    } else {
      output.success(`API key ${chalk.bold(id)} revoked ${removeStamp()}`);
    }
    return 0;
  } catch (err: unknown) {
    output.stopSpinner();
    return reportError(err, id);
  }
}

function reportError(err: unknown, id: string): number {
  if (isAPIError(err) && err.status === 404) {
    output.error(`API key "${id}" not found.`);
    return 1;
  }
  if (isAPIError(err)) {
    output.error(err.message);
    return 1;
  }
  throw err;
}
