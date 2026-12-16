import { packageName } from '../../util/pkg-name';
import {
  chargeAmountOption as amountOption,
  forceOption,
  formatOption,
  jsonOption,
  limitOption,
  nextCursorOption,
  projectOption,
  confirmNameOption,
  yesOption,
} from '../../util/arg-common';

export const listSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description: 'Show all domains in a list',
  default: true,
  arguments: [],
  options: [limitOption, nextCursorOption, formatOption, jsonOption],
  examples: [
    {
      name: 'Show the next page, using the cursor from the previous output',
      placeholders: ['<CURSOR>'],
      value: `${packageName} domains list --next <CURSOR>`,
    },
  ],
} as const;

export const inspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description: 'Displays information related to a domain',
  arguments: [
    {
      name: 'domain',
      required: true,
    },
  ],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'JSON output',
      value: `${packageName} domains inspect example.com --json`,
    },
  ],
} as const;

export const addSubcommand = {
  name: 'add',
  aliases: [],
  description: 'Add a domain you already own to your team or a project',
  arguments: [
    {
      name: 'domain',
      required: true,
      description: 'Domain name, such as example.com',
    },
    {
      name: 'project',
      required: false,
      description:
        'Optional project name; omit to add an apex domain to the team',
    },
  ],
  options: [
    {
      ...confirmNameOption,
      description: 'Approve moving the domain with --force by naming it',
    },
    {
      ...forceOption,
      shorthand: null,
      description: 'Move the domain from another project in the same team',
    },
    {
      name: 'redirect',
      shorthand: null,
      type: String,
      argument: 'DOMAIN',
      deprecated: false,
      description:
        'Set a domain redirect: send requests for this domain to another domain on the project. Requires a project',
    },
    {
      name: 'redirect-status-code',
      shorthand: null,
      type: Number,
      argument: 'NUMBER',
      deprecated: false,
      description:
        'Status code for --redirect: 301, 302, 307, or 308 (default: the current code, or 307, temporary, for a new redirect)',
    },
    jsonOption,
  ],
  examples: [
    {
      name: 'Add a domain that you already own',
      value: [`${packageName} domains add domain-name.com`],
    },
    {
      name: 'Add a domain to a project and permanently redirect it to the primary domain',
      value: [
        `${packageName} domains add www.example.com acme-web --redirect example.com --redirect-status-code 308`,
      ],
    },
    {
      name: 'Move a domain from another project without a prompt, once a person approves',
      value: `${packageName} domains add example.com acme-web --force --confirm-name example.com`,
    },
  ],
  helpSections: [
    {
      title: 'DNS Configuration',
      body: [
        "Without a project, adds an apex domain to your team and creates its DNS zone. To use Vercel DNS, configure the domain's nameservers at your registrar.",
        "With a project, assigns the domain to it. External DNS providers are supported; follow the project's DNS configuration instructions.",
        '`vercel alias` can add an existing domain to your team while assigning it to a deployment, so a separate `domains add` step may not be needed.',
      ],
    },
  ],
  consequence: 'destructive',
} as const;

export const removeSubcommand = {
  name: 'remove',
  aliases: ['rm'],
  description: 'Remove ownership of a domain name from a Vercel Team',
  arguments: [
    {
      name: 'domain',
      required: true,
    },
  ],
  options: [
    {
      ...confirmNameOption,
      description: 'Approve the removal by naming the domain',
    },
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
    jsonOption,
  ],
  examples: [
    {
      name: 'Remove a domain without a prompt, once a person approves',
      value: `${packageName} domains remove example.com --confirm-name example.com`,
    },
  ],
  consequence: 'destructive',
} as const;

export const priceSubcommand = {
  name: 'price',
  aliases: [],
  description: 'Show registrar price quotes for one or more domains',
  arguments: [
    {
      name: 'domain',
      required: true,
      multiple: true,
    },
  ],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Price quote for a domain',
      value: `${packageName} domains price example.com`,
    },
    {
      name: 'Price quotes for multiple domains',
      value: `${packageName} domains price one.com two.com three.com`,
    },
    {
      name: 'JSON output',
      value: `${packageName} domains price example.com --json`,
    },
  ],
} as const;

