import { packageName } from '../../util/pkg-name';
import {
  confirmNameOption,
  formatOption,
  jsonOption,
  limitOption,
  nextCursorOption,
  projectOption,
  sinceOption,
  untilOption,
  yesOption,
} from '../../util/arg-common';
import { BUDGET_SCOPES } from '../../util/budget/scopes';

// Without one of these, a command acts on the team budget. The API takes one
// scope per budget, so they can't be combined yet.
const organizationOption = {
  name: 'organization',
  shorthand: null,
  type: String,
  argument: 'ORGANIZATION',
  deprecated: false,
  description:
    'The organization budget, by organization slug or ID, from any team. Needs the organization admin or viewer role',
} as const;
const budgetProjectOption = {
  ...projectOption,
  description: "A project's budget, by project name or ID",
} as const;
const productOption = {
  name: 'product',
  shorthand: null,
  type: String,
  argument: 'PRODUCT',
  deprecated: false,
  description:
    "A product's budget, by product ID or name (case-insensitive), from the products that can have a budget",
} as const;
const scopeOptions = [
  organizationOption,
  budgetProjectOption,
  productOption,
] as const;

// `list` and `alerts` show every scope unless one of these narrows them.
const scopeFilterOptions = [
  {
    name: 'type',
    shorthand: null,
    type: [String],
    argument: 'TYPE',
    deprecated: false,
    description: `Only budgets of these types: ${BUDGET_SCOPES.join(', ')}. Repeat or separate with commas for several`,
  },
  {
    ...organizationOption,
    description: 'Only the organization budget, by organization slug or ID',
  },
  {
    ...budgetProjectOption,
    description: "Only a project's budget, by name or ID",
  },
  {
    ...productOption,
    description: "Only a product's budget, by product ID or name",
  },
] as const;

export const inspectSubcommand = {
  name: 'inspect',
  aliases: ['overview'],
  description:
    "Show a Spend Management budget and this cycle's spend against it: the team budget, or the one --organization, --project, or --product selects",
  // `overview` is an unadvertised alias so existing usage still works.
  arguments: [],
  options: [...scopeOptions, formatOption, jsonOption],
  examples: [
    {
      name: "Show this cycle's on-demand spend against the team budget",
      value: `${packageName} billing budgets inspect`,
    },
    {
      name: 'Show a project budget',
      value: `${packageName} billing budgets inspect --project my-app`,
    },
  ],
} as const;

export const listSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description:
    'List Spend Management budgets on this team, from every scope unless --organization, --project, or --product narrows them',
  // Default of `vercel billing budgets` with no subcommand.
  default: true,
  arguments: [],
  options: [...scopeFilterOptions, formatOption, jsonOption],
  examples: [
    {
      name: 'List Spend Management budgets',
      value: `${packageName} billing budgets`,
    },
    {
      name: "List one project's budget",
      value: `${packageName} billing budgets list --project my-app`,
    },
  ],
} as const;

export const setSubcommand = {
  name: 'set',
  aliases: ['update'],
  description:
    'Create or update a Spend Management budget: the team budget, or the one --organization, --project, or --product selects',
  arguments: [],
  options: [
    ...scopeOptions,
    {
      name: 'amount',
      shorthand: null,
      type: Number,
      argument: 'USD',
      deprecated: false,
      description:
        'Budget amount in whole dollars (minimum 1). Creates with 50/75/100% alerts and notifications on; updates keep pause and webhook settings unless those options are also passed',
    },
    {
      name: 'pause',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description:
        "Pause at 100% of the budget amount: all projects for a team budget, the project for a project budget, or the product's usage for a product that can pause. Organization budgets only notify",
    },
    {
      name: 'no-pause',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Do not pause when the budget is reached',
    },
    {
      name: 'webhook',
      shorthand: null,
      type: String,
      argument: 'URL',
      deprecated: false,
      description: 'Webhook URL to notify when a threshold is reached',
    },
    {
      name: 'no-webhook',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Remove the budget webhook',
    },
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Create a $500 budget with default 50/75/100% alerts',
      value: `${packageName} billing budgets set --amount 500`,
    },
    {
      name: 'Change the budget amount',
      value: `${packageName} billing budgets set --amount 800`,
    },
    {
      name: 'Pause all projects and production deployments at 100% of the existing budget',
      value: `${packageName} billing budgets set --pause`,
    },
    {
      name: 'Notify a webhook without changing the amount',
      value: `${packageName} billing budgets set --webhook https://example.com/hook`,
    },
    {
      name: 'Remove the webhook',
      value: `${packageName} billing budgets set --no-webhook`,
    },
    {
      name: 'Create a $200 budget that pauses one project at 100%',
      value: `${packageName} billing budgets set --project my-app --amount 200 --pause`,
    },
    {
      name: 'Create a $10,000 organization budget',
      value: `${packageName} billing budgets set --organization acme --amount 10000`,
    },
    {
      name: 'Create a $100 budget on one product',
      value: `${packageName} billing budgets set --product "Function Duration" --amount 100`,
    },
  ],
} as const;

