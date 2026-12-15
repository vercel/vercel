import output from '../../output-manager';
import type Client from '../../util/client';
import { writeJsonResult } from '../../util/json-output';
import { snapshotForkSubcommand } from './command';
import {
  isValidDriveName,
  parse,
  printDrive,
  reportError,
  resolveProject,
  usageError,
  type DriveMetadata,
} from './shared';
import { resolveSnapshot, snapshotTargetPath } from './snapshot-target';

export default async function forkSnapshot(client: Client, argv: string[]) {
  const { args, flags, telemetry } = parse(
    client,
    argv,
    snapshotForkSubcommand.options
  );
  const [snapshotName, name] = args;
  const driveName = flags['--drive'];
  telemetry.trackCliArgumentSnapshot(snapshotName);
  telemetry.trackCliArgumentName(name);
  if (args.length !== 2) {
    return usageError(
      client,
      'Specify the snapshot name and the new drive name.'
    );
  }
  if (driveName === undefined) {
    return usageError(client, 'Specify the source drive with --drive <DRIVE>.');
  }
  if (
    !isValidDriveName(snapshotName) ||
    !isValidDriveName(name) ||
    !isValidDriveName(driveName)
  ) {
    return usageError(
      client,
      'Drive and snapshot names must have 1 to 64 letters, digits, underscores, or hyphens.'
    );
  }
  const project = await resolveProject(client, flags['--project']);
  if (typeof project === 'number') return project;
  const snapshot = await resolveSnapshot(
    client,
    project,
    driveName,
    snapshotName
  );
  if (typeof snapshot === 'number') return snapshot;

  output.spinner('Forking snapshot');
  try {
    const { drive } = await client.fetch<{ drive: DriveMetadata }>(
      snapshotTargetPath(project, snapshot.driveName, snapshot.name, '/fork'),
      {
        method: 'POST',
        accountId: project.org.id,
        body: { name },
        retry: { retries: 0 },
        redactUrl: true,
      }
    );
    output.stopSpinner();
    if (client.jsonMode) {
      return writeJsonResult(client, { drive, outcome: 'forked' });
    }
    printDrive(
      client,
      drive,
      project,
      'Forked',
      `${snapshot.driveName}/${snapshot.name}`
    );
    return 0;
  } catch (error) {
    return reportError(client, error, {
      action: 'fork',
      name: snapshot.driveName,
      snapshotName: snapshot.name,
      forkName: name,
      projectTarget: project.target,
      mutation: true,
    });
  }
}