export const searchSubcommand = {
  name: 'search',
  aliases: [],
  description: 'Discover domain-name candidates from a keyword or fragment',
  arguments: [
    {
      name: 'query',
      required: true,
    },
  ],
  options: [
    {
      name: 'available',
      shorthand: null,
      type: Boolean,
      description: 'Show only candidates available to register',
      deprecated: false,
    },
    {
      name: 'order',
      shorthand: null,
      type: String,
      argument: 'ORDER',
      description:
        'Order candidates by relevance, alphabetical order, or length (default: relevance)',
      deprecated: false,
    },
    {
      name: 'limit',
      shorthand: 'n',
      type: Number,
      argument: 'NUMBER',
      description:
        'Number of candidates to check per page (default: 20, max: 200)',
      deprecated: false,
    },
    {
      name: 'tld',
      shorthand: null,
      type: [String],
      argument: 'TLD',
      description: 'Filter candidates by exact TLD. Repeatable.',
      deprecated: false,
    },
    {
      name: 'next',
      shorthand: null,
      type: String,
      argument: 'CURSOR',
      description: 'Show the next page of candidates',
      deprecated: false,
    },
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Discover domain-name candidates',
      value: `${packageName} domains search acme`,
    },
    {
      name: 'Narrow candidates with a TLD fragment',
      value: `${packageName} domains search acme.d`,
    },
    {
      name: 'Filter candidates by TLD',
      value: `${packageName} domains search acme --tld com --tld dev`,
    },
    {
      name: 'Show only available candidates',
      value: `${packageName} domains search acme --available`,
    },
    {
      name: 'JSON output',
      value: `${packageName} domains search acme --json`,
    },
  ],
} as const;

const contactOption = <Name extends string>(name: Name, description: string) =>
  ({
    name,
    shorthand: null,
    type: String,
    argument: 'TEXT',
    deprecated: false,
    description,
  }) as const;

/** `domains buy` and `domains renew` wait for the order they place. */
const orderTimeoutOption = {
  name: 'timeout',
  shorthand: null,
  type: String,
  argument: 'DURATION',
  deprecated: false,
  description:
    'How long to wait for the order to finish, counted from when it is sent, as a duration with a unit such as 30s or 2m (default: 1m). Reaching it exits 1 with the order ID, and the order may still go through',
} as const;

const orderNoWaitOption = {
  name: 'no-wait',
  shorthand: null,
  type: Boolean,
  deprecated: false,
  description:
    "Don't wait for the order to finish: exit once it's accepted, with the order ID",
} as const;

export const buySubcommand = {
  name: 'buy',
  aliases: [],
  description: 'Purchase a new domain name',
  arguments: [
    {
      name: 'domain',
      required: true,
    },
  ],
  options: [
    {
      ...amountOption,
      description:
        'Exact purchase price a person approved, in USD, as `vercel domains price <domain>` shows it. Not a maximum: any other amount charges nothing. Required without a terminal',
    },
    {
      name: 'use-billing-details',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      rejectsValue: true,
      description:
        "Fill registrant details you don't pass from the team's billing info (email and address). An address option that replaces a billing value skips the whole billing address",
    },
    contactOption('first-name', 'Registrant first name'),
    contactOption('last-name', 'Registrant last name'),
    contactOption('email', 'Registrant email'),
    contactOption(
      'phone',
      'Registrant phone with country code, such as +11122233344'
    ),
    contactOption('address', 'Registrant street address'),
    contactOption('city', 'Registrant city'),
    contactOption('state', 'Registrant state or province'),
    contactOption('zip', 'Registrant postal or ZIP code'),
    contactOption('country', 'Registrant 2-letter country code, such as US'),
    contactOption('company', 'Registrant company name (optional)'),
    {
      name: 'auto-renew',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      rejectsValue: true,
      description:
        'Renew the domain automatically at the end of each term. Without a terminal, pass --auto-renew or --no-auto-renew',
    },
    {
      name: 'no-auto-renew',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      rejectsValue: true,
      description: "Don't renew the domain automatically",
    },
    orderTimeoutOption,
    orderNoWaitOption,
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Buy a domain (shows the price and asks for contact details)',
      value: `${packageName} domains buy example.com`,
    },
    {
      name: 'Get the purchase price that a person approves before an agent or script buys',
      value: `${packageName} domains price example.com`,
    },
    {
      name: 'From an agent or script: buy at the exact approved price, with the billing info for the address',
      value: `${packageName} domains buy example.com --scope my-team --amount 20.00 --use-billing-details --first-name Jane --last-name Doe --phone +11122233344 --no-auto-renew`,
    },
  ],
} as const;

export const checkSubcommand = {
  name: 'check',
  aliases: [],
  description: 'Check whether one or more domains are available to buy',
  arguments: [
    {
      name: 'domain',
      required: true,
      multiple: true,
    },
  ],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Check if a domain is available',
      value: `${packageName} domains check example.com`,
    },
    {
      name: 'Check availability for multiple domains',
      value: `${packageName} domains check one.com two.com three.com`,
    },
    {
      name: 'JSON output',
      value: `${packageName} domains check example.com --json`,
    },
  ],
} as const;

export const moveSubcommand = {
  name: 'move',
  aliases: [],
  description: 'Move ownership of a domain name to another Vercel Team',
  arguments: [
    {
      name: 'domain',
      required: true,
    },
    {
      name: 'destination',
      required: true,
    },
  ],
  options: [
    {
      ...confirmNameOption,
      description: 'Approve the move by naming the domain',
    },
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
  ],
  examples: [
    {
      name: 'Move a domain without a prompt, once a person approves',
      value: `${packageName} domains move example.com acme --confirm-name example.com`,
    },
  ],
  consequence: 'destructive',
} as const;