export const removeSubcommand = {
  name: 'remove',
  aliases: ['rm', 'delete', 'disable'],
  description:
    'Remove a Spend Management budget: the team budget, or the one --organization, --project, or --product selects',
  arguments: [],
  options: [
    ...scopeOptions,
    {
      ...confirmNameOption,
      description:
        'Approve the removal by naming what the budget is on: the team, organization, project, or product',
    },
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Remove a project budget',
      value: `${packageName} billing budgets remove --project my-app`,
    },
    {
      name: 'Remove a project budget without a prompt, once a person approves',
      value: `${packageName} billing budgets remove --project my-app --confirm-name my-app`,
    },
  ],
  consequence: 'destructive',
} as const;

const alertsDescription =
  'List Spend Management alerts: each budget threshold reached, newest first, from every scope unless --organization, --project, or --product narrows them. For observability alerts, see `vercel alerts`.';

const alertsOptions = [
  {
    ...sinceOption,
    description:
      'Show alerts triggered after this time (ISO 8601 or relative: 1d, 7d, 30d)',
  },
  {
    ...untilOption,
    description:
      'Show alerts triggered before this time (ISO 8601 or relative)',
  },
  ...scopeFilterOptions,
  limitOption,
  nextCursorOption,
  formatOption,
  jsonOption,
] as const;

export const alertsListSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description: alertsDescription,
  default: true,
  hidden: true,
  arguments: [],
  options: alertsOptions,
  examples: [],
} as const;

export const alertsSubcommand = {
  name: 'alerts',
  aliases: [],
  description: alertsDescription,
  arguments: [],
  subcommands: [alertsListSubcommand],
  options: alertsOptions,
  examples: [
    {
      name: 'List recent Spend Management alerts for this team',
      value: `${packageName} billing budgets alerts`,
    },
    {
      name: "List one project budget's alerts",
      value: `${packageName} billing budgets alerts --project my-app`,
    },
    {
      name: 'List alerts from the last 30 days',
      value: `${packageName} billing budgets alerts --since 30d`,
    },
    {
      name: 'Output alerts as JSON',
      value: `${packageName} billing budgets alerts --json`,
    },
  ],
} as const;

export const budgetCommand = {
  name: 'budgets',
  aliases: ['budget'],
  summary: 'View and manage Spend Management budgets',
  description:
    'Show and manage Spend Management for on-demand charges after included credit',
  arguments: [],
  subcommands: [
    inspectSubcommand,
    listSubcommand,
    setSubcommand,
    removeSubcommand,
    alertsSubcommand,
  ],
  options: [],
  examples: [
    {
      name: 'List Spend Management budgets',
      value: `${packageName} billing budgets`,
    },
    {
      name: "Show this cycle's on-demand spend against Spend Management",
      value: `${packageName} billing budgets inspect`,
    },
    {
      name: 'Set a $500 budget that pauses all projects and production deployments at 100%',
      value: `${packageName} billing budgets set --amount 500 --pause`,
    },
    {
      name: 'Set a $200 budget on one project',
      value: `${packageName} billing budgets set --project my-app --amount 200`,
    },
    {
      name: 'Pause all projects and production deployments at 100% of the existing budget',
      value: `${packageName} billing budgets set --pause`,
    },
    {
      name: 'Remove the Spend Management budget',
      value: `${packageName} billing budgets remove --yes`,
    },
    {
      name: 'List recent Spend Management alerts',
      value: `${packageName} billing budgets alerts`,
    },
  ],
} as const;

/** Old action names that still run, mapped to the name they warn about. */
export const DEPRECATED_BUDGET_ACTIONS: Readonly<Record<string, string>> = {
  overview: 'inspect',
  update: 'set',
  delete: 'remove',
  disable: 'remove',
};
