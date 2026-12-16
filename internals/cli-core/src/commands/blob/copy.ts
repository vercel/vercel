import type Client from '../../util/client';
import { printError } from '../../util/error';
import output from '../../output-manager';
import * as blob from '@vercel/blob';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { copySubcommand } from './command';
import { BlobCopyTelemetryClient } from '../../util/telemetry/commands/blob/copy';
import { getCommandName } from '../../util/pkg-name';
import { parseAccessFlag } from '../../util/blob/access';
import { blobOpts, type BlobRWToken } from '../../util/blob/token';
import { validateTtlDays } from '../../util/blob/ttl';

export default async function copy(
  client: Client,
  argv: string[],
  auth: BlobRWToken
): Promise<number> {
  const telemetryClient = new BlobCopyTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  const flagsSpecification = getFlagsSpecification(copySubcommand.options);

  let parsedArgs: ReturnType<typeof parseArguments<typeof flagsSpecification>>;
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  if (!parsedArgs.args || parsedArgs.args.length < 2) {
    printError(
      `Missing required arguments: ${getCommandName(
        'blob copy fromUrlOrPathname toPathname'
      )}`
    );
    return 2;
  }

  const {
    args: [fromUrl, toPathname],
    flags: {
      '--access': accessFlag,
      '--add-random-suffix': addRandomSuffix,
      '--content-type': contentType,
      '--cache-control-max-age': cacheControlMaxAge,
      '--ttl-days': ttlDays,
      '--if-match': ifMatch,
    },
  } = parsedArgs;

  const ttlDaysError = validateTtlDays(ttlDays);
  if (ttlDaysError) {
    printError(ttlDaysError);
    return 2;
  }

  const access = parseAccessFlag(accessFlag);
  if (!access) return 1;

  telemetryClient.trackCliArgumentFromUrlOrPathname(fromUrl);
  telemetryClient.trackCliArgumentToPathname(toPathname);
  telemetryClient.trackCliOptionAccess(accessFlag);
  telemetryClient.trackCliFlagAddRandomSuffix(addRandomSuffix);
  telemetryClient.trackCliOptionContentType(contentType);
  telemetryClient.trackCliOptionCacheControlMaxAge(cacheControlMaxAge);
  telemetryClient.trackCliOptionTtlDays(ttlDays);
  telemetryClient.trackCliOptionIfMatch(ifMatch);

  let result: blob.PutBlobResult;
  try {
    output.debug('Copying blob');

    output.spinner('Copying blob');

    result = await blob.copy(fromUrl, toPathname, {
      ...blobOpts(auth),
      access,
      addRandomSuffix: addRandomSuffix ?? false,
      contentType,
      cacheControlMaxAge,
      ttlDays,
      ifMatch,
    });
  } catch (err) {
    printError(err);
    return 1;
  }

  output.stopSpinner();

  output.success(result.url);

  return 0;
}
