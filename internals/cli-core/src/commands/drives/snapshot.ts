import type { DriveSnapshotMetadata } from '@vercel/drives';
import bytes from 'bytes';
import output from '../../output-manager';
import type Client from '../../util/client';
import { writeJsonResult } from '../../util/json-output';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import { snapshotSubcommand } from './command';
import {
  isValidDriveName,
  parse,
  reportError,
  resolveProject,
  snapshotPath,
  snapshotRecoveryStep,
  usageError,
} from './shared';

export function snapshotCreateInputError(args: string[], project?: string) {
  const [driveName, snapshotName] = args;
  if (args.length !== 2) {
    return 'Specify the drive name and the snapshot name.';
  }
  if (!isValidDriveName(driveName) || !isValidDriveName(snapshotName)) {
    return 'Drive and snapshot names must have 1 to 64 letters, digits, underscores, or hyphens.';
  }
  if (project !== undefined && !project.trim()) {
    return '--project must be a non-empty project name or ID.';
  }
}

export default async function snapshot(client: Client, argv: string[]) {
  const { args, flags, telemetry } = parse(
    client,
    argv,
    snapshotSubcommand.options
  );
  const [driveName, snapshotName] = args;
  telemetry.trackCliArgumentDrive(driveName);
  telemetry.trackCliArgumentSnapshot(snapshotName);
  const inputError = snapshotCreateInputError(args, flags['--project']);
  if (inputError) return usageError(client, inputError);
  const project = await resolveProject(client, flags['--project']);
  if (typeof project === 'number') return project;

  output.spinner('Creating snapshot');
  try {
    const { snapshot } = await client.fetch<{
      snapshot: DriveSnapshotMetadata;
    }>(snapshotPath(driveName), {
      method: 'POST',
      accountId: project.org.id,
      body: { projectId: project.project.id, name: snapshotName },
      retry: { retries: 0 },
      redactUrl: true,
    });
    output.stopSpinner();
    if (client.jsonMode) {
      return writeJsonResult(client, { snapshot, outcome: 'created' });
    }
    printAlignedLabel('Created', remoteText(snapshot.name), { gutter: '✓' });
    printAlignedLabel('Project', remoteText(project.target));
    printAlignedLabel('Drive', remoteText(snapshot.driveName));
    printAlignedLabel('Region', remoteText(snapshot.region));
    printAlignedLabel('Size', bytes(snapshot.sizeBytes));
    if (!client.stdout.isTTY) {
      client.stdout.write(`${remoteText(snapshot.name)}\n`);
    }
    return 0;
  } catch (error) {
    return reportError(client, error, {
      action: 'create',
      name: driveName,
      snapshotName,
      projectTarget: project.target,
      mutation: true,
      recovery: snapshotRecoveryStep(client, project, driveName, snapshotName),
    });
  }
}
