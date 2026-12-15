import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import bytes from 'bytes';
import rawBody from 'raw-body';
import { isErrnoException } from '@vercel/error-utils';
import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { filesUploadSubcommand } from './command';
import {
  changeFlags,
  checkDestination,
  finishChange,
  reportChangeError,
  sendChange,
  validateChangeOptions,
} from './files-changes';
import { MAX_DRIVE_WRITE_BYTES, validateDriveArguments } from './files-shared';
import { failure, parse, resolveProject, usageError } from './shared';

const TOO_LARGE = 'is larger than 3.5 MiB, the most one upload takes.';

export default async function filesUpload(client: Client, argv: string[]) {
  const { args, flags, telemetry } = parse(
    client,
    argv,
    filesUploadSubcommand.options
  );
  telemetry.trackCliArgumentDrive(args[0]);
  telemetry.trackCliArgumentPath(args[1]);
  const target = validateDriveArguments(client, args, { pathRequired: true });
  if (typeof target === 'number') return target;
  if (target.path === '/') {
    return usageError(
      client,
      "Can't upload to the root of the drive. Pass a file path, such as /data/report.csv."
    );
  }
  const mode = flags['--mode'];
  if (mode !== undefined && !/^0?[0-7]{1,3}$/.test(mode)) {
    return usageError(
      client,
      '--mode must be permission bits in octal, such as 644 or 0755.'
    );
  }
  const options = validateChangeOptions(client, flags);
  if (typeof options === 'number') return options;
  const file = flags['--file'];
  if (!file) {
    return usageError(
      client,
      'Pass the local file to upload with --file <PATH>, or --file - for stdin.'
    );
  }
  if (file === '-' && client.stdin.isTTY) {
    return usageError(
      client,
      "Can't read the file from a terminal. Pipe it into stdin, or pass --file <PATH>."
    );
  }
  const content = await readContent(client, file);
  if (typeof content === 'number') return content;
  const project = await resolveProject(client, flags['--project']);
  if (typeof project === 'number') return project;

  const destination = await checkDestination(client, project, {
    action: 'upload to',
    drive: target.drive,
    path: target.path,
    force: Boolean(flags['--force']),
    allowDirectory: false,
    retry: [
      'files',
      'upload',
      target.drive,
      target.path,
      '--file',
      file === '-' ? file : resolve(client.cwd, file),
      ...(mode === undefined ? [] : ['--mode', mode]),
      ...changeFlags(options),
    ],
  });
  if (typeof destination === 'number') return destination;

  output.spinner('Uploading file');
  try {
    await sendChange(client, project, target.drive, 'write', {
      query: { path: target.path, mode, ifRevision: options.ifRevision },
      body: content,
      headers: { 'content-type': 'application/octet-stream' },
    });
  } catch (error) {
    return reportChangeError(client, error, {
      action: 'upload to',
      drive: target.drive,
      path: target.path,
      project,
    });
  }
  return finishChange(client, project, options, {
    drive: target.drive,
    outcome: 'uploaded',
    target: target.path,
    rows: [
      ['Size', `${bytes(content.length)} (${content.length} bytes)`],
      ...(mode === undefined ? [] : [['Mode', mode] as [string, string]]),
      ...(destination.replaced
        ? [['Replaced', 'the existing file'] as [string, string]]
        : []),
    ],
    result: {
      file: {
        drive: target.drive,
        path: target.path,
        size: content.length,
        mode: mode ?? null,
      },
      replaced: destination.replaced,
      ...(destination.warnings.length && { warnings: destination.warnings }),
    },
  });
}

/**
 * Reads the whole file before anything is sent, so a file that's too large
 * or can't be read changes nothing.
 */
async function readContent(
  client: Client,
  file: string
): Promise<Buffer | number> {
  if (file === '-') {
    try {
      return await rawBody(client.stdin, { limit: MAX_DRIVE_WRITE_BYTES });
    } catch (error) {
      if (isTooLarge(error)) {
        return failure(
          client,
          AGENT_REASON.INVALID_ARGUMENTS,
          `The file on stdin ${TOO_LARGE}`,
          1
        );
      }
      return failure(
        client,
        AGENT_REASON.STDIN_ERROR,
        "Couldn't read the file from stdin.",
        1
      );
    }
  }
  const path = resolve(client.cwd, file);
  try {
    const info = await stat(path);
    if (info.isDirectory()) {
      return failure(
        client,
        AGENT_REASON.INVALID_ARGUMENTS,
        `Can't upload ${file}. It's a directory.`,
        1
      );
    }
    if (!info.isFile()) {
      return failure(
        client,
        AGENT_REASON.INVALID_ARGUMENTS,
        `Can't upload ${file}. It isn't a regular file. Pipe it into --file - instead.`,
        1
      );
    }
    if (info.size > MAX_DRIVE_WRITE_BYTES) {
      return failure(
        client,
        AGENT_REASON.INVALID_ARGUMENTS,
        `${file} ${TOO_LARGE}`,
        1
      );
    }
    const content = await readFile(path);
    if (content.length > MAX_DRIVE_WRITE_BYTES) {
      return failure(
        client,
        AGENT_REASON.INVALID_ARGUMENTS,
        `${file} ${TOO_LARGE}`,
        1
      );
    }
    return content;
  } catch (error) {
    const code = isErrnoException(error) ? error.code : undefined;
    if (code === 'ENOENT') {
      return failure(
        client,
        AGENT_REASON.FILE_NOT_FOUND,
        `Couldn't find ${file}.`,
        1
      );
    }
    if (code === 'EACCES' || code === 'EPERM') {
      return failure(
        client,
        AGENT_REASON.PERMISSION_DENIED,
        `Can't read ${file}. Permission denied.`,
        1
      );
    }
    if (code === 'EISDIR') {
      return failure(
        client,
        AGENT_REASON.INVALID_ARGUMENTS,
        `Can't upload ${file}. It's a directory.`,
        1
      );
    }
    throw error;
  }
}

function isTooLarge(error: unknown) {
  return (
    typeof error === 'object' &&
    error !== null &&
    'type' in error &&
    error.type === 'entity.too.large'
  );
}
