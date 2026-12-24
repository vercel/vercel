import { posix, relative, resolve } from 'node:path';
import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { writeJsonResult } from '../../util/json-output';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { filesDownloadSubcommand } from './command';
import {
  driveFsPath,
  reportExistingFile,
  reportFsError,
  reportSaveError,
  responseStream,
  validateDriveArguments,
  validateOutput,
  validateSnapshot,
  writeToStdout,
} from './files-shared';
import { failure, parse, resolveProject } from './shared';
import { StreamReadError, saveStream } from '../../util/drives/save-stream';

export default async function filesDownload(client: Client, argv: string[]) {
  const { args, flags, telemetry } = parse(
    client,
    argv,
    filesDownloadSubcommand.options
  );
  telemetry.trackCliArgumentDrive(args[0]);
  telemetry.trackCliArgumentPath(args[1]);
  const target = validateDriveArguments(client, args, { pathRequired: true });
  if (typeof target === 'number') return target;
  const snapshot = validateSnapshot(client, '--snapshot', flags['--snapshot']);
  if (typeof snapshot === 'number') return snapshot;
  const retry = [
    'files',
    'download',
    target.drive,
    target.path,
    ...(snapshot ? ['--snapshot', snapshot] : []),
  ];
  const destination = await validateOutput(client, flags, {
    name: posix.basename(target.path),
    retry,
  });
  if (typeof destination === 'number') return destination;
  const project = await resolveProject(client, flags['--project']);
  if (typeof project === 'number') return project;
  const existing = reportExistingFile(client, flags, destination, {
    retry,
    project,
  });
  if (existing !== undefined) return existing;

  if (destination.type === 'file') output.spinner('Downloading file');
  let response: Response;
  try {
    response = await client.fetch(
      driveFsPath(project, target.drive, 'read', {
        path: target.path,
        ref: snapshot,
      }),
      { accountId: project.org.id, redactUrl: true, json: false }
    );
  } catch (error) {
    return reportFsError(client, error, {
      action: 'download',
      drive: target.drive,
      path: target.path,
      project,
      snapshot,
    });
  }

  if (destination.type === 'stdout') {
    try {
      await writeToStdout(client, responseStream(response), destination.raw);
      return 0;
    } catch (error) {
      return interrupted(client, error, target.path);
    }
  }

  const displayPath =
    relative(client.cwd, destination.path) || destination.path;
  let size: number;
  try {
    size = await saveStream(responseStream(response), destination.path, {
      cwd: client.cwd,
      replace: Boolean(flags['--force']),
    });
  } catch (error) {
    if (error instanceof StreamReadError) {
      return interrupted(client, error.cause, target.path);
    }
    return reportSaveError(client, error, { displayPath, retry, project });
  }
  output.stopSpinner();
  const path = resolve(destination.path);
  if (client.jsonMode) {
    return writeJsonResult(client, {
      file: {
        drive: target.drive,
        path: target.path,
        snapshot: snapshot ?? null,
        size,
        etag: response.headers.get('etag'),
      },
      output: path,
      replaced: destination.replaces,
      outcome: 'downloaded',
    });
  }
  printAlignedLabel('Downloaded', displayPath, { gutter: '✓' });
  if (destination.replaces) printAlignedLabel('Replaced', 'the existing file');
  if (!client.stdout.isTTY) client.stdout.write(`${path}\n`);
  return 0;
}

function interrupted(client: Client, error: unknown, path: string) {
  output.debug(`Download failed: ${error}`);
  return failure(
    client,
    AGENT_REASON.NETWORK_ERROR,
    `The download of ${path} stopped before it finished.`,
    1
  );
}
