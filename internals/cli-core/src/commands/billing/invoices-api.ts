import chalk from 'chalk';
import { isErrnoException } from '@vercel/error-utils';
import type Client from '../../util/client';
import output from '../../output-manager';
import { withGlobalFlags } from '../../util/agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { printError } from '../../util/error';
import { getErrorRecovery } from '../../util/error-recovery';
import { isAPIError } from '../../util/errors-ts';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import getScope from '../../util/get-scope';
import { writeJsonError } from '../../util/observability/jsonl';
import { wantsMachineReadableOutput } from '../../util/output-format';
import cmd from '../../util/output/cmd';
import { formatAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import table from '../../util/output/table';
import { BillingTelemetryClient } from '../../util/telemetry/commands/billing';
import type { CommandOption } from '../help';
import type { INVOICE_STATUSES } from './command';
import type arg from 'arg';

export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

/** The `/v1/invoices` fields the CLI reads. Other fields pass through to JSON. */
export interface Invoice {
  id: string;
  invoiceNumber: string | null;
  status: InvoiceStatus;
  currency: string;
  createdAt: string;
  issuedAt: string | null;
  dueDate: string | null;
  statusTransitions: { paidAt: string | null };
  subtotal: string;
  tax: string | null;
  total: string;
  amountDue: string;
  amountPaid: string;
  amountRemaining: string;
  prePaymentCreditAmount: string;
  postPaymentCreditAmount: string;
  paymentAttempt: PaymentAttempt | null;
  lineItems: InvoiceLineItem[];
  pdfDownloadUrl: string | null;
  hostedUrl: string | null;
}

/** Mirrors `PaymentAttempt` in vercel/api `packages/invoices/src/types/schemas.ts`. */
export type PaymentAttempt =
  | { status: 'pending'; nextAttempt: string | null }
  | {
      status: 'retrying';
      attemptCount: number;
      nextAttempt: string;
      failureReason: string | null;
    }
  | { status: 'failed'; attemptCount: number; failureReason: string | null }
  | { status: 'succeeded'; attemptCount: number; lastAttempt: string };

export interface InvoiceLineItem {
  title: string;
  description: string;
  quantity: number;
  amount: string;
  periodStart: string;
  periodEnd: string;
}

/** Upcoming invoices are estimates, not persisted invoices with an ID. */
export type UpcomingInvoice = Omit<Invoice, 'id'>;

export interface InvoicesPage {
  data: Invoice[];
  hasMore: boolean;
  nextCursor: string | null;
}

export const INVOICE_ID_PATTERN = /^inv_[A-Za-z0-9_-]+$/;

/** The most invoices `GET /v1/invoices` returns per page. */
const API_PAGE_LIMIT = 50;

export function isJsonOutput(client: Client): boolean {
  return wantsMachineReadableOutput('billing', client.argv);
}

/** A runnable `vercel billing invoices …` command that keeps the run's global flags. */
export function invoicesCommand(client: Client, command: string): string {
  return withGlobalFlags(client, `billing invoices ${command}`);
}

/** Parses a subcommand's argv, tracks its options, and resolves JSON mode. */
export function parse<T extends ReadonlyArray<CommandOption>>(
  client: Client,
  argv: string[],
  options: T
) {
  let parsed;
  try {
    const spec = getFlagsSpecification(options);
    parsed = parseArguments(argv, spec as typeof spec & arg.Spec);
  } catch (err) {
    return reportError(client, err, 2);
  }
  const telemetry = new BillingTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackOptions(parsed.flags);
  return { ...parsed, asJson: isJsonOutput(client), telemetry };
}

/** Returns the one invoice ID in `args`, or reports a usage error. */
export function invoiceIdArg(client: Client, args: string[], usage: string) {
  const [invoiceId] = args;
  if (!invoiceId) {
    return failure(
      client,
      AGENT_REASON.MISSING_ARGUMENTS,
      'An invoice ID is required.',
      { command: 'list', when: 'Find the invoice ID' },
      2
    );
  }
  if (args.length > 1 || !INVOICE_ID_PATTERN.test(invoiceId)) {
    return usageError(
      client,
      'Expected one invoice ID that starts with inv_, from vercel billing invoices list.',
      usage
    );
  }
  return invoiceId;
}

/** Resolves the team (or personal account) whose invoices to read. */
export async function resolveOwner(client: Client) {
  try {
    const { contextName, team, user } = await getScope(client);
    return {
      contextName: remoteText(contextName),
      teamId: team?.id,
      billing: (team ?? user)?.billing,
    };
  } catch (err) {
    if (
      isErrnoException(err) &&
      (err.code === 'NOT_AUTHORIZED' || err.code === 'TEAM_DELETED')
    ) {
      return reportError(client, err);
    }
    throw err;
  }
}

function ownerQuery(teamId: string | undefined) {
  const query = new URLSearchParams();
  if (teamId) query.set('teamId', teamId);
  return query;
}

function fetchInvoicesPage(
  client: Client,
  teamId: string | undefined,
  opts: { statuses: InvoiceStatus[]; limit: number; cursor?: string }
) {
  const query = ownerQuery(teamId);
  for (const status of opts.statuses) query.append('status', status);
  query.set('limit', String(opts.limit));
  if (opts.cursor) query.set('cursor', opts.cursor);
  return client.fetch<InvoicesPage>(`/v1/invoices?${query}`, {
    useCurrentTeam: false,
  });
}

/**
 * Pages through `/v1/invoices` until `limit` invoices or the last page.
 * Returns the cursor to continue from, or `null` after the last page. A
 * repeated cursor is reported with `rerun`, a command under `vercel billing`,
 * and returns the exit code. A list passes its `--next` value (or `null`) as
 * `nextFlag`, so the error reports the rows fetched and where to restart.
 */
export async function fetchInvoices(
  client: Client,
  teamId: string | undefined,
  opts: {
    statuses: InvoiceStatus[];
    limit?: number;
    cursor?: string;
    rerun: string;
    nextFlag?: string | null;
  }
) {
  const limit = opts.limit ?? Number.POSITIVE_INFINITY;
  const invoices: Invoice[] = [];
  const seenCursors = new Set<string>();
  let cursor = opts.cursor ?? null;
  do {
    if (cursor) seenCursors.add(cursor);
    const page = await fetchInvoicesPage(client, teamId, {
      statuses: opts.statuses,
      limit: Math.min(limit - invoices.length, API_PAGE_LIMIT),
      cursor: cursor ?? undefined,
    });
    invoices.push(...page.data);
    cursor = page.hasMore && page.data.length > 0 ? page.nextCursor : null;
    if (cursor && seenCursors.has(cursor)) {
      return billingFailure(
        client,
        AGENT_REASON.API_ERROR,
        'Failed to read invoices. The Vercel API returned the same page twice.',
        { command: opts.rerun, when: 'Run it again' },
        1,
        opts.nextFlag === undefined
          ? undefined
          : {
              rowsFetched: invoices.length,
              pagination: { next: opts.nextFlag },
            }
      );
    }
  } while (cursor && invoices.length < limit);
  return { invoices, cursor };
}

export function fetchInvoice(
  client: Client,
  teamId: string | undefined,
  invoiceId: string
) {
  return client.fetch<Invoice>(
    `/v1/invoices/${encodeURIComponent(invoiceId)}?${ownerQuery(teamId)}`,
    { useCurrentTeam: false }
  );
}

/** Unlike invoice history, the upcoming endpoint requires an explicit team. */
export function fetchUpcomingInvoices(client: Client, teamId: string) {
  return client.fetch<{ data: UpcomingInvoice[] }>(
    `/v1/invoices/upcoming?${ownerQuery(teamId)}`,
    { useCurrentTeam: false }
  );
}

/**
 * The invoice for JSON output. The PDF and hosted invoice URLs work for anyone
 * who has them, so they stay out of output; `download` fetches the PDF.
 */
export function toInvoiceJson<T extends UpcomingInvoice>({
  pdfDownloadUrl: _pdfDownloadUrl,
  hostedUrl: _hostedUrl,
  ...invoice
}: T) {
  return invoice;
}

/**
 * One `list --json` row. Line items, discounts, and groups can run to
 * thousands of lines per invoice, so they stay with `inspect`.
 */
export function toInvoiceSummaryJson(invoice: Invoice) {
  return {
    id: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    status: invoice.status,
    currency: invoice.currency,
    createdAt: invoice.createdAt,
    issuedAt: invoice.issuedAt,
    dueDate: invoice.dueDate,
    statusTransitions: invoice.statusTransitions,
    subtotal: invoice.subtotal,
    tax: invoice.tax,
    total: invoice.total,
    amountDue: invoice.amountDue,
    amountPaid: invoice.amountPaid,
    amountRemaining: invoice.amountRemaining,
    prePaymentCreditAmount: invoice.prePaymentCreditAmount,
    postPaymentCreditAmount: invoice.postPaymentCreditAmount,
    paymentAttempt: invoice.paymentAttempt,
  };
}

/** Upcoming invoices distinguish no subscription from a missing/denied read. */
export function reportUpcomingInvoiceError(client: Client, err: unknown) {
  if (isAPIError(err)) {
    if (err.status === 401) {
      return failure(
        client,
        AGENT_REASON.LOGIN_REQUIRED,
        "Can't show upcoming invoices. Your login is missing or expired.",
        { command: 'upcoming', when: 'Log in with vercel login, then retry' }
      );
    }
    if (err.status === 404 && err.code === 'no_active_subscriptions') {
      return failure(
        client,
        AGENT_REASON.NOT_FOUND,
        "Can't show upcoming invoices. This team has no active paid subscription.",
        { command: 'list', when: 'List past invoices' }
      );
    }
    // Like list, the API answers 404 instead of 403 when the user can't read invoices.
    if (err.status === 403 || err.status === 404) {
      return failure(
        client,
        AGENT_REASON.PERMISSION_DENIED,
        "Can't show upcoming invoices. Your account doesn't have access to them.",
        {
          command: 'upcoming --scope <TEAM>',
          when: 'Ask a team owner for access, or choose another team',
        }
      );
    }
    if (err.status === 429) {
      return failure(
        client,
        AGENT_REASON.RATE_LIMITED,
        'Too many requests to the Vercel API.',
        {
          command: 'upcoming',
          when: getErrorRecovery(err, client).hint ?? 'Wait before retrying',
        }
      );
    }
  }
  return reportError(client, err);
}

/** Matches the dashboard: refunded, then overdue, then the API status. */
export function formatInvoiceStatus(invoice: Invoice): string {
  if (Number(invoice.postPaymentCreditAmount) > 0) return 'Refunded';
  const isOverdue =
    (invoice.status === 'open' || invoice.status === 'uncollectible') &&
    invoice.dueDate !== null &&
    Date.now() > Date.parse(invoice.dueDate);
  if (isOverdue) return 'Overdue';
  return `${invoice.status.charAt(0).toUpperCase()}${invoice.status.slice(1)}`;
}

/** Formats an API dollar string, like `20.00`, in the invoice's currency. */
export function formatAmount(amount: string, currency: string): string {
  const value = Number(amount);
  if (currency.toLowerCase() !== 'usd') {
    return `${value.toFixed(2)} ${currency.toUpperCase()}`;
  }
  return `${value < 0 ? '-' : ''}$${Math.abs(value).toFixed(2)}`;
}

/** Billing dates print as ISO 8601 UTC days. */
export function formatDate(date: string | number | null): string {
  return date ? new Date(date).toISOString().slice(0, 10) : '-';
}

export function formatTable(headers: string[], rows: string[][]): string {
  return table([headers.map(header => chalk.dim(header)), ...rows], {
    hsep: 3,
  })
    .split('\n')
    .map(line => `  ${line}`.trimEnd())
    .join('\n');
}

/** Reports a failure whose next step runs under `vercel billing invoices`. */
export function failure(
  client: Client,
  reason: string,
  message: string,
  next: { command: string; when: string },
  exitCode = 1,
  data?: FailureData
) {
  const command = `invoices ${next.command}`;
  return billingFailure(
    client,
    reason,
    message,
    { ...next, command },
    exitCode,
    data
  );
}

type FailureData = { httpStatus?: number } & Record<string, unknown>;

/** Reports a failure with one next step under `vercel billing` and returns its exit code. */
export function billingFailure(
  client: Client,
  reason: string,
  message: string,
  next: { command: string; when: string },
  exitCode = 1,
  data?: FailureData
) {
  const command = withGlobalFlags(client, `billing ${next.command}`);
  output.stopSpinner();
  if (isJsonOutput(client)) {
    return writeJsonError(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason,
        message,
        next: [{ ...next, command }],
        ...(data && { data }),
      },
      exitCode
    );
  }
  output.fatal(message);
  if (data?.httpStatus !== undefined) {
    output.print(
      `${formatAlignedLabel('HTTP Status', String(data.httpStatus))}\n`
    );
  }
  output.print(`\n  ${next.when}:\n    ${cmd(command)}\n`);
  return exitCode;
}

