import plural from 'pluralize';
import type Client from '../../util/client';
import output from '../../output-manager';
import * as blob from '@vercel/blob';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { delSubcommand } from './command';
import { BlobDelTelemetryClient } from '../../util/telemetry/commands/blob/del';
import { printError } from '../../util/error';
import { getCommandName } from '../../util/pkg-name';
import { blobOpts, type BlobRWToken } from '../../util/blob/token';
import { canPrompt } from '../../util/can-prompt';
import { requireApproval } from '../../util/approval';

/** Above this many blobs, the preview counts the rest instead of listing them. */
const MAX_BLOBS_IN_PREVIEW = 5;

export default async function del(
  client: Client,
  argv: string[],
  auth: BlobRWToken
): Promise<number> {
  const telemetryClient = new BlobDelTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  const flagsSpecification = getFlagsSpecification(delSubcommand.options);

  let parsedArgs: ReturnType<typeof parseArguments<typeof flagsSpecification>>;
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  if (!parsedArgs.args.length) {
    printError(
      `Missing required arguments: ${getCommandName('blob delete urlOrPathname')}`
    );
    return 2;
  }

  const { args } = parsedArgs;
  const {
    '--if-match': ifMatch,
    '--yes': yes,
    '--confirm-name': confirmNames,
  } = parsedArgs.flags;

  telemetryClient.trackCliArgumentUrlsOrPathnames(args[0]);
  telemetryClient.trackCliOptionIfMatch(ifMatch);
  telemetryClient.trackCliOptionConfirmName(confirmNames);
  telemetryClient.trackCliFlagYes(yes);

  // Scripts have always deleted without a terminal and without `--yes`. Keep
  // that working until the next major, with a warning. Agents never take this
  // path: they need the approval below.
  const unconfirmedScript =
    !client.isAgent && !canPrompt(client) && !yes && confirmNames === undefined;

  if (unconfirmedScript) {
    output.warning(
      'Deleting blobs without a terminal will need --confirm-name in a future major version. Add --confirm-name <NAME> for each blob to keep this working.'
    );
  } else {
    const approval = await requireApproval(
      client,
      delSubcommand.consequence,
      // One name for each blob, however many times it was given.
      { kind: 'delete', ...describeBlobs([...new Set(args)]) },
      parsedArgs.flags
    );
    if (!approval.approved) {
      return approval.exitCode;
    }
  }

  try {
    output.debug('Deleting blob');

    output.spinner('Deleting blob');

    await blob.del(args, { ...blobOpts(auth), ifMatch });
  } catch (err) {
    output.error(`Error deleting blob: ${err}`);
    return 1;
  }

  output.stopSpinner();

  output.success('Blob deleted');

  return 0;
}

/**
 * What the approval names and previews: the one blob, or how many, with the
 * first few listed.
 */
function describeBlobs(targets: string[]) {
  const irreversible = 'This cannot be undone.';
  if (targets.length === 1) {
    const [target] = targets;
    return {
      noun: 'blob',
      target,
      effects: [`Deletes the blob ${target} and its data.`, irreversible],
    };
  }
  const shown = targets.slice(0, MAX_BLOBS_IN_PREVIEW);
  const rest = targets.length - shown.length;
  return {
    noun: plural('blob', targets.length, true),
    target: targets,
    effects: [
      ...shown.map(target => `Deletes the blob ${target}.`),
      ...(rest > 0 ? [`Deletes ${rest} more ${plural('blob', rest)}.`] : []),
      irreversible,
    ],
  };
}
