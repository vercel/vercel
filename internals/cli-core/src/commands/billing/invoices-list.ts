import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { isAPIError } from '../../util/errors-ts';
import { quoteArg } from '../../util/flags/quote-arg';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import {
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  printNextPageCommand,
} from '../../util/pagination';
import { INVOICE_STATUSES, invoicesListSubcommand } from './command';
import * as api from './invoices-api';

/**
 * `--next` wraps the API's cursor with the statuses it was made for, so the
 * next page can't be fetched with different filters.
 */
interface InvoicesCursor {
  cursor: string;
  statuses: api.InvoiceStatus[];
}

function encodeCursor(cursor: InvoicesCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

function decodeCursor(value: string): InvoicesCursor | undefined {
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString());
    const isValid =
      typeof decoded?.cursor === 'string' &&
      Array.isArray(decoded.statuses) &&
      decoded.statuses.every((status: string) =>
        (INVOICE_STATUSES as readonly string[]).includes(status)
      );
    return isValid ? decoded : undefined;
  } catch {
    return undefined;
  }
}

/** `vercel billing invoices list` */
export default async function list(client: Client, argv: string[]) {
  const { name: usage, options } = invoicesListSubcommand;
  const parsed = api.parse(client, argv, options);
  if (typeof parsed === 'number') return parsed;
  const { args, flags, asJson } = parsed;
  if (args.length > 0) {
    return api.usageError(client, 'Expected no arguments.', usage);
  }

  const statusFlags = ((flags['--status'] ?? []) as string[]).map(status =>
    status.toLowerCase()
  );
  const invalidStatus = statusFlags.find(
    status => !(INVOICE_STATUSES as readonly string[]).includes(status)
  );
  if (invalidStatus !== undefined) {
    return api.usageError(
      client,
      `--status must be one of ${INVOICE_STATUSES.join(', ')}.`,
      usage
    );
  }

  const includeAll = flags['--all'] === true;
  if (includeAll && statusFlags.length > 0) {
    return api.usageError(client, "Can't use --status with --all.", usage);
  }

  const requestedLimit = flags['--limit'] ?? DEFAULT_LIST_LIMIT;
  if (!Number.isInteger(requestedLimit) || requestedLimit < 1) {
    return api.usageError(
      client,
      '--limit must be a whole number of at least 1.',
      usage
    );
  }
  const limit = Math.min(requestedLimit, MAX_LIST_LIMIT);
  const warnings =
    requestedLimit > MAX_LIST_LIMIT
      ? [
          {
            reason: AGENT_REASON.LIMIT_CLAMPED,
            message: `--limit is at most ${MAX_LIST_LIMIT}. Showing ${MAX_LIST_LIMIT} invoices.`,
          },
        ]
      : [];

  let start: InvoicesCursor | undefined;
  if (flags['--next'] !== undefined) {
    start = decodeCursor(flags['--next']);
    if (!start) {
      return api.usageError(
        client,
        '--next must be a cursor from a previous vercel billing invoices list.',
        usage
      );
    }
    if (statusFlags.length > 0 || includeAll) {
      return api.usageError(
        client,
        "Can't use --status or --all with --next. The cursor keeps the first page's statuses.",
        usage
      );
    }
  }
  // --all spells out the API's default (open, paid, uncollectible) plus void.
  const requestedStatuses: api.InvoiceStatus[] = includeAll
    ? ['open', 'paid', 'uncollectible', 'void']
    : [...new Set(statusFlags as api.InvoiceStatus[])];
  const statuses = start?.statuses ?? requestedStatuses;

  const owner = await api.resolveOwner(client);
  if (typeof owner === 'number') return owner;

  const limitFlag = flags['--limit'] !== undefined ? ` --limit ${limit}` : '';
  const statusFilter = includeAll
    ? ' --all'
    : statuses.map(status => ` --status ${status}`).join('');
  const filters = start
    ? ` --next ${quoteArg(flags['--next'] ?? '')}`
    : statusFilter;
  let invoices: api.Invoice[];
  let cursor: string | null;
  try {
    if (!asJson) output.spinner(`Fetching invoices for ${owner.contextName}`);
    const result = await api.fetchInvoices(client, owner.teamId, {
      statuses,
      limit,
      cursor: start?.cursor,
      rerun: `invoices list${filters}${limitFlag}`,
      nextFlag: flags['--next'] ?? null,
    });
    if (typeof result === 'number') return result;
    ({ invoices, cursor } = result);
    output.stopSpinner();
  } catch (err) {
    // The API answers 404 instead of 403 when the user can't read invoices.
    if (isAPIError(err) && (err.status === 403 || err.status === 404)) {
      return api.failure(
        client,
        AGENT_REASON.PERMISSION_DENIED,
        `Can't list invoices for ${owner.contextName}. Your account doesn't have access to them.`,
        {
          command: 'list --scope <TEAM>',
          when: 'Ask a team owner for access, or list invoices for another team',
        }
      );
    }
    return api.reportError(client, err);
  }

  const next = cursor ? encodeCursor({ cursor, statuses }) : null;
  if (asJson) {
    const result = {
      invoices: invoices.map(api.toInvoiceSummaryJson),
      pagination: { next },
      ...(warnings.length > 0 && { warnings }),
    };
    client.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }

  for (const warning of warnings) output.warning(warning.message);
  if (invoices.length === 0) {
    output.print(
      statusFlags.length > 0
        ? '  No invoices match this filter. Remove --status to see all invoices.\n'
        : `  No invoices for ${owner.contextName}.\n`
    );
    return 0;
  }

  printAlignedLabel(owner.teamId ? 'Team' : 'User', owner.contextName);
  const rows = invoices.map(invoice => [
    api.formatDate(invoice.issuedAt ?? invoice.createdAt),
    invoice.invoiceNumber ? remoteText(invoice.invoiceNumber) : '-',
    api.formatInvoiceStatus(invoice),
    api.formatAmount(invoice.total, invoice.currency),
    invoice.id,
  ]);
  const headers = ['Issued', 'Number', 'Status', 'Total', 'Invoice ID'];
  client.stdout.write(`\n${api.formatTable(headers, rows)}\n\n`);

  if (next) {
    printNextPageCommand(
      api.invoicesCommand(client, `list${limitFlag} --next ${quoteArg(next)}`)
    );
  }
  return 0;
}
