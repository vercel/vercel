import chalk from 'chalk';
import stringWidth from 'string-width';
import type { CommandMode } from './mode';
import table from '../../util/output/table';
import type { Endpoint } from './endpoints';
import { formatAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import { wrapHelpText } from '../../util/output/help-format';
import type { NetworkContext, ProjectContext } from './context';

function formatRows(rows: Array<[string, string | null]>): string[] {
  const labelWidth = Math.max(...rows.map(([label]) => label.length + 1));

  return rows.map(([label, value]) =>
    formatAlignedLabel(label, remoteText(value ?? 'Unknown'), { labelWidth })
  );
}

function formatEnabled(value: boolean | null): string {
  if (value === null) {
    return 'Unknown';
  }

  return value ? 'Enabled' : 'Disabled';
}

export function formatContext(
  context: NetworkContext | ProjectContext,
  columns = 80
): string {
  const rows: Array<[string, string | null]> = [
    ['Team ID', context.teamId],
    ['projectId' in context ? 'Project Name' : 'Network Name', context.name],
  ];

  if ('networkId' in context) {
    rows.push(
      ['Network ID', context.networkId],
      ['Vercel region', context.vercelRegion],
      ['Status', context.status],
      ['AWS account ID', context.awsAccountId],
      ['AWS region', context.awsRegion],
      ['Principal ARN', context.teamPrincipalRoleArn]
    );

    return formatRows(rows).join('\n');
  }

  rows.push(
    ['Project ID', context.projectId],
    ['Advanced Networking', formatEnabled(context.staticIpsEnabled)]
  );

  const sections = [formatRows(rows).join('\n')];

  for (const region of context.regions) {
    let compatibility = 'Unknown';

    if (region.compatible !== null) {
      compatibility = region.compatible ? 'Compatible' : 'Incompatible';
    }

    sections.push(
      [
        `  ${chalk.bold(`Region ${remoteText(region.vercelRegion ?? 'unknown')}`)}`,
        ...formatRows([
          ['AWS account ID', region.awsAccountId],
          ['AWS region', region.awsRegion],
          ['Principal ARN', region.teamPrincipalRoleArn],
          ['Compatibility', compatibility],
        ]),
        ...(region.compatibilityReason
          ? ['', wrapHelpText(region.compatibilityReason, columns)]
          : []),
      ].join('\n')
    );
  }

  if (!context.regions.length) {
    sections.push('  No connected regions.');
  }

  return sections.join('\n\n');
}

export function formatEndpoint(endpoint: Endpoint): string {
  const rows: Array<[string, string | null]> = [
    ['Endpoint ID', endpoint.endpointId],
    ['Name', endpoint.name],
    ['Status', endpoint.status],
    ['Team ID', endpoint.teamId],
    ['Vercel region', endpoint.vercelRegion],
  ];

  if (endpoint.projectId) {
    rows.push(['Project ID', endpoint.projectId]);
  }

  const networkId = endpoint.networkId ?? endpoint.configurationId;
  if (!endpoint.projectId && networkId) {
    rows.push(['Network ID', networkId]);
  }

  if (endpoint.awsServiceName) {
    rows.push(['Service Name', endpoint.awsServiceName]);
  }

  if (typeof endpoint.vpcEndpointId === 'string') {
    rows.push(['AWS endpoint ID', endpoint.vpcEndpointId]);
  }

  if (endpoint.statusMessage) {
    rows.push(['Status detail', endpoint.statusMessage]);
  }

  rows.push(
    ['Created', new Date(endpoint.createdAt).toISOString()],
    ['Updated', new Date(endpoint.updatedAt).toISOString()]
  );

  const sections = [formatRows(rows).join('\n')];

  if (endpoint.awsDnsEntries?.length) {
    sections.push(
      [
        `  ${chalk.bold('AWS DNS entries')}`,
        ...endpoint.awsDnsEntries.map(value => `  ${remoteText(value)}`),
      ].join('\n')
    );
  }

  if (endpoint.privateDnsNames?.length) {
    sections.push(
      [
        `  ${chalk.bold('Private DNS names')}`,
        ...endpoint.privateDnsNames.map(value => `  ${remoteText(value)}`),
      ].join('\n')
    );
  }

  return sections.join('\n\n');
}

export function formatEndpointList(
  endpoints: Endpoint[],
  mode: Pick<CommandMode, 'stdoutIsTTY' | 'columns'>
): string {
  const headers = ['Endpoint ID', 'Name', 'Region', 'Status', 'Service Name'];
  const rows = endpoints.map(endpoint =>
    [
      endpoint.endpointId,
      endpoint.name,
      endpoint.vercelRegion,
      endpoint.status,
      endpoint.awsServiceName ?? '',
    ].map(value => String(value))
  );

  if (!mode.stdoutIsTTY) {
    return [headers, ...rows.map(row => row.map(formatTabSeparatedCell))]
      .map(row => row.join('\t'))
      .join('\n');
  }

  const displayRows = rows.map(row => row.map(value => remoteText(value)));

  const formatted = table([headers, ...displayRows]);

  if (
    formatted.split('\n').every(line => stringWidth(line) + 2 <= mode.columns)
  ) {
    return formatted
      .split('\n')
      .map(line => `  ${line}`.trimEnd())
      .join('\n');
  }

  return displayRows
    .map(([id, name, region, status, serviceName]) =>
      [
        `  Endpoint ID: ${id}`,
        `  Name: ${name}`,
        `  Region: ${region}  Status: ${status}`,
        `  Service Name: ${serviceName}`,
      ].join('\n')
    )
    .join('\n\n');
}

// Spreadsheets that import piped output evaluate a cell starting with one of
// these characters as a formula, and endpoint names are set by team members.
// Quote-aware importers strip leading double quotes before that check.
const FORMULA_PREFIX = /^"*[=+\-@]/;

function formatTabSeparatedCell(cell: string): string {
  const text = remoteText(cell.replace(/\t/g, '\\t'));

  if (!text) {
    return '-';
  }

  return FORMULA_PREFIX.test(text) ? `'${text}` : text;
}