export const transferInSubcommand = {
  name: 'transfer-in',
  aliases: [],
  description: 'Transfer in a domain name to Vercel',
  arguments: [
    {
      name: 'domain',
      required: true,
    },
  ],
  options: [
    {
      name: 'code',
      argument: 'CODE',
      shorthand: null,
      type: String,
      deprecated: false,
    },
  ],
  examples: [],
} as const;

export const autoRenewEnableSubcommand = {
  name: 'enable',
  aliases: [],
  description: 'Turn on automatic renewal for a registered domain',
  arguments: [
    {
      name: 'domain',
      required: true,
    },
  ],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Turn on automatic renewal',
      value: `${packageName} domains auto-renew enable example.com`,
    },
    {
      name: 'Turn on automatic renewal and print the result as JSON',
      value: `${packageName} domains auto-renew enable example.com --json`,
    },
  ],
} as const;

export const autoRenewDisableSubcommand = {
  name: 'disable',
  aliases: [],
  description: 'Turn off automatic renewal for a registered domain',
  arguments: [
    {
      name: 'domain',
      required: true,
    },
  ],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Turn off automatic renewal',
      value: `${packageName} domains auto-renew disable example.com`,
    },
  ],
} as const;

export const autoRenewSubcommand = {
  name: 'auto-renew',
  aliases: [],
  description: 'Turn automatic renewal on or off for a registered domain',
  arguments: [],
  subcommands: [autoRenewEnableSubcommand, autoRenewDisableSubcommand],
  // The old `auto-renew <domain> <on|off>` form reads these too.
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Turn on automatic renewal',
      value: `${packageName} domains auto-renew enable example.com`,
    },
    {
      name: 'Turn off automatic renewal',
      value: `${packageName} domains auto-renew disable example.com`,
    },
    {
      name: 'JSON output',
      value: `${packageName} domains auto-renew enable example.com --json`,
    },
  ],
} as const;

export const renewSubcommand = {
  descriptionTone: 'normal',
  name: 'renew',
  aliases: [],
  description:
    'Renew a registered domain before it expires (charges your account)',
  arguments: [
    {
      name: 'domain',
      required: true,
    },
  ],
  options: [
    {
      ...amountOption,
      description:
        'Exact renewal price a person approved, in USD, as `vercel domains price <domain>` shows it. Not a maximum: any other amount charges nothing. Required without a terminal',
    },
    orderTimeoutOption,
    orderNoWaitOption,
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Renew a domain (shows the renewal price and asks to confirm)',
      value: `${packageName} domains renew example.com`,
    },
    {
      name: 'Get the renewal price that a person approves before an agent or script renews',
      value: `${packageName} domains price example.com`,
    },
    {
      name: 'Renew at the exact approved price without prompting, and print the result as JSON',
      value: `${packageName} domains renew example.com --scope my-team --amount 20.00 --json`,
    },
  ],
} as const;

export const verifySubcommand = {
  name: 'verify',
  aliases: [],
  description:
    "Check a domain's DNS configuration and explain what to fix when it is misconfigured or unverified",
  arguments: [
    {
      name: 'domain',
      required: true,
    },
  ],
  options: [
    projectOption,
    {
      name: 'strict',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description:
        'Check DNS for the exact domain only, without falling back to the parent zone configuration',
    },
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Check why a domain is not working',
      value: `${packageName} domains verify example.com`,
    },
    {
      name: 'Check a domain against a specific project',
      value: `${packageName} domains verify example.com --project my-site`,
    },
    {
      name: 'JSON output (the exit code is non-zero when the domain is misconfigured or unverified)',
      value: `${packageName} domains verify example.com --json`,
    },
    {
      name: 'Agent-friendly output with status, reason, and suggested next commands',
      value: `${packageName} domains verify example.com --non-interactive`,
    },
  ],
} as const;

export const domainsCommand = {
  name: 'domains',
  aliases: ['domain'],
  description: 'Manage domains',
  arguments: [],
  subcommands: [
    listSubcommand,
    inspectSubcommand,
    addSubcommand,
    buySubcommand,
    checkSubcommand,
    moveSubcommand,
    priceSubcommand,
    searchSubcommand,
    transferInSubcommand,
    removeSubcommand,
    renewSubcommand,
    autoRenewSubcommand,
    verifySubcommand,
  ],
  options: [],
  examples: [
    {
      name: 'Renew a registered domain before it expires',
      placeholders: ['<DOMAIN>'],
      value: `${packageName} domains renew <DOMAIN>`,
    },
    {
      name: 'Turn on automatic renewal for a registered domain',
      placeholders: ['<DOMAIN>'],
      value: `${packageName} domains auto-renew enable <DOMAIN>`,
    },
  ],
} as const;