/** Reports invalid input before any request and returns exit code 2. */
export function usageError(client: Client, message: string, usage: string) {
  const next = { command: `${usage} --help`, when: 'See the usage' };
  return failure(client, AGENT_REASON.INVALID_ARGUMENTS, message, next, 2);
}

/** Reports a thrown error in the selected output format. */
export function reportError(
  client: Client,
  err: unknown,
  exitCode = 1
): number {
  output.stopSpinner();
  if (!isJsonOutput(client)) {
    printError(err, client);
    return exitCode;
  }
  const apiError = isAPIError(err) ? err : undefined;
  const reason =
    exitCode === 2
      ? AGENT_REASON.INVALID_ARGUMENTS
      : apiError?.status === 403
        ? AGENT_REASON.PERMISSION_DENIED
        : AGENT_REASON.API_ERROR;
  const message =
    err instanceof Error && !apiError
      ? err.message
      : "Couldn't complete the invoices command.";
  return writeJsonError(
    client,
    {
      status: AGENT_STATUS.ERROR,
      reason,
      message,
      ...(apiError && {
        ...getErrorRecovery(apiError, client),
        data: {
          httpStatus: apiError.status,
          ...(apiError.serverMessage && {
            remoteMessage: remoteText(apiError.serverMessage),
          }),
        },
      }),
    },
    exitCode
  );
}

/** Reports a 404 for `invoiceId`, or any other error as usual. */
export function reportInvoiceError(
  client: Client,
  err: unknown,
  invoiceId: string,
  contextName: string
) {
  if (isAPIError(err) && err.status === 404) {
    return failure(
      client,
      AGENT_REASON.NOT_FOUND,
      `Couldn't find invoice ${invoiceId} in ${contextName}.`,
      { command: 'list', when: 'List invoices' }
    );
  }
  return reportError(client, err);
}
