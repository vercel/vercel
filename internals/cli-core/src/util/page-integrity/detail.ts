import chalk from 'chalk';
import ms from 'ms';
import type Client from '../client';
import { ALIGNED_LABEL_WIDTH } from '../output/print-aligned-label';
import { remoteText } from '../output/remote-text';
import { formatObservedIn, formatStatus } from './format';
import type {
  PageIntegrityConnectSrcResource,
  PageIntegrityDecisionHistoryEntry,
  PageIntegrityHeaderPendingHash,
  PageIntegrityHeaderResource,
  PageIntegrityHeaderReviewedHash,
  PageIntegrityResource,
  PageIntegrityScriptResource,
  PageIntegrityStaticSignals,
} from './types';

type ReviewerLabel = (userId: string) => string;

const MAX_LIST_ITEMS = 5;

const sources: Record<string, string> = {
  'csp-report': 'CSP report',
  crawler: 'Crawler',
  'auto-imported': 'Auto-imported',
};

/** `2026-11-03 08:40 PST (2h ago)` on a TTY, ISO 8601 UTC otherwise. */
function formatDetailTimestamp(
  client: Client,
  timestamp: number,
  { age = true }: { age?: boolean } = {}
): string {
  const date = new Date(timestamp);
  if (!client.stdout.isTTY) return date.toISOString();
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'short',
    })
      .formatToParts(date)
      .map(part => [part.type, part.value])
  );
  const absolute = `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} ${parts.timeZoneName}`;
  if (!age) return absolute;
  const elapsed = Date.now() - timestamp;
  return elapsed < 1000
    ? `${absolute} (just now)`
    : `${absolute} (${ms(elapsed)} ago)`;
}

export function getReviewerIds(resource: PageIntegrityResource): string[] {
  if (resource.kind !== 'header') {
    return reviewHistory(resource).map(entry => entry.userId);
  }
  return [...resource.approved, ...resource.rejected].flatMap(hash => [
    ...(hash.modifiedBy ? [hash.modifiedBy] : []),
    ...(hash.decisionHistory ?? []).map(entry => entry.userId),
  ]);
}

// Some reviewed resources have no decision history, such as auto-approved
// ones. Show who last changed the status so an approved resource doesn't
// read "No reviews yet".
function reviewHistory(
  resource: PageIntegrityScriptResource | PageIntegrityConnectSrcResource
): PageIntegrityDecisionHistoryEntry[] {
  if (resource.decisionHistory?.length) return resource.decisionHistory;
  const { status, modifiedBy, modifiedAt } = resource;
  if (
    (status !== 'approved' && status !== 'rejected') ||
    !modifiedBy ||
    modifiedAt === null
  ) {
    return [];
  }
  return [
    {
      status,
      userId: modifiedBy,
      justification: resource.justification ?? '',
      hash: '',
      timestamp: modifiedAt,
    },
  ];
}

/** `jsonCommand` prints the whole resource, for lists cut off at 5 items. */
export function formatScriptDetail(
  client: Client,
  script: PageIntegrityScriptResource,
  reviewerLabel: ReviewerLabel,
  jsonCommand: string
): string[] {
  const lines = urlResourceRows(client, 'Script', script, jsonCommand);
  if (script.contentHash) {
    lines.push(row('Content Hash', remoteText(script.contentHash)));
  }
  lines.push(row('Source', formatSource(script.source)));
  if (script.staticSignals) {
    lines.push(
      '',
      heading('Signals'),
      ...signalRows(script.staticSignals, jsonCommand)
    );
  }
  lines.push(
    '',
    ...historyRows(client, 'script', reviewHistory(script), reviewerLabel)
  );
  return lines;
}

export function formatConnectionDetail(
  client: Client,
  connection: PageIntegrityConnectSrcResource,
  reviewerLabel: ReviewerLabel,
  jsonCommand: string
): string[] {
  const lines = urlResourceRows(client, 'Connection', connection, jsonCommand);
  const normalization = connection.normalization;
  if (normalization?.normalized) {
    const domain = normalization.appliedDomain;
    const rule = normalization.ruleSource === 'user' ? 'custom' : 'default';
    lines.push(
      row(
        'Normalized',
        domain ? `Yes, by the ${rule} ${remoteText(domain)} pattern` : 'Yes'
      )
    );
  }
  lines.push(row('Source', formatSource(connection.source)));
  lines.push(
    '',
    ...historyRows(
      client,
      'connection',
      reviewHistory(connection),
      reviewerLabel
    )
  );
  return lines;
}

export function formatHeaderDetail(
  client: Client,
  header: PageIntegrityHeaderResource,
  reviewerLabel: ReviewerLabel
): string[] {
  const total =
    header.pending.length + header.approved.length + header.rejected.length;
  const pending = header.pending.length;
  const lines = [
    row('Header', remoteText(header.headerName)),
    row(
      'Values',
      pending > 0
        ? `${total} (${pending} ${pending === 1 ? 'needs' : 'need'} review)`
        : String(total)
    ),
  ];
  for (const hash of header.pending) {
    lines.push(
      '',
      ...headerValueRows(hash, 'Needs review'),
      row('Seen', formatSeen(hash)),
      row('First Seen', formatDetailTimestamp(client, hash.firstSeen)),
      row('Last Seen', formatDetailTimestamp(client, hash.lastSeen)),
      ...(hash.sampleDeploymentId
        ? [row('Deployment ID', remoteText(hash.sampleDeploymentId))]
        : [])
    );
  }
  for (const status of ['approved', 'rejected'] as const) {
    for (const hash of header[status]) {
      lines.push(
        '',
        ...headerValueRows(hash, formatStatus(status, hash.modifiedBy)),
        ...reviewRows(client, status, hash, reviewerLabel)
      );
    }
  }
  return lines;
}

