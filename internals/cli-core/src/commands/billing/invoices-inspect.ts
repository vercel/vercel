import type Client from '../../util/client';
import output from '../../output-manager';
import cmd from '../../util/output/cmd';
import { formatAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import { invoicesInspectSubcommand } from './command';
import * as api from './invoices-api';

/** `vercel billing invoices inspect <invoice>` */
export default async function inspect(client: Client, argv: string[]) {
  const { name: usage, options } = invoicesInspectSubcommand;
  const parsed = api.parse(client, argv, options);
  if (typeof parsed === 'number') return parsed;
  const { args, asJson, telemetry } = parsed;
  const invoiceId = api.invoiceIdArg(client, args, usage);
  if (typeof invoiceId === 'number') return invoiceId;
  telemetry.trackCliArgumentInvoice(invoiceId);

  const owner = await api.resolveOwner(client);
  if (typeof owner === 'number') return owner;

  let invoice: api.Invoice;
  try {
    if (!asJson) output.spinner(`Fetching invoice ${invoiceId}`);
    invoice = await api.fetchInvoice(client, owner.teamId, invoiceId);
    output.stopSpinner();
  } catch (err) {
    return api.reportInvoiceError(client, err, invoiceId, owner.contextName);
  }

  if (asJson) {
    const result = { invoice: api.toInvoiceJson(invoice) };
    client.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }

  const amount = (value: string) => api.formatAmount(value, invoice.currency);
  const paidAt = invoice.statusTransitions.paidAt;
  const amountDue = Number(invoice.amountRemaining) > 0;
  const rows: Array<[string, string | null]> = [
    ['Invoice', invoice.invoiceNumber && remoteText(invoice.invoiceNumber)],
    ['Status', api.formatInvoiceStatus(invoice)],
    ['Issued', api.formatDate(invoice.issuedAt ?? invoice.createdAt)],
    ['Due', invoice.dueDate && api.formatDate(invoice.dueDate)],
    ['Paid', paidAt && api.formatDate(paidAt)],
    ['Subtotal', amount(invoice.subtotal)],
    ['Tax', invoice.tax && amount(invoice.tax)],
    ['Total', amount(invoice.total)],
    ['Amount Due', amountDue ? amount(invoice.amountRemaining) : null],
    ['Invoice ID', invoice.id],
  ];
  const details = rows.flatMap(([label, value]) =>
    value ? [formatAlignedLabel(label, value)] : []
  );
  client.stdout.write(`${details.join('\n')}\n\n`);

  if (invoice.lineItems.length > 0) {
    const lineItems = invoice.lineItems.map(item => [
      remoteText(item.title || item.description),
      `${api.formatDate(item.periodStart)} to ${api.formatDate(item.periodEnd)}`,
      item.quantity.toLocaleString('en-US', { maximumFractionDigits: 6 }),
      amount(item.amount),
    ]);
    const headers = ['Item', 'Period', 'Quantity', 'Amount'];
    client.stdout.write(`${api.formatTable(headers, lineItems)}\n\n`);
  }

  if (invoice.pdfDownloadUrl) {
    const download = api.invoicesCommand(client, `download ${invoice.id}`);
    output.print(`  Download the PDF:\n    ${cmd(download)}\n`);
  }
  return 0;
}
