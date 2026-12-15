import { relative, resolve } from 'node:path';
import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { StreamReadError, saveStream } from '../../util/drives/save-stream';
import { writeJsonResult } from '../../util/json-output';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import { exportSubcommand } from './command';
import {
  driveFsPath,
  fileStep,
  isSnapshotId,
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

export default async function exportDrive(client: Client, argv: string[]) {
  const { args, flags, telemetry } = parse(
    client,
    argv,
    exportSubcommand.options
  );
  telemetry.trackCliArgumentDrive(args[0]);
  telemetry.trackCliArgumentPath(args[1]);
  const target = validateDriveArguments(client, args, { pathRequired: false });
  if (typeof target === 'number') return target;
  const since = validateSnapshot(
    client,
    '--since-snapshot',
    flags['--since-snapshot']
  );
  if (typeof since === 'number') return since;
  const pathArgs = target.path === '/' ? [] : [target.path];
  const retry = [
    'export',
    target.drive,
    ...pathArgs,
    ...(since ? ['--since-snapshot', since] : []),
  ];
  const destination = await validateOutput(client, flags, {
    name: `${target.drive}.tar`,
    archive: true,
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

  output.spinner('Exporting drive');
  let response: Response;
  try {
    // Each export takes a new snapshot, so a failed request isn't repeated.
    response = await client.fetch(
      driveFsPath(project, target.drive, 'export', {
        path: pathArgs[0],
        since,
        format: 'tar',
      }),
      {
        accountId: project.org.id,
        redactUrl: true,
        json: false,
        retry: { retries: 0 },
      }
    );
  } catch (error) {
    return reportFsError(client, error, {
      action: 'export',
      drive: target.drive,
      path: target.path,
      project,
      since,
    });
  }
  const snapshotId = response.headers.get('drive-snapshot');
  if (!snapshotId || !isSnapshotId(snapshotId)) {
    await response.body?.cancel().catch(() => undefined);
    return failure(
      client,
      AGENT_REASON.API_ERROR,
      `Failed to export drive ${target.drive}. The Vercel API didn't return a snapshot ID.`,
      1
    );
  }

  const incomplete = `Don't use snapshot ${snapshotId} as --since-snapshot.`;
  let path: string | undefined;
  let size: number | undefined;
  try {
    if (destination.type === 'stdout') {
      output.stopSpinner();
      if (
        !(await writeToStdout(
          client,
          responseStream(response),
          destination.raw
        ))
      ) {
        return failure(
          client,
          AGENT_REASON.INCOMPLETE_RESULTS,
          `The reader closed the archive of drive ${target.drive} before it ended. ${incomplete}`,
          1
        );
      }
    } else {
      size = await saveStream(responseStream(response), destination.path, {
        cwd: client.cwd,
        replace: Boolean(flags['--force']),
      });
      path = resolve(destination.path);
    }
  } catch (error) {
    if (destination.type === 'file' && !(error instanceof StreamReadError)) {
      const displayPath =
        relative(client.cwd, destination.path) || destination.path;
      return reportSaveError(client, error, { displayPath, retry, project });
    }
    output.debug(`Export failed: ${error}`);
    return failure(
      client,
      AGENT_REASON.NETWORK_ERROR,
      `The export of drive ${target.drive} stopped before it finished. ${incomplete}`,
      1
    );
  }
  output.stopSpinner();

  const next = fileStep(
    client,
    project,
    [
      'export',
      target.drive,
      ...pathArgs,
      '--since-snapshot',
      snapshotId,
      '--output',
      '<FILE>',
    ],
    'Export only the changes since this export'
  );
  if (client.jsonMode) {
    return writeJsonResult(client, {
      export: {
        drive: target.drive,
        path: target.path,
        snapshotId,
        sinceSnapshotId: since ?? null,
        size,
      },
      output: path,
      replaced: destination.type === 'file' && destination.replaces,
      outcome: 'exported',
      next: [next],
    });
  }
  printAlignedLabel(
    'Exported',
    path ? relative(client.cwd, path) || path : `drive ${target.drive}`,
    { gutter: '✓' }
  );
  if (destination.type === 'file' && destination.replaces) {
    printAlignedLabel('Replaced', 'the existing file');
  }
  printAlignedLabel('Snapshot', snapshotId);
  output.print(`\n  ${next.when}:\n    ${remoteText(next.command)}\n`);
  if (path && !client.stdout.isTTY) client.stdout.write(`${snapshotId}\n`);
  return 0;
}
