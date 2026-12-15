import {
  allOption,
  jsonOption,
  limitOption,
  nextCursorOption,
} from '../../util/arg-common';
import { packageName } from '../../util/pkg-name';
import { budgetCommand } from '../budget/command';
import { usageCommand } from '../usage/command';

const EXAMPLE_INVOICE_ID = 'inv_c3RyaXBlOmluXzFQeTJ4S0dJcGRLRlVtUFk';

export const INVOICE_STATUSES = [
  'draft',
  'open',
  'paid',
  'uncollectible',
  'void',
] as const;

export const overviewSubcommand = {
  name: 'overview',
  aliases: [],
  summary: 'Show the plan, balance due, and invoice details',
  description:
    'Show the plan, billing cycle, balance due, overdue invoices, and invoice details',
  arguments: [],
  options: [jsonOption],
  examples: [
    {
      name: 'Show the billing overview for the current team',
      value: `${packageName} billing overview`,
    },
    {
      name: 'Show the billing overview for a specific team',
      value: `${packageName} billing overview --scope acme`,
    },
    {
      name: 'Read the billing overview as JSON',
      value: `${packageName} billing overview --json`,
    },
  ],
  helpSections: [
    {
      title: 'Notes',
      body: [
        'Plan, Status, and Billing Cycle come from Vercel billing. Balance Due and Overdue come from the same invoices API as `vercel billing invoices list`, including v0 invoices.',
        'Balance Due is the unpaid amount of open and uncollectible invoices, and Overdue is the part past its due date. Both need access to invoices. Without it, the overview shows the plan and a warning.',
        'Billing Cycle shows only where the dashboard shows one.',
        'Invoice details (Invoice Email, Company Name, Billing Address, Tax ID, Purchase Order, and Invoice Language) are the fields printed on invoices. Each shows only when it is set and your role can read it.',
      ],
    },
  ],
} as const;

export const invoicesListSubcommand = {
  name: 'list',
  aliases: ['ls'],
  default: true,
  description: 'List invoices, newest first',
  arguments: [],
  options: [
    {
      name: 'status',
      shorthand: null,
      type: [String],
      argument: 'STATUS',
      deprecated: false,
      description: `Only show invoices with this status, repeatable: ${INVOICE_STATUSES.join(', ')} (default: open, paid, uncollectible)`,
    },
    {
      ...limitOption,
      description: 'Number of invoices to show (default: 20, max: 100)',
    },
    {
      ...allOption,
      description:
        "Include void invoices with the default statuses. Can't be used with --status",
    },
    nextCursorOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'List recent invoices',
      value: `${packageName} billing invoices list`,
    },
    {
      name: 'List invoices, including void ones',
      value: `${packageName} billing invoices list --all`,
    },
    {
      name: 'List open invoices',
      value: `${packageName} billing invoices list --status open`,
    },
    {
      name: 'List invoices as JSON',
      value: `${packageName} billing invoices list --json`,
    },
  ],
  helpSections: [
    {
      title: 'Notes',
      body: [
        'Void invoices, such as voided duplicate charges, are hidden by default. Use --all or --status void to see them.',
        `JSON returns one summary per invoice. Run ${packageName} billing invoices inspect <INVOICE_ID> --json for the full invoice, including line items, discounts, and groups.`,
      ],
    },
  ],
} as const;

export const invoicesInspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description: 'Show an invoice and its line items',
  arguments: [{ name: 'invoice', required: true }],
  options: [jsonOption],
  examples: [
    {
      name: 'Inspect an invoice',
      value: `${packageName} billing invoices inspect ${EXAMPLE_INVOICE_ID}`,
    },
    {
      name: 'Inspect an invoice as JSON',
      value: `${packageName} billing invoices inspect ${EXAMPLE_INVOICE_ID} --json`,
    },
  ],
} as const;

export const invoicesUpcomingSubcommand = {
  name: 'upcoming',
  aliases: [],
  description: 'Show upcoming invoice estimates and their line items',
  arguments: [],
  options: [jsonOption],
  examples: [
    {
      name: 'Show upcoming charges for the current team',
      value: `${packageName} billing invoices upcoming`,
    },
    {
      name: 'Show upcoming charges for a specific team',
      value: `${packageName} billing invoices upcoming --scope acme`,
    },
    {
      name: 'Read upcoming invoice estimates as JSON',
      value: `${packageName} billing invoices upcoming --json`,
    },
  ],
  helpSections: [
    {
      title: 'Notes',
      body: [
        'Requires a team with an active paid subscription and access to invoices.',
        'Amounts are estimates and may change until the end of the billing period. Upcoming invoices have no invoice ID or downloadable PDF.',
        'JSON returns { invoices: [...], pagination: { next: null } }. An empty invoices array means no upcoming invoice is available.',
      ],
    },
  ],
} as const;

export const invoicesDownloadSubcommand = {
  name: 'download',
  aliases: [],
  description: 'Download the PDF of an invoice',
  arguments: [{ name: 'invoice', required: true }],
  options: [
    {
      name: 'output',
      shorthand: 'o',
      type: String,
      argument: 'PATH',
      deprecated: false,
      description:
        'File to write, or - for stdout (default: <INVOICE_NUMBER>.pdf in the current directory)',
    },
    jsonOption,
  ],
  examples: [
    {
      name: 'Download an invoice to the current directory',
      value: `${packageName} billing invoices download ${EXAMPLE_INVOICE_ID}`,
    },
    {
      name: 'Download an invoice to a specific file',
      value: `${packageName} billing invoices download ${EXAMPLE_INVOICE_ID} --output invoices/september.pdf`,
    },
  ],
} as const;

export const invoicesSubcommand = {
  name: 'invoices',
  aliases: ['invoice'],
  description: 'List, inspect, and download invoices',
  arguments: [],
  subcommands: [
    invoicesListSubcommand,
    invoicesInspectSubcommand,
    invoicesUpcomingSubcommand,
    invoicesDownloadSubcommand,
  ],
  options: [],
  examples: [],
} as const;

export const billingCommand = {
  name: 'billing',
  aliases: [],
  description: 'Manage billing: overview, usage, budgets, and invoices',
  arguments: [],
  subcommands: [
    overviewSubcommand,
    usageCommand,
    budgetCommand,
    invoicesSubcommand,
  ],
  options: [],
  examples: [],
} as const;
