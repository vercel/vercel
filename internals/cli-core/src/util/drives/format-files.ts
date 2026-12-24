import type { DriveFsStat } from './fs-stat';
import bytes from 'bytes';
import ms from 'ms';
import type Client from '../client';
import { remoteText } from '../output/remote-text';
import table from '../output/table';

export function formatDriveFileList(client: Client, entries: DriveFsStat[]) {
  const isTerminal = Boolean(client.stdout.isTTY);
  const rows = [
    ['Path', 'Type', 'Size', 'Modified'],
    ...entries.map(entry => [
      entry.path,
      entry.type,
      isTerminal ? formatSize(entry) : String(entry.size),
      isTerminal
        ? `${ms(Math.max(0, Date.now() - entry.mtime))} ago`
        : new Date(entry.mtime).toISOString(),
    ]),
  ].map(row => row.map(cell => remoteText(cell.replace(/\t/g, '\\t'))));
  if (isTerminal) return entries.length ? table(rows) : '';
  return rows.map(row => row.join('\t')).join('\n');
}

export function formatSize(entry: Pick<DriveFsStat, 'type' | 'size'>) {
  return entry.type === 'dir' ? '-' : bytes(entry.size);
}
