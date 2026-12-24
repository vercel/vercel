import chalk from 'chalk';
import stripAnsi from 'strip-ansi';
import type Client from '../../util/client';
import ellipsis from '../../util/output/ellipsis';
import {
  ALIGNED_LABEL_WIDTH,
  formatAlignedLabel,
} from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import table from '../../util/output/table';
import { quoteArg } from '../../util/flags/quote-arg';
import type { TemplateCatalogEntry } from './catalog-schema';

const MAX_LIST_ITEMS = 5;
const MAX_NAME_WIDTH = 40;
const MAX_FRAMEWORK_WIDTH = 24;

/** Remote text on one line, without the trailing line break some entries have. */
function text(value: string): string {
  return remoteText(value.trim());
}

/** At most five items, then `and N more`, joined for one row. */
function list(items: string[]): string {
  if (items.length <= MAX_LIST_ITEMS) return items.join(', ');
  const shown = items.slice(0, MAX_LIST_ITEMS).join(', ');
  return `${shown}, and ${items.length - MAX_LIST_ITEMS} more`;
}

/**
 * A template slug or ID the CLI can put in a suggested command. Catalog values
 * are remote text, so anything outside this grammar (spaces, `$`, quotes) is
 * never offered as a command.
 */
const TEMPLATE_SELECTOR = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

function deploySelector(
  entry: Pick<TemplateCatalogEntry, 'slug' | 'id'>
): string | undefined {
  return [entry.slug, entry.id].find(value => TEMPLATE_SELECTOR.test(value));
}

/**
 * Label/value rows aligned within their own block, so a long label (a project
 * name) widens that block's label column instead of touching its value. A row
 * without a value shows just its label.
 */
function alignedRows(pairs: Array<[string, string]>): string[] {
  const labelWidth = Math.max(
    ALIGNED_LABEL_WIDTH,
    ...pairs.map(([label]) => label.length + 2)
  );
  return pairs.map(([label, value]) =>
    value ? formatAlignedLabel(label, value, { labelWidth }) : `  ${label}`
  );
}

/**
 * The search results table for stdout. A terminal gets a borderless table
 * under the 2-character gutter; a non-TTY stdout gets tab-separated rows with
 * a header and no truncation, so `grep` and `cut` read it reliably.
 */
export function formatTemplatesTable(
  client: Client,
  templates: Pick<
    TemplateCatalogEntry,
    'slug' | 'name' | 'framework' | 'deployment'
  >[]
): string {
  const tty = Boolean(client.stdout.isTTY);
  const headers = ['Slug', 'Name', 'Framework', 'Deployable'];
  const rows = templates.map(entry => {
    const name = text(entry.name);
    const framework = text(entry.framework.join(', ')) || '-';
    return [
      text(entry.slug),
      tty ? ellipsis(name, MAX_NAME_WIDTH) : name,
      tty ? ellipsis(framework, MAX_FRAMEWORK_WIDTH) : framework,
      entry.deployment.eligible ? 'Yes' : 'No',
    ];
  });

  if (!tty) {
    return [headers, ...rows]
      .map(row => row.map(cell => stripAnsi(cell)).join('\t'))
      .join('\n');
  }

  return table([headers.map(header => chalk.bold(header)), ...rows], {
    hsep: 3,
  })
    .split('\n')
    .map(line => `  ${line}`.trimEnd())
    .join('\n');
}

/**
 * The detail view for `templates inspect`: the name and description, the
 * fields people act on, then the projects and the setup a deploy asks for.
 * The README (`overview`) and per-project commands are in `--json`.
 */
