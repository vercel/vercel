import type Client from '../../util/client';
import output from '../../output-manager';
import * as blob from '@vercel/blob';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { getSubcommand } from './command';
import { getCommandName } from '../../util/pkg-name';
import { BlobGetTelemetryClient } from '../../util/telemetry/commands/blob/get';
import { printError } from '../../util/error';
import { parseAccessFlag } from '../../util/blob/access';
import { blobOpts, type BlobRWToken } from '../../util/blob/token';
import { createWriteStream } from 'node:fs';
import { lstat, rename, rm, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import { pipeline } from 'node:stream/promises';
import bytes from 'bytes';

export default async function get(
  client: Client,
  argv: string[],
  auth: BlobRWToken
): Promise<number> {
  const telemetryClient = new BlobGetTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  const flagsSpecification = getFlagsSpecification(getSubcommand.options);
  let parsedArgs: ReturnType<typeof parseArguments<typeof flagsSpecification>>;
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const {
    flags,
    args: [urlOrPathname],
  } = parsedArgs;
  const {
    '--access': accessFlag,
    '--output': outputPath,
    '--if-none-match': ifNoneMatch,
  } = flags;

  if (!urlOrPathname) {
    output.error(
      `Missing required argument. Usage: ${getCommandName('blob get <urlOrPathname>')}`
    );
    return 2;
  }

  const access = parseAccessFlag(accessFlag);
  if (!access) return 1;

  telemetryClient.trackCliArgumentUrlOrPathname(urlOrPathname);
  telemetryClient.trackCliOptionAccess(accessFlag);
  telemetryClient.trackCliOptionOutput(outputPath);
  telemetryClient.trackCliOptionIfNoneMatch(ifNoneMatch);

  try {
    output.debug('Downloading blob');

    if (outputPath) {
      output.spinner('Downloading blob');
    }

    const result = await blob.get(urlOrPathname, {
      ...blobOpts(auth),
      access,
      ifNoneMatch,
    });

    if (result && result.statusCode === 304) {
      output.log('Not modified (304)');
      return 0;
    }

    if (!result || !result.stream) {
      output.error(`Blob not found: ${urlOrPathname}`);
      return 1;
    }

    if (outputPath) {
      const { directory, name, mode } =
        await validateDownloadDestination(outputPath);
      const tempPath = join(
        directory,
        `.${name}.${randomBytes(6).toString('hex')}.tmp`
      );

      try {
        const nodeStream = Readable.fromWeb(
          result.stream as NodeWebReadableStream
        );
        await pipeline(
          nodeStream,
          createWriteStream(tempPath, { flags: 'wx', mode })
        );
        await rename(tempPath, outputPath);
      } catch (err) {
        await rm(tempPath, { force: true });
        throw err;
      }

      output.stopSpinner();

      const sizeInfo = result.blob.size ? ` (${bytes(result.blob.size)})` : '';
      const typeInfo = result.blob.contentType
        ? `, ${result.blob.contentType}`
        : '';
      output.success(`Saved to ${outputPath}${sizeInfo}${typeInfo}`);
    } else {
      const nodeStream = Readable.fromWeb(
        result.stream as NodeWebReadableStream
      );
      await pipeline(nodeStream, client.stdout, { end: false });
    }
  } catch (err) {
    output.stopSpinner();
    printError(err);
    return 1;
  }

  return 0;
}

async function validateDownloadDestination(
  outputPath: string
): Promise<{ directory: string; name: string; mode?: number }> {
  const directory = dirname(outputPath);
  const parent = await stat(directory).catch(() => null);
  if (!parent?.isDirectory()) {
    throw new Error(`Output directory does not exist: ${directory}`);
  }
  const existing = await lstat(outputPath).catch(() => null);
  if (existing?.isSymbolicLink()) {
    throw new Error(
      `Refusing to write through the symbolic link at ${outputPath}. Remove it or pass another --output path.`
    );
  }
  if (existing && !existing.isFile()) {
    throw new Error(`Output path is not a regular file: ${outputPath}`);
  }
  return {
    directory,
    name: basename(outputPath),
    mode: existing ? existing.mode & 0o777 : undefined,
  };
}
