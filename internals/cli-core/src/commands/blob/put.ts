import type Client from '../../util/client';
import output from '../../output-manager';
import * as blob from '@vercel/blob';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { putSubcommand } from './command';
import { statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { isErrnoException } from '@vercel/error-utils';
import { basename } from 'node:path';
import { getCommandName } from '../../util/pkg-name';
import chalk from 'chalk';
import { BlobPutTelemetryClient } from '../../util/telemetry/commands/blob/put';
import { printError } from '../../util/error';
import {
  getRenamedOption,
  reportRenamedOptionError,
} from '../../util/renamed-option';
import { parseAccessFlag } from '../../util/blob/access';
import { blobOpts, type BlobRWToken } from '../../util/blob/token';
import { validateTtlDays } from '../../util/blob/ttl';
import { readOnOffOption } from '../../util/on-off-option';

export default async function put(
  client: Client,
  argv: string[],
  auth: BlobRWToken
): Promise<number> {
  const telemetryClient = new BlobPutTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  const flagsSpecification = getFlagsSpecification(putSubcommand.options);
  let parsedArgs: ReturnType<typeof parseArguments<typeof flagsSpecification>>;
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const {
    flags,
    args: [filePath],
  } = parsedArgs;
  const {
    '--access': accessFlag,
    '--add-random-suffix': addRandomSuffix,
    '--pathname': pathnameFlag,
    '--content-type': contentType,
    '--cache-control-max-age': cacheControlMaxAge,
    '--ttl-days': ttlDays,
    '--if-match': ifMatch,
  } = flags;

  const ttlDaysError = validateTtlDays(ttlDays);
  if (ttlDaysError) {
    printError(ttlDaysError);
    return 2;
  }

  const force = getRenamedOption<boolean>(
    flags,
    '--force',
    '--allow-overwrite'
  );
  if ('error' in force) {
    return reportRenamedOptionError(client, force.error);
  }
  const allowOverwrite = force.value;

  const access = parseAccessFlag(accessFlag);
  if (!access) return 1;

  const multipart = readOnOffOption(client, flags, {
    on: '--multipart',
    off: '--no-multipart',
  });
  if ('error' in multipart) {
    output.error(multipart.error);
    return 2;
  }

  // Only track file path if one was provided
  if (filePath) {
    telemetryClient.trackCliArgumentPathToFile(filePath);
  }
  telemetryClient.trackCliOptionAccess(accessFlag);
  telemetryClient.trackCliFlagAddRandomSuffix(addRandomSuffix);
  telemetryClient.trackCliOptionPathname(pathnameFlag);
  telemetryClient.trackCliFlagMultipart(flags['--multipart']);
  telemetryClient.trackCliFlagNoMultipart(flags['--no-multipart']);
  telemetryClient.trackCliOptionContentType(contentType);
  telemetryClient.trackCliOptionCacheControlMaxAge(cacheControlMaxAge);
  telemetryClient.trackCliOptionTtlDays(ttlDays);
  telemetryClient.trackCliFlagForce(flags['--force']);
  telemetryClient.trackCliFlagAllowOverwrite(flags['--allow-overwrite']);
  telemetryClient.trackCliOptionIfMatch(ifMatch);

  let putBody: Readable;
  let pathname: string;

  if (!filePath) {
    // Check if stdin is a TTY (user is typing directly in terminal)
    if (client.stdin.isTTY) {
      output.error(
        `Missing input. Usage: ${chalk.cyan(
          `${getCommandName('blob put <file>')}`
        )} or pipe data: ${chalk.cyan('cat file.txt | vercel blob put --pathname <pathname>')}`
      );
      return 2;
    }

    // Reading from stdin - pathname is required
    if (!pathnameFlag) {
      output.error(
        `Missing pathname. When reading from stdin, you must specify --pathname. Usage: ${chalk.cyan(
          'cat file.txt | vercel blob put --pathname <pathname>'
        )}`
      );
      return 2;
    }

    putBody = process.stdin;
    pathname = pathnameFlag;
    telemetryClient.trackCliInputSourceStdin();
  } else {
    // Reading from file (existing logic)
    try {
      const stats = statSync(filePath);
      const isFile = stats.isFile();

      if (isFile) {
        // we first open the file so we can handle errors with promises
        const file = await open(filePath, 'r');
        putBody = file.createReadStream();
        pathname = pathnameFlag ?? basename(filePath);
      } else {
        output.error('Path to upload is not a file');
        return 1;
      }
    } catch (err) {
      output.debug(`Error reading file: ${err}`);

      if (isErrnoException(err)) {
        output.error(`File doesn't exist at '${filePath}'`);
        return 1;
      }

      output.error('Error while reading file');
      return 1;
    }
  }

  if (!pathname || !putBody) {
    output.error(
      `Missing pathname or input. Usage: ${chalk.cyan(
        `${getCommandName('blob put <file>')}`
      )} or ${chalk.cyan(
        `cat file.txt | ${getCommandName('blob put --pathname <pathname>')}`
      )}`
    );
    return 1;
  }

  let result: blob.PutBlobResult;
  try {
    output.debug('Uploading blob');

    output.spinner('Uploading blob');

    result = await blob.put(pathname, putBody, {
      ...blobOpts(auth),
      access,
      addRandomSuffix: addRandomSuffix ?? false,
      multipart: multipart.value ?? true,
      contentType,
      cacheControlMaxAge,
      ttlDays,
      // `--if-match` is a conditional overwrite. The SDK rejects it together
      // with `allowOverwrite: false`, and allows the overwrite when unset.
      allowOverwrite: allowOverwrite ?? (ifMatch ? undefined : false),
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
