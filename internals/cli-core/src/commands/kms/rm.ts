import plural from 'pluralize';
import type Client from '../../util/client';
import { getContextName } from '../../util/get-scope';
import { getCommandNamePlain } from '../../util/pkg-name';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import { requireApproval } from '../../util/approval';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import output from '../../output-manager';
import { deleteIssuer, getIssuer } from '../../util/kms/issuers';
import { handleKmsApiError } from '../../util/kms/errors';
import {
  invalidArgumentCount,
  kmsSuggestion,
  missingArgument,
} from '../../util/kms/args';
import type { Issuer } from '../../util/kms/types';
import { KmsRmTelemetryClient } from '../../util/telemetry/commands/kms/rm';
import { removeSubcommand } from './command';

const USAGE = 'kms delete <issuerId>';

export default async function rm(client: Client, argv: string[]) {
  const telemetry = new KmsRmTelemetryClient({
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
  const [issuerId] = args;

  telemetry.trackCliArgumentIssuerId(issuerId);
  telemetry.trackCliOptionConfirmName(opts['--confirm-name']);
  telemetry.trackCliFlagYes(opts['--yes']);

  if (!issuerId) {
    return missingArgument(client, {
      reason: AGENT_REASON.MISSING_ISSUER_ID,
      message: 'An issuer ID is required.',
      usage: USAGE,
    });
  }
  if (args.length > 1) {
    return invalidArgumentCount(client, USAGE);
  }

  const contextName = await getContextName(client);

  // Resolve the issuer first so the confirmation names what is being deleted.
  if (!client.nonInteractive) {
    output.spinner(`Fetching issuer ${issuerId}`);
  }
  let issuer: Issuer;
  try {
    issuer = await getIssuer(client, issuerId);
  } catch (err: unknown) {
    output.stopSpinner();
    const handled = handleKmsApiError(client, err, {
      notFound: `Issuer not found: ${issuerId}.`,
      attempted: 'Deleting an issuer',
      contextName,
      next: [
        {
          command: kmsSuggestion('kms ls', client.argv),
          when: 'List issuers in this team',
        },
      ],
    });
    if (handled !== undefined) {
      return handled;
    }
    throw err;
  }
  output.stopSpinner();

  const approval = await requireApproval(
    client,
    removeSubcommand.consequence,
    {
      kind: 'delete',
      noun: 'issuer',
      identifier: 'ID',
      target: issuer.id,
      team: contextName,
      effects: [
        `Deletes issuer ${remoteText(issuer.name)} and its ${plural('signing key', issuer.signingKeys.length, true)}.`,
        'Tokens it signed stop verifying.',
        'This cannot be undone.',
      ],
    },
    opts,
    {
      // What people and scripts got before: an `error` with exit 1 in
      // non-interactive mode, exit 0 when they answer no, and a piped answer.
      legacy: {
        stopExitCode: 1,
        stopStatus: 'error',
        declineExitCode: 0,
        pipedAnswer: true,
      },
    }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  if (!client.nonInteractive) {
    output.spinner(`Deleting issuer ${issuer.id}`);
  }

  try {
    await deleteIssuer(client, issuer.id);
  } catch (err: unknown) {
    output.stopSpinner();
    const handled = handleKmsApiError(client, err, {
      notFound: `Issuer not found: ${issuer.id}.`,
      attempted: 'Deleting an issuer',
      contextName,
    });
    if (handled !== undefined) {
      return handled;
    }
    throw err;
  }

  output.stopSpinner();

  if (client.nonInteractive) {
    client.stdout.write(
      `${JSON.stringify(
        {
          status: AGENT_STATUS.OK,
          issuer: { id: issuer.id, name: issuer.name },
          message: `Issuer ${issuer.id} deleted.`,
          next: [
            {
              command: getCommandNamePlain('kms ls'),
              when: 'List remaining issuers',
            },
          ],
        },
        null,
        2
      )}\n`
    );
    return 0;
  }

  printAlignedLabel('Deleted', issuer.name, { gutter: '✓' });
  printAlignedLabel('Issuer', issuer.id);
  printAlignedLabel('Team', contextName);

  return 0;
}
