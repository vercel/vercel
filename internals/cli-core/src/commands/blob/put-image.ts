import type Client from '../../util/client';
import output from '../../output-manager';
import * as blob from '@vercel/blob';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { putImageSubcommand } from './command';
import { statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { isErrnoException } from '@vercel/error-utils';
import { getCommandName } from '../../util/pkg-name';
import { BlobPutImageTelemetryClient } from '../../util/telemetry/commands/blob/put-image';
import { printError } from '../../util/error';
import {
  getRenamedOption,
  reportRenamedOptionError,
  withWarnings,
  type DeprecatedOptionWarning,
} from '../../util/renamed-option';
import { parseAccessFlag } from '../../util/blob/access';
import { blobOpts, type BlobRWToken } from '../../util/blob/token';
import { validateTtlDays } from '../../util/blob/ttl';

export default async function putImage(
  client: Client,
  argv: string[],
  auth: BlobRWToken,
  warnings: ReadonlyArray<DeprecatedOptionWarning | undefined> = []
): Promise<number> {
  const telemetryClient = new BlobPutImageTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  const flagsSpecification = getFlagsSpecification(putImageSubcommand.options);
  let parsedArgs: ReturnType<typeof parseArguments<typeof flagsSpecification>>;
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const {
    flags,
    args: [source],
  } = parsedArgs;
  const {
    '--access': accessFlag,
    '--width': width,
    '--quality': quality,
    '--format': formatFlag,
    '--pathname': pathnameFlag,
    '--add-random-suffix': addRandomSuffix,
    '--cache-control-max-age': cacheControlMaxAge,
    '--ttl-days': ttlDays,
    '--json': asJson,
  } = flags;

  const ttlDaysError = validateTtlDays(ttlDays);
  if (ttlDaysError) {
    printError(ttlDaysError);
    return 2;
  }

  const force = getRenamedOption<boolean>(
    flags,
    '--force',
    '--allow-overwrite',
    { json: asJson }
  );
  if ('error' in force) {
    return reportRenamedOptionError(client, force.error, { json: asJson });
  }
  const allowOverwrite = force.value;

  if (!source) {
    output.error(
      `Missing required argument. Usage: ${getCommandName(
        'blob put-image <file-or-url> --pathname <pathname> --width <pixels> --access <public|private>'
      )}`
    );
    return 2;
  }

  const isUrl = /^https?:\/\//i.test(source);

  const access = parseAccessFlag(accessFlag);
  if (!access) {
    return 1;
  }

  // Width, quality, and format are validated by the SDK and the API — the
  // CLI passes them through so the rules live in one place.
  const optimizeImage = {
    width,
    quality,
    format: formatFlag,
  } as blob.OptimizeImageOptions;
  const format = optimizeImage.format;

  if (!pathnameFlag) {
    output.error(
      'Missing required --pathname option. Set the pathname to store the optimized image at in the Blob store.'
    );
    return 1;
  }
  const pathname = pathnameFlag;

  telemetryClient.trackCliArgumentPathToFileOrUrl(source);
  telemetryClient.trackCliOptionAccess(accessFlag);
  telemetryClient.trackCliOptionWidth(width);
  telemetryClient.trackCliOptionQuality(quality);
  telemetryClient.trackCliOptionFormat(formatFlag);
  telemetryClient.trackCliOptionPathname(pathnameFlag);
  telemetryClient.trackCliFlagAddRandomSuffix(addRandomSuffix);
  telemetryClient.trackCliFlagForce(flags['--force']);
  telemetryClient.trackCliFlagAllowOverwrite(flags['--allow-overwrite']);
  telemetryClient.trackCliOptionCacheControlMaxAge(cacheControlMaxAge);
  telemetryClient.trackCliOptionTtlDays(ttlDays);
  telemetryClient.trackCliFlagJson(asJson);

  if (!auth.success || auth.kind !== 'oidc') {
    output.error(
      `Image optimization requires OIDC credentials. Pass --oidc-token and --store, or set the VERCEL_OIDC_TOKEN and BLOB_STORE_ID environment variables (available in .env.local after ${getCommandName('env pull')}).`
    );
    return 1;
  }

  const commonOptions = {
    ...blobOpts(auth),
    access,
    optimizeImage,
    addRandomSuffix: addRandomSuffix ?? false,
    allowOverwrite: allowOverwrite ?? false,
    cacheControlMaxAge,
    ttlDays,
  };

  let result: blob.PutBlobResult;
  try {
    output.debug('Optimizing and uploading image');
    output.spinner('Optimizing and uploading image');

    if (isUrl) {
      result = await blob.putImage(pathname, new URL(source), commonOptions);
    } else {
      let putBody: Readable;
      try {
        const stats = statSync(source);
        if (!stats.isFile()) {
          output.stopSpinner();
          output.error('Path to optimize is not a file');
          return 1;
        }
        // we first open the file so we can handle errors with promises
        const file = await open(source, 'r');
        putBody = file.createReadStream();
      } catch (err) {
        output.stopSpinner();
        output.debug(`Error reading file: ${err}`);
        if (isErrnoException(err)) {
          output.error(`File doesn't exist at '${source}'`);
          return 1;
        }
        output.error('Error while reading file');
        return 1;
      }

      result = await blob.putImage(pathname, putBody, commonOptions);
    }
  } catch (err) {
    output.stopSpinner();
    printError(err);
    return 1;
  }

  output.stopSpinner();

  // The optimizer keeps the original image when the "optimized" output would
  // be larger; the stored content type is the only client-visible signal.
  const storedMimeType = result.contentType.split(';')[0].trim().toLowerCase();
  if (format && storedMimeType !== `image/${format}`) {
    output.warn(
      `The image was not converted to ${format}: it was stored unchanged as ${storedMimeType}. This usually means the optimized output would have been larger than the source image. Try a lower --quality.`
    );
  }

  if (asJson) {
    client.stdout.write(
      `${JSON.stringify(
        withWarnings(
          {
            url: result.url,
            downloadUrl: result.downloadUrl,
            pathname: result.pathname,
            contentType: result.contentType,
          },
          [...warnings, force.warning]
        ),
        null,
        2
      )}\n`
    );
  } else {
    client.stdout.write(`${result.url}\n`);
  }

  return 0;
}
