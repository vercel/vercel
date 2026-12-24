import ms from 'ms';
import type Client from '../client';
import { remoteText } from '../output/remote-text';
import table from '../output/table';
import { truncateEnd } from '../output/truncate';
import type {
  PageIntegrityConfig,
  PageIntegrityEnabledState,
  PageIntegrityResource,
} from './types';

// Matches the Monitoring and Blocking states on the dashboard's status bar.
export function getPageIntegrityEnabledState(
  config: PageIntegrityConfig
): PageIntegrityEnabledState {
  const paths = config.enabled ? config.enabledForPaths : [];
  return {
    monitoring: { enabled: paths.length > 0, paths },
    blocking: {
      enabled:
        config.enabled &&
        config.mode === 'enforce' &&
        config.enforcePercentage > 0,
      percentage: config.enforcePercentage,
      scope: config.enforcementScope,
    },
  };
}

export function formatMonitoring({
  monitoring,
}: PageIntegrityEnabledState): string {
  const count = monitoring.paths.length;
  if (!monitoring.enabled) return 'Disabled';
  return `${count} ${count === 1 ? 'path' : 'paths'}`;
}

export function formatBlocking({
  blocking,
}: PageIntegrityEnabledState): string {
  if (!blocking.enabled) return 'Disabled';
  const previewOnly = blocking.scope === 'preview';
  if (blocking.percentage < 100) {
    return `${blocking.percentage}%${previewOnly ? ' non-production' : ''}`;
  }
  return previewOnly ? 'Non-production' : 'Enabled';
}

export function formatStatus(
  status: string,
  modifiedBy?: string | null
): string {
  if (status === 'approved') {
    return modifiedBy === 'system:first-party-auto-approve'
      ? 'Auto-approved'
      : 'Approved';
  }
  if (status === 'pending') return 'Needs review';
  if (status === 'rejected') return 'Rejected';
  return status;
}

function formatLastSeen(client: Client, timestamp: number | undefined): string {
  if (timestamp === undefined) return '—';
  if (!client.stdout.isTTY) return new Date(timestamp).toISOString();
  const age = Date.now() - timestamp;
  if (age < 7 * 24 * 60 * 60 * 1000) return ms(Math.max(0, age));
  return new Date(timestamp).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function formatObservedIn(
  production?: boolean,
  preview?: boolean
): string {
  if (production && preview) return 'Both';
  if (production) return 'Production';
  if (preview) return 'Preview';
  return '—';
}

export function formatPageIntegrityTable(
  client: Client,
  collection: 'scripts' | 'headers' | 'connections',
  resources: PageIntegrityResource[]
): { rendered: string; empty: boolean } {
  const rows: string[][] = [
    collection === 'headers'
      ? ['Header', 'Value', 'Hash', 'Status', 'Last Seen']
      : [
          collection === 'scripts' ? 'URL' : 'Connection',
          'Status',
          'Observed In',
          'Last Seen',
        ],
  ];

  for (const resource of resources) {
    if (resource.kind === 'header') {
      for (const status of ['approved', 'rejected', 'pending'] as const) {
        for (const hash of resource[status]) {
          rows.push([
            resource.headerName,
            hash.value ?? '(absent)',
            // `sha256:` plus 12 hex characters. --json has the full hash.
            truncateEnd(hash.hash, 20, { omission: '…' }),
            formatStatus(status, 'modifiedBy' in hash ? hash.modifiedBy : null),
            formatLastSeen(
              client,
              'lastSeen' in hash ? hash.lastSeen : undefined
            ),
          ]);
        }
      }
    } else {
      rows.push([
        resource.id,
        formatStatus(resource.status, resource.modifiedBy),
        formatObservedIn(resource.seenInProduction, resource.seenInPreview),
        formatLastSeen(client, resource.lastSeen),
      ]);
    }
  }
  // A header group with no hashes adds no rows, so a non-empty page can
  // still have nothing to show.
  const empty = rows.length === 1;
  const sanitizedRows = rows.map(row => row.map(remoteText));
  if (client.stdout.isTTY) {
    return { rendered: empty ? '' : table(sanitizedRows), empty };
  }
  // The CLI's empty-state rule gives a pipe the header row even with no rows.
  return {
    rendered: sanitizedRows.map(row => row.join('\t')).join('\n'),
    empty,
  };
}
