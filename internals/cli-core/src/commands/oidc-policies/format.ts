import chalk from 'chalk';
import plural from 'pluralize';
import type Client from '../../util/client';
import formatDate from '../../util/format-date';
import { findAppById, type OidcPolicy } from '../../util/oidc-policies/api';
import { formatAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import table from '../../util/output/table';
import { truncateEnd } from '../../util/output/truncate';
import strlen from '../../util/strlen';
import { step } from './shared';

/** The cli-ux guidelines cap a list in a detail view or receipt at 5 items. */
const MAX_LISTED = 5;

export function formatApp(policy: OidcPolicy): string {
  return findAppById(policy.appId)?.slug ?? remoteText(policy.appId);
}

/** Turborepo CLI policies apply to the whole team, so they have no projects. */
function hasProjects(policy: OidcPolicy): boolean {
  return findAppById(policy.appId)?.slug !== 'turborepo-cli';
}

/**
 * The permissions the policy grants. For Vercel CLI the API derives them from
 * the commands, so they show what the commands actually allow.
 */
function permissionList(policy: OidcPolicy): string[] {
  const { permissions } = policy;
  if (permissions.length === 1 && permissions[0] === '*') return ['all'];
  return permissions.map(remoteText);
}

/** The project IDs, or `undefined` when the policy applies to every project. */
function projectIds(policy: OidcPolicy): string[] | undefined {
  const ids = policy.resources?.projectIds;
  if (!ids || ids.includes('*')) return undefined;
  return ids.map(remoteText);
}

function formatClaims(policy: OidcPolicy): string[] {
  return policy.claims.map(
    claim =>
      `${remoteText(claim.name)}=${claim.values
        .map(v => `${remoteText(v.value)}${v.wildcards ? ' (wildcard)' : ''}`)
        .join(', ')}`
  );
}

export function formatName(policy: OidcPolicy): string {
  return policy.name ? remoteText(policy.name) : '-';
}

/**
 * One value per line under the label. Past 5, the rest are counted and the
 * command that shows all of them follows.
 */
function listRows(label: string, items: string[], seeAll: string): string[] {
  if (items.length === 0) return [formatAlignedLabel(label, 'none')];
  const shown = items.slice(0, MAX_LISTED);
  const rows = shown.map((item, i) =>
    formatAlignedLabel(i === 0 ? label : '', item)
  );
  const hidden = items.length - shown.length;
  if (hidden > 0) {
    rows.push(formatAlignedLabel('', `and ${hidden} more`));
    rows.push(formatAlignedLabel('', chalk.cyan(seeAll)));
  }
  return rows;
}

/** What the policy lets a workload do: its commands, permissions, and projects. */
function accessRows(client: Client, policy: OidcPolicy): string[] {
  const seeAll = step(
    client,
    ['inspect', policy.policyId, '--json'],
    'See all of them'
  ).command;
  const ids = projectIds(policy);
  const projects = ids
    ? listRows('Projects', ids, seeAll)
    : [formatAlignedLabel('Projects', 'all')];
  return [
    ...(policy.commands?.length
      ? listRows('Commands', policy.commands.map(remoteText), seeAll)
      : []),
    ...listRows('Permissions', permissionList(policy), seeAll),
    ...(hasProjects(policy) ? projects : []),
  ];
}

export function formatPolicyDetails(
  client: Client,
  policy: OidcPolicy
): string {
  const [firstClaim = '-', ...otherClaims] = formatClaims(policy);
  return [
    formatAlignedLabel('Name', formatName(policy)),
    formatAlignedLabel('OIDC Policy ID', policy.policyId),
    formatAlignedLabel('App', formatApp(policy)),
    formatAlignedLabel('Issuer', remoteText(policy.issuerUrl)),
    formatAlignedLabel('Claims', firstClaim),
    ...otherClaims.map(claim => formatAlignedLabel('', claim)),
    ...accessRows(client, policy),
    formatAlignedLabel('Created', formatDate(policy.createdAt)),
    formatAlignedLabel('Updated', formatDate(policy.updatedAt)),
  ].join('\n');
}

/**
 * What a mutation receipt shows. Claims can name private repositories and
 * people, and receipts end up in CI logs, so they stay in `inspect`.
 */
export function formatPolicyReceipt(
  client: Client,
  policy: OidcPolicy
): string {
  return [
    formatAlignedLabel('Name', formatName(policy)),
    formatAlignedLabel('OIDC Policy ID', policy.policyId),
    formatAlignedLabel('App', formatApp(policy)),
    formatAlignedLabel('Issuer', remoteText(policy.issuerUrl)),
    ...accessRows(client, policy),
  ].join('\n');
}

/** A short table cell: the one value, or a count of several. */
function summarize(items: string[], noun: string): string {
  return items.length === 1 ? items[0] : plural(noun, items.length, true);
}

function accessCell(policy: OidcPolicy): string {
  if (policy.commands?.length) {
    return summarize(policy.commands.map(remoteText), 'command');
  }
  return summarize(permissionList(policy), 'permission');
}

function projectsCell(policy: OidcPolicy): string {
  if (!hasProjects(policy)) return '-';
  const ids = projectIds(policy);
  if (!ids) return 'all';
  return ids.length === 0 ? 'none' : plural('project', ids.length, true);
}

function issuerCell(policy: OidcPolicy): string {
  try {
    return remoteText(new URL(policy.issuerUrl).host);
  } catch {
    return remoteText(policy.issuerUrl);
  }
}

const HEADERS = [
  'Name',
  'OIDC Policy ID',
  'App',
  'Issuer',
  'Access',
  'Projects',
];
const NAME = 0;
const ISSUER = 3;
const MIN_NAME_WIDTH = 12;
const INDENT = 2;
const HSEP = 3;

/**
 * The policies table for stdout. A terminal gets an aligned table that fits
 * its width: Issuer, which only helps recognize a row, is dropped first, then
 * Name is cut with `…`. When the ID, app, access, and projects still don't fit,
 * each policy gets a block of its own. A stdout that is not a terminal gets
 * tab-separated rows with a header and every value in full, so `grep` and
 * `cut` see six cells.
 */
export function formatPolicyTable(
  client: Client,
  policies: OidcPolicy[]
): string {
  if (!client.stdout.isTTY) {
    return [
      HEADERS,
      ...policies.map(policy => [
        formatName(policy),
        policy.policyId,
        formatApp(policy),
        remoteText(policy.issuerUrl),
        policy.commands?.length
          ? policy.commands.map(remoteText).join(', ')
          : permissionList(policy).join(', '),
        hasProjects(policy) ? (projectIds(policy)?.join(', ') ?? 'all') : '-',
      ]),
    ]
      .map(row => row.map(cell => cell.replace(/\t/g, '\\t') || '-').join('\t'))
      .join('\n');
  }

  const rows = policies.map(policy => [
    formatName(policy),
    policy.policyId,
    formatApp(policy),
    issuerCell(policy),
    accessCell(policy),
    projectsCell(policy),
  ]);
  const columns = fitColumns(client.stdout.columns ?? 80, rows);
  if (!columns) return formatPolicyRecords(rows);

  const fitted = [HEADERS, ...rows].map(row =>
    columns.map(({ index, width }) =>
      truncateEnd(row[index], width, { omission: '…' })
    )
  );
  fitted[0] = fitted[0].map(header => chalk.bold(header));
  return table(fitted, { hsep: HSEP })
    .replace(/^/gm, ' '.repeat(INDENT))
    .replace(/ +$/gm, '');
}

/**
 * The columns to show and the width of each, or `undefined` when the ID, app,
 * access, and projects don't fit even with Name at its narrowest.
 */
function fitColumns(
  available: number,
  rows: string[][]
): Array<{ index: number; width: number }> | undefined {
  const natural = HEADERS.map((header, i) =>
    Math.max(strlen(header), ...rows.map(row => strlen(row[i])))
  );
  const all = HEADERS.map((_, i) => i);
  for (const shown of [all, all.filter(i => i !== ISSUER)]) {
    const others = shown
      .filter(i => i !== NAME)
      .reduce((sum, i) => sum + natural[i], 0);
    const nameWidth = Math.min(
      natural[NAME],
      available - INDENT - HSEP * (shown.length - 1) - others
    );
    if (
      nameWidth === natural[NAME] ||
      (shown.length < all.length && nameWidth >= MIN_NAME_WIDTH)
    ) {
      return shown.map(index => ({
        index,
        width: index === NAME ? nameWidth : natural[index],
      }));
    }
  }
  return undefined;
}

/** One block per policy, for a terminal too narrow for the table. */
function formatPolicyRecords(rows: string[][]): string {
  return rows
    .map(([name, id, app, , access, projects]) =>
      [
        `  ${chalk.bold(name)}`,
        `  ${id}`,
        `  ${[app, access, projects === '-' ? '' : `projects: ${projects}`]
          .filter(Boolean)
          .join('  ')}`,
      ].join('\n')
    )
    .join('\n\n');
}
