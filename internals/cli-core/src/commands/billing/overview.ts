import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { isAPIError } from '../../util/errors-ts';
import cmd from '../../util/output/cmd';
import { formatAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import { overviewSubcommand } from './command';
import * as api from './invoices-api';

const UNPAID_STATUSES: api.InvoiceStatus[] = ['open', 'uncollectible'];

const INVOICE_DETAIL_KEYS = [
  'email',
  'name',
  'address',
  'tax',
  'purchaseOrder',
  'language',
] as const;

/** Mirrors the dashboard's plan card, plus unpaid invoices from `invoices list`'s API. */
export default async function overview(client: Client, argv: string[]) {
  const { name: usage, options } = overviewSubcommand;
  const parsed = api.parse(client, argv, options);
  if (typeof parsed === 'number') return parsed;
  if (parsed.args.length > 0) {
    return api.billingFailure(
      client,
      AGENT_REASON.INVALID_ARGUMENTS,
      `Unexpected argument ${JSON.stringify(parsed.args[0])} for vercel billing overview.`,
      { command: `${usage} --help`, when: 'See the usage' },
      2
    );
  }

  const owner = await api.resolveOwner(client);
  if (typeof owner === 'number') return owner;
  const { contextName } = owner;
  // `/v2/user` can send `billing: null`; show the balance without plan rows.
  const billing = owner.billing ?? null;

  let unpaidInvoices: api.Invoice[] | null;
  try {
    if (!parsed.asJson) {
      output.spinner(`Fetching billing overview for ${contextName}`);
    }
    const result = await api.fetchInvoices(client, owner.teamId, {
      statuses: UNPAID_STATUSES,
      rerun: 'overview',
    });
    if (typeof result === 'number') return result;
    unpaidInvoices = result.invoices;
    output.stopSpinner();
  } catch (err) {
    // The API answers 404 instead of 403 when the user can't read invoices.
    if (!isAPIError(err) || (err.status !== 403 && err.status !== 404)) {
      return api.reportError(client, err);
    }
    output.stopSpinner();
    unpaidInvoices = null;
  }

  let balance = null;
  if (unpaidInvoices) {
    // MONEY-34525: the API answers Enterprise teams with open and paid
    // invoices whatever statuses the request asks for.
    unpaidInvoices = unpaidInvoices.filter(
      invoice =>
        UNPAID_STATUSES.includes(invoice.status) &&
        Number(invoice.amountRemaining) > 0
    );
    const now = Date.now();
    const overdueInvoices = unpaidInvoices.filter(
      invoice => invoice.dueDate && now > Date.parse(invoice.dueDate)
    );
    const sumRemaining = (invoices: api.Invoice[]) =>
      (
        invoices.reduce(
          (cents, invoice) =>
            cents + Math.round(Number(invoice.amountRemaining) * 100),
          0
        ) / 100
      ).toFixed(2);
    balance = {
      currency: unpaidInvoices[0]?.currency ?? billing?.currency ?? 'usd',
      due: sumRemaining(unpaidInvoices),
      overdue: sumRemaining(overdueInvoices),
      overdueInvoiceCount: overdueInvoices.length,
    };
  }

  const showsBillingCycle =
    (billing?.plan === 'pro' && billing.planIteration !== 'flex') ||
    billing?.plan === 'enterprise';
  // Usage is billed monthly, so the dashboard prefers the monthly period.
  const monthlySubscription = billing?.subscriptions?.find(
    ({ frequency }) =>
      frequency.interval === 'month' && frequency.intervalCount === 1
  );
  const period = showsBillingCycle
    ? (monthlySubscription?.period ?? billing?.period ?? null)
    : null;
  const trial = billing?.status === 'trialing' ? (billing.trial ?? null) : null;
  const details: Partial<NonNullable<typeof billing>> = billing ?? {};
  const warning = balance
    ? null
    : {
        reason: AGENT_REASON.PERMISSION_DENIED,
        message: `Can't show the balance due or overdue invoices for ${contextName}. Ask a team owner for access to invoices.`,
      };

  if (parsed.asJson) {
    const result = {
      billing: {
        plan: billing?.plan ?? null,
        status: billing?.status ?? null,
        period,
        trial,
        balance,
        // An omitted invoice detail is unknown, not empty, so it stays omitted.
        ...Object.fromEntries(
          INVOICE_DETAIL_KEYS.filter(key => key in details).map(key => [
            key,
            details[key],
          ])
        ),
      },
      ...(warning && { warnings: [warning] }),
    };
    client.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }

  const capitalize = (value: string) =>
    `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
  const amount = (value: string) =>
    api.formatAmount(value, balance?.currency ?? 'usd');
  const overdueCount = balance?.overdueInvoiceCount ?? 0;
  const rows: Array<[string, string | null]> = [
    ['Plan', billing && remoteText(capitalize(billing.plan))],
    [
      'Status',
      trial
        ? `Trial, ends ${api.formatDate(trial.end)}`
        : billing?.status
          ? remoteText(capitalize(billing.status))
          : null,
    ],
    [
      'Billing Cycle',
      period &&
        `${api.formatDate(period.start)} to ${api.formatDate(period.end)}`,
    ],
    ['Balance Due', balance && amount(balance.due)],
    [
      'Overdue',
      balance &&
        (overdueCount === 0
          ? 'None'
          : `${amount(balance.overdue)} (${overdueCount} ${overdueCount === 1 ? 'invoice' : 'invoices'})`),
    ],
  ];

  const { address, tax } = details;
  const visibleText = (value: string | null | undefined) =>
    value ? remoteText(value.trim()).trim() : '';
  const billingAddress =
    address &&
    [
      address.line1,
      address.line2,
      address.city,
      [address.state, address.postalCode]
        .map(visibleText)
        .filter(Boolean)
        .join(' '),
      address.country,
    ]
      .map(visibleText)
      .filter(Boolean)
      .join(', ');
  const detailRows: Array<[string, string | null | undefined]> = [
    ['Invoice Email', details.email],
    ['Company Name', details.name],
    ['Billing Address', billingAddress],
    ['Tax ID', tax && `${tax.id} (${tax.type})`],
    ['Purchase Order', details.purchaseOrder],
    ['Invoice Language', details.language],
  ];

  output.print(
    `${formatAlignedLabel(owner.teamId ? 'Team' : 'User', contextName)}\n\n`
  );
  const blocks = [
    rows.flatMap(([label, value]) =>
      value === null ? [] : [formatAlignedLabel(label, value)]
    ),
    // "Invoice Language" fills the default label column, so this block aligns
    // its own labels one column wider.
    detailRows.flatMap(([label, value]) => {
      const text = visibleText(value);
      return text ? [formatAlignedLabel(label, text, { labelWidth: 17 })] : [];
    }),
  ].filter(lines => lines.length > 0);
  if (blocks.length > 0) {
    client.stdout.write(
      `${blocks.map(lines => lines.join('\n')).join('\n\n')}\n`
    );
  }

  if (warning) {
    output.print('\n');
    output.warning(warning.message);
  } else if (balance && Number(balance.due) > 0) {
    const list = api.invoicesCommand(
      client,
      'list --status open --status uncollectible'
    );
    output.print(`\n  See unpaid invoices:\n    ${cmd(list)}\n`);
  } else if (
    owner.teamId &&
    billing &&
    billing.plan !== 'hobby' &&
    (!billing.status ||
      billing.status === 'active' ||
      billing.status === 'trialing')
  ) {
    // `invoices upcoming` needs a team with an active paid subscription.
    const upcoming = api.invoicesCommand(client, 'upcoming');
    output.print(
      `\n  See the upcoming invoice estimate:\n    ${cmd(upcoming)}\n`
    );
  }
  return 0;
}
