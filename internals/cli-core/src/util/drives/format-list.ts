import type { DriveMetadata, DriveSnapshotMetadata } from '@vercel/drives';
import bytes from 'bytes';
import ms from 'ms';
import type Client from '../client';
import { remoteText } from '../output/remote-text';
import table from '../output/table';

export function formatDriveList(client: Client, drives: DriveMetadata[]) {
  return formatRows(client, [
    [
      'Name',
      'Region',
      'Created',
      'Updated',
      'Size',
      'Attached Sandbox',
      'Attached Session',
    ],
    ...drives.map(drive => [
      drive.name,
      drive.region,
      timestamp(client, drive.createdAt),
      timestamp(client, drive.updatedAt),
      bytes(drive.maxSizeBytes),
      drive.currentSandboxName ?? '-',
      drive.currentSessionId ?? '-',
    ]),
  ]);
}

export function formatSnapshotList(
  client: Client,
  snapshots: DriveSnapshotMetadata[]
) {
  return formatRows(client, [
    ['Name', 'Region', 'Created', 'Size'],
    ...snapshots.map(snapshot => [
      snapshot.name,
      snapshot.region,
      timestamp(client, snapshot.createdAt),
      bytes(snapshot.sizeBytes),
    ]),
  ]);
}

function timestamp(client: Client, value: number) {
  return client.stdout.isTTY
    ? `${ms(Math.max(0, Date.now() - value))} ago`
    : new Date(value).toISOString();
}

function formatRows(client: Client, values: string[][]) {
  const rows = values.map(row => row.map(remoteText));
  if (client.stdout.isTTY) return rows.length > 1 ? table(rows) : '';
  return rows.map(row => row.join('\t')).join('\n');
}