export function formatTemplateDetail(entry: TemplateCatalogEntry): string {
  const { manifest } = entry;
  const blocks: string[][] = [];

  blocks.push([
    `  ${chalk.bold(text(entry.name))}`,
    `  ${text(entry.description)}`,
  ]);

  const summary = [
    formatAlignedLabel('Slug', text(entry.slug)),
    formatAlignedLabel('ID', text(entry.id)),
    formatAlignedLabel('Source', text(manifest.source?.url ?? 'None')),
  ];
  if (entry.demoUrl)
    summary.push(formatAlignedLabel('Demo', text(entry.demoUrl)));
  summary.push(
    formatAlignedLabel('Deployable', entry.deployment.eligible ? 'Yes' : 'No')
  );
  if (!entry.deployment.eligible) {
    summary.push(
      ...entry.deployment.reasons.map(
        reason => `${' '.repeat(18)}${text(reason)}`
      )
    );
  }
  blocks.push(summary);

  if (manifest.projects.length) {
    blocks.push([
      '  Projects',
      // A project at the repository root shows just its name.
      ...alignedRows(
        manifest.projects.map(project => [
          text(project.name),
          project.rootDirectory && project.rootDirectory !== '.'
            ? text(project.rootDirectory)
            : '',
        ])
      ),
    ]);
  }

  const setup: Array<[string, string]> = [];
  if (manifest.requiredEnv.length) {
    setup.push(['Required values', text(list(manifest.requiredEnv))]);
  }
  if (manifest.resources.length) {
    setup.push([
      'Marketplace',
      text(
        list(
          manifest.resources.map(
            resource =>
              `${resource.key}: ${resource.integration ?? resource.group ?? 'select integration'}/${resource.product ?? 'select product'}`
          )
        )
      ),
    ]);
  }
  if (manifest.blobs?.length) {
    setup.push([
      'Blob',
      text(list(manifest.blobs.map(blob => `${blob.key}: ${blob.access}`))),
    ]);
  }
  if (manifest.connectors?.length) {
    setup.push([
      'Connect',
      text(
        list(
          manifest.connectors.map(
            connector =>
              `${connector.key}: ${connector.type} → ${connector.env}${connector.triggers ? ' (Production triggers)' : ''}`
          )
        )
      ),
    ]);
  }
  blocks.push([
    '  Setup',
    ...(setup.length ? alignedRows(setup) : ['  Nothing to configure']),
  ]);

  const selector = deploySelector(entry);
  if (entry.deployment.eligible && selector) {
    blocks.push([
      '  Deploy it:',
      `    vercel templates deploy ${quoteArg(selector)} --repo <OWNER/NAME>`,
    ]);
  }

  return `${blocks.map(block => block.join('\n')).join('\n\n')}\n`;
}

/**
 * The receipt after `templates deploy`, labeled with the environment the run
 * deployed to. A new run goes to Production, where the first project's URL is
 * the primary destination and carries the `▲` gutter; a resumed Preview run
 * is labeled Preview and gets no Production marker.
 */
export function formatDeployReceipt(
  template: string,
  result: {
    repository: string;
    runId: string;
    target: 'production' | 'preview';
    deployments: Array<{ project: string; url?: string }>;
  }
): string {
  const production = result.target === 'production';
  const environment = production ? 'Production' : 'Preview';
  const primary = production ? { gutter: '▲' } : {};
  const lines = [
    formatAlignedLabel('Deployed', text(template), { gutter: '✓' }),
    formatAlignedLabel('Repository', text(result.repository)),
  ];
  const urls = result.deployments.filter(deployment => deployment.url);
  if (urls.length === 1) {
    lines.push(
      formatAlignedLabel(environment, text(`https://${urls[0].url}`), primary)
    );
  } else if (urls.length > 1) {
    lines.push(
      '',
      `  ${environment}`,
      ...urls.map((deployment, index) =>
        formatAlignedLabel(
          text(deployment.project),
          text(`https://${deployment.url}`),
          index === 0 ? primary : {}
        )
      ),
      ''
    );
  }
  lines.push(formatAlignedLabel('Run', text(result.runId)));
  return `${lines.join('\n')}\n`;
}