function headerValueRows(
  hash: { hash: string; value: string | null },
  status: string
): string[] {
  return [
    row('Value', hash.value === null ? '(absent)' : remoteText(hash.value)),
    row('Status', status),
    row('Hash', remoteText(hash.hash)),
  ];
}

function formatSeen(hash: PageIntegrityHeaderPendingHash): string {
  const count = hash.observationCount;
  const times = `${count.toLocaleString('en-US')} ${count === 1 ? 'time' : 'times'}`;
  return hash.samplePath
    ? `${times}, last on ${remoteText(hash.samplePath)}`
    : times;
}

// Header rows copy modifiedBy and modifiedAt onto every hash, so prefer the
// hash's own latest decision when it has one.
function reviewRows(
  client: Client,
  status: 'approved' | 'rejected',
  hash: PageIntegrityHeaderReviewedHash,
  reviewerLabel: ReviewerLabel
): string[] {
  // Match the dashboard: an approved value can have an older rejection in its
  // history, and that reviewer didn't approve it.
  const latest = (hash.decisionHistory ?? [])
    .filter(entry => entry.hash === hash.hash && entry.status === status)
    .sort((a, b) => b.timestamp - a.timestamp)[0];
  const userId = latest?.userId ?? hash.modifiedBy;
  const timestamp = latest?.timestamp ?? hash.modifiedAt;
  if (!userId) return [];
  const label = status === 'approved' ? 'Approved By' : 'Rejected By';
  const when =
    timestamp === null
      ? ''
      : ` on ${formatDetailTimestamp(client, timestamp, { age: false })}`;
  return [
    row(label, `${remoteText(reviewerLabel(userId))}${when}`),
    ...(latest?.justification
      ? [row('Justification', `"${remoteText(latest.justification)}"`)]
      : []),
  ];
}

function urlResourceRows(
  client: Client,
  label: 'Script' | 'Connection',
  resource: PageIntegrityScriptResource | PageIntegrityConnectSrcResource,
  jsonCommand: string
): string[] {
  let status = formatStatus(resource.status, resource.modifiedBy);
  if (resource.status === 'approved' && resource.approvalScope === 'preview') {
    status += ' (non-production only)';
  }
  return [
    row(label, remoteText(resource.id)),
    row('Status', remoteText(status)),
    row(
      'Observed In',
      formatObservedIn(resource.seenInProduction, resource.seenInPreview)
    ),
    ...(resource.seenOnPages?.length
      ? [listRow('Seen On', resource.seenOnPages, jsonCommand)]
      : []),
    row('First Seen', formatDetailTimestamp(client, resource.firstSeen)),
    row('Last Seen', formatDetailTimestamp(client, resource.lastSeen)),
  ];
}

function signalRows(
  signals: PageIntegrityStaticSignals,
  jsonCommand: string
): string[] {
  const list = (label: string, items: string[]) =>
    items.length ? [listRow(label, items, jsonCommand)] : [];
  const hosts = signals.destinationHosts;
  const rows = [
    ...list('Input Capture', signals.inputCapture),
    ...list('Network APIs', signals.networkApis),
    ...(signals.hasDynamicDestinations
      ? [
          hosts.length
            ? listRow(
                'Destinations',
                hosts,
                jsonCommand,
                ', plus dynamic destinations'
              )
            : row('Destinations', 'Dynamic destinations'),
        ]
      : list('Destinations', hosts)),
    ...list('Keywords', signals.targetingKeywords),
  ];
  return rows.length ? rows : ['  None detected.'];
}

function historyRows(
  client: Client,
  noun: string,
  history: PageIntegrityDecisionHistoryEntry[] = [],
  reviewerLabel: ReviewerLabel
): string[] {
  if (history.length === 0)
    return [heading('Review History'), '  No reviews yet.'];
  const entries = [...history].sort((a, b) => b.timestamp - a.timestamp);
  const times = entries.map(entry =>
    formatDetailTimestamp(client, entry.timestamp, { age: false })
  );
  const width = Math.max(...times.map(time => time.length));
  const lines = [heading('Review History')];
  entries.forEach((entry, index) => {
    const actor = remoteText(reviewerLabel(entry.userId));
    const qualifier =
      entry.source === 'script-approval-rule' ? ' [approval rule]' : '';
    lines.push(
      `  ${times[index].padEnd(width)}  ${actor} ${remoteText(entry.status)} this ${noun}${qualifier}`
    );
    if (entry.justification) {
      lines.push(`  ${''.padEnd(width)}  "${remoteText(entry.justification)}"`);
    }
  });
  return lines;
}

export function row(label: string, value: string): string {
  return `  ${label.padEnd(ALIGNED_LABEL_WIDTH)}${value}`;
}

export function heading(title: string): string {
  return `  ${chalk.bold(title)}`;
}

// The cli-ux guidelines cap a list in a detail view at 5 items, followed by
// the command that shows all of them.
function listRow(
  label: string,
  items: string[],
  jsonCommand: string,
  suffix = ''
): string {
  const shown = items.slice(0, MAX_LIST_ITEMS).map(remoteText).join(', ');
  const hidden = items.length - MAX_LIST_ITEMS;
  if (hidden <= 0) return row(label, `${shown}${suffix}`);
  return `${row(label, `${shown} and ${hidden} more${suffix}`)}\n${row('', chalk.cyan(jsonCommand))}`;
}

function formatSource(source: string): string {
  return sources[source] ?? remoteText(source);
}
