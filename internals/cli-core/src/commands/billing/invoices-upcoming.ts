import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import cmd from '../../util/output/cmd';
import { formatAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import { invoicesUpcomingSubcommand } from './command';
import * as api from './invoices-api';

/** `vercel billing invoices upcoming` reads estimates, not finalized invoices. */
export default async function upcoming(client: Client, argv: string[]) {
  const { name: usage, options } = invoicesUpcomingSubcommand;
  const parsed = api.parse(client, argv, options);
  if (typeof parsed === 'number') return parsed;
  if (parsed.args.length > 0) {
    return api.usageError(
      client,
      "Can't show upcoming invoices with positional arguments.",
      usage
    );
  }

  const owner = await api.resolveOwner(client);
  if (typeof owner === 'number') return owner;
  if (!owner.teamId) {
    return api.failure(
      client,
      AGENT_REASON.MISSING_SCOPE,
      "Can't show upcoming invoices without a team.",
      { command: 'upcoming --scope <TEAM>', when: 'Choose a team' },
      2
    );
  }

  let invoices: api.UpcomingInvoice[];
  try {
    if (!parsed.asJson) output.spinner('Fetching upcoming invoices');
    ({ data: invoices } = await api.fetchUpcomingInvoices(
      client,
      owner.teamId
    ));
    output.stopSpinner();
  } catch (err) {
    return api.reportUpcomingInvoiceError(client, err);
  }

  if (parsed.asJson) {
    client.stdout.write(
      `${JSON.stringify(
        {
          invoices: invoices.map(invoice => api.toInvoiceJson(invoice)),
          pagination: { next: null },
        },
        null,
        2
      )}\n`
    );
    return 0;
  }

  output.print(`${formatAlignedLabel('Team', owner.contextName)}\n\n`);
  if (invoices.length === 0) {
    output.print('  No upcoming invoices for this team.\n');
    return 0;
  }

  for (const invoice of invoices) {
    const amount = (value: string) =>
      remoteText(api.formatAmount(value, invoice.currency));
    const rows: Array<[string, string | null]> = [
      ['Invoice', 'Upcoming'],
      ['Scheduled', invoice.issuedAt && api.formatDate(invoice.issuedAt)],
      ['Subtotal', amount(invoice.subtotal)],
      ['Tax', invoice.tax && amount(invoice.tax)],
      ['Estimated Total', amount(invoice.total)],
    ];
    client.stdout.write(
      `${rows
        .flatMap(([label, value]) =>
          value === null ? [] : [formatAlignedLabel(label, value)]
        )
        .join('\n')}\n\n`
    );

    if (invoice.lineItems.length > 0) {
      const items = invoice.lineItems
        .slice(0, 5)
        .map(item => [
          remoteText(item.title || item.description),
          `${api.formatDate(item.periodStart)} to ${api.formatDate(item.periodEnd)}`,
          item.quantity.toLocaleString('en-US', { maximumFractionDigits: 6 }),
          amount(item.amount),
        ]);
      client.stdout.write(
        `${api.formatTable(
          ['Item', 'Period', 'Quantity', 'Amount'],
          items
        )}\n\n`
      );
      if (invoice.lineItems.length > 5) {
        const remaining = invoice.lineItems.length - 5;
        output.print(
          `  and ${remaining} more line ${remaining === 1 ? 'item' : 'items'}.\n\n  Read all line items:\n    ${cmd(api.invoicesCommand(client, 'upcoming --json'))}\n\n`
        );
      }
    }
  }
  output.print(
    '  Amounts are estimates and may change until the end of the billing period.\n'
  );
  return 0;
}
