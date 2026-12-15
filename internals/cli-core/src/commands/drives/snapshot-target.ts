import type { DriveSnapshotMetadata } from '@vercel/drives';
import type Client from '../../util/client';
import {
  drivePath,
  isValidDriveName,
  reportError,
  type DriveProject,
} from './shared';

export function snapshotTargetPath(
  project: DriveProject,
  driveNameOrId: string,
  snapshotNameOrId: string,
  suffix = ''
) {
  return drivePath(
    project,
    driveNameOrId,
    `/snapshots/${encodeURIComponent(snapshotNameOrId)}${suffix}`
  );
}

export async function getSnapshot(
  client: Client,
  project: DriveProject,
  driveName: string,
  snapshotName: string
) {
  const { snapshot } = await client.fetch<{ snapshot: DriveSnapshotMetadata }>(
    snapshotTargetPath(project, driveName, snapshotName),
    { accountId: project.org.id, redactUrl: true }
  );
  if (
    !isValidDriveName(snapshot.driveName) ||
    !isValidDriveName(snapshot.name) ||
    snapshot.driveName.toLowerCase() !== driveName.toLowerCase() ||
    snapshot.name.toLowerCase() !== snapshotName.toLowerCase() ||
    snapshot.projectId !== project.project.id
  ) {
    throw new Error('The API returned a different snapshot.');
  }
  return snapshot;
}

export async function resolveSnapshot(
  client: Client,
  project: DriveProject,
  driveName: string,
  snapshotName: string
): Promise<DriveSnapshotMetadata | number> {
  try {
    return await getSnapshot(client, project, driveName, snapshotName);
  } catch (error) {
    return reportError(client, error, {
      action: 'find',
      name: driveName,
      snapshotName,
      projectTarget: project.target,
    });
  }
}
