import {
  allOption,
  jsonOption,
  limitOption,
  nextCursorOption,
  projectOption,
  yesOption,
} from '../../util/arg-common';
import { packageName } from '../../util/pkg-name';

const listOptions = [
  jsonOption,
  { ...limitOption, shorthand: 'n' },
  nextCursorOption,
  { ...projectOption, shorthand: 'p' },
] as const;

/** The `--status` values each list accepts. Headers are never auto-approved. */
export const listStatuses = {
  scripts: ['pending', 'approved', 'rejected', 'auto-approved'],
  headers: ['pending', 'approved', 'rejected'],
  connections: ['pending', 'approved', 'rejected', 'auto-approved'],
} as const;

const exampleIds = {
  scripts: 'https://js.stripe.com/v3/',
  headers: 'content-security-policy',
  connections: 'https://api.example.com/v1/events',
} as const;

const exampleJustifications = {
  scripts: 'Stripe Elements on checkout',
  headers: 'Allow Stripe in the policy',
  connections: 'Checkout analytics events',
} as const;

const exampleRejections = {
  scripts: 'Not used on checkout',
  headers: 'Unexpected policy change',
  connections: 'Unknown analytics endpoint',
} as const;

const rejectNotes = {
  scripts:
    "Pass the exact URL that list prints. Rejecting a script from your own domain doesn't block it, because Content Security Policy allows every same-origin script. Deny its path with a firewall rule instead.",
  headers:
    "Pass the header name that list prints. Each value of a header is rejected on its own, named by --hash. Without --hash, a terminal shows the one value that needs review and asks for the justification. Otherwise the command stops and gives the value's hash.",
  connections:
    "Pass the exact connection that list prints. A connection that a connection pattern covers can't be rejected on its own. Reject the pattern's row instead.",
} as const;

/** The API's limit on a review's justification, in characters. */
export const MAX_JUSTIFICATION_LENGTH = 1024;

/** `--message` on `approve` and `reject`: the justification for the decision. */
function messageOption(decision: 'approval' | 'rejection') {
  return {
    name: 'message',
    shorthand: null,
    type: String,
    argument: 'TEXT',
    deprecated: false,
    description: `Justification for the ${decision}, up to ${MAX_JUSTIFICATION_LENGTH} characters. Required unless a terminal can ask for it`,
  } as const;
}

/** `--hash` on `headers approve` and `headers reject`: the value to review. */
function hashOption(verb: 'approve' | 'reject') {
  return {
    name: 'hash',
    shorthand: null,
    type: String,
    argument: 'HASH',
    deprecated: false,
    description: `Hash of the value to ${verb}, as inspect prints it. Required unless a terminal shows the one value that needs review and asks for the justification`,
  } as const;
}

function collectionCommand(
  name: 'scripts' | 'headers' | 'connections',
  singular: 'script' | 'header' | 'connection'
) {
  return {
    name,
    aliases: [singular],
    description: `List, inspect, approve, and reject Page Integrity ${name}`,
    arguments: [],
    options: [jsonOption],
    subcommands: [
      {
        name: 'list',
        aliases: ['ls'],
        description: `List Page Integrity ${name} for a project`,
        arguments: [],
        options: [
          ...listOptions,
          {
            name: 'status',
            shorthand: null,
            type: [String],
            argument: 'STATUS',
            deprecated: false,
            description: `Only show ${name} with these statuses: ${listStatuses[name].join(', ')}. Repeatable and comma-separated${name === 'headers' ? '' : `. "approved" leaves out auto-approved ${name}`}`,
          },
          ...(name !== 'headers'
            ? [
                {
                  ...allOption,
                  description: `Include auto-approved ${name}`,
                },
              ]
            : []),
        ],
        examples: [
          {
            name: `List ${name} for the linked project`,
            value: `${packageName} page-integrity ${name} list`,
          },
          {
            name: `List ${name} that need review`,
            value: `${packageName} page-integrity ${name} list --status pending`,
          },
          {
            name: `List ${name} for a specific project`,
            value: `${packageName} page-integrity ${name} list --project storefront`,
          },
          {
            name: `List ${name} as JSON`,
            value: `${packageName} page-integrity ${name} list --json`,
          },
          ...(name !== 'headers'
            ? [
                {
                  name: `Include auto-approved ${name}`,
                  value: `${packageName} page-integrity ${name} list --all`,
                },
              ]
            : []),
        ],
        helpSections: [
          {
            title: 'Notes',
            body: [
              name === 'headers'
                ? '--limit counts header groups. Each value and status is displayed as a separate row.'
                : `Auto-approved ${name} are excluded by a server-side filter unless --all or --status auto-approved is set.`,
            ],
          },
        ],
      },
      {
        name: 'inspect',
        aliases: [],
        description: `Show details about a specific ${singular} resource`,
        arguments: [{ name: singular, required: true }],
        options: [jsonOption, { ...projectOption, shorthand: 'p' }],
        examples: [
          {
            name: `Inspect a ${singular}`,
            value: `${packageName} page-integrity ${name} inspect ${exampleIds[name]}`,
          },
          {
            name: `Inspect a ${singular} as JSON`,
            value: `${packageName} page-integrity ${name} inspect ${exampleIds[name]} --json`,
          },
        ],
        helpSections: [
          {
            title: 'Notes',
            body: [
              name === 'headers'
                ? 'Pass the header name that list prints. It matches regardless of case.'
                : `Pass the exact ${name === 'scripts' ? 'URL' : 'connection'} that list prints.`,
            ],
          },
        ],
      },
      {
        name: 'approve',
        aliases: [],
        description:
          name === 'headers'
            ? 'Approve a value of a header, recording a justification'
            : `Approve a ${singular}, recording a justification`,
        arguments: [{ name: singular, required: true }],
        options: [
          messageOption('approval'),
          ...(name === 'headers'
            ? [hashOption('approve')]
            : [
                {
                  name: 'production',
                  shorthand: null,
                  type: Boolean,
                  deprecated: false,
                  description:
                    'Approve for all environments, including Production',
                },
                {
                  name: 'no-production',
                  shorthand: null,
                  type: Boolean,
                  deprecated: false,
                  description:
                    'Approve for non-production environments only: Preview and custom environments',
                },
              ]),
          jsonOption,
          { ...projectOption, shorthand: 'p' },
        ],
        examples: [
          {
            name:
              name === 'headers'
                ? 'See the value that needs review, then type the justification'
                : `Approve a ${singular} for all environments`,
            value:
              name === 'headers'
                ? `${packageName} page-integrity ${name} approve ${exampleIds[name]}`
                : `${packageName} page-integrity ${name} approve ${exampleIds[name]} --message "${exampleJustifications[name]}"`,
          },
          name === 'headers'
            ? {
                name: 'Approve one value by its hash',
                placeholders: ['<HASH>'],
                value: `${packageName} page-integrity ${name} approve ${exampleIds[name]} --hash <HASH> --message "${exampleJustifications[name]}"`,
              }
            : {
                name: `Approve a ${singular} for non-production environments only`,
                value: `${packageName} page-integrity ${name} approve ${exampleIds[name]} --message "${exampleJustifications[name]}" --no-production`,
              },
          {
            name: 'Approve in CI and read the result as JSON',
            ...(name === 'headers' && { placeholders: ['<HASH>'] }),
            value: `${packageName} page-integrity ${name} approve ${exampleIds[name]}${name === 'headers' ? ' --hash <HASH>' : ''} --message "${exampleJustifications[name]}" --project storefront --json`,
          },
        ],
        helpSections: [
          {
            title: 'Notes',
            body: [
              name === 'headers'
                ? "Pass the header name that list prints. Each value of a header is approved on its own, named by --hash. Without --hash, a terminal shows the one value that needs review and asks for the justification. Otherwise the command stops and gives the value's hash."
                : `Pass the exact ${name === 'scripts' ? 'URL' : 'connection'} that list prints. Without --production or --no-production, a new approval covers all environments and an approved ${singular} keeps its environments, so approving it again changes nothing.`,
            ],
          },
        ],
      },
      {
        name: 'reject',
        aliases: [],
        description:
          name === 'headers'
            ? 'Reject a value of a header, recording a justification'
            : `Reject a ${singular}, recording a justification`,
        arguments: [{ name: singular, required: true }],
        options: [
          messageOption('rejection'),
          ...(name === 'headers' ? [hashOption('reject')] : []),
          jsonOption,
          { ...projectOption, shorthand: 'p' },
        ],
        examples: [
          {
            name:
              name === 'headers'
                ? 'See the value that needs review, then type the justification'
                : `Reject a ${singular}`,
            value:
              name === 'headers'
                ? `${packageName} page-integrity ${name} reject ${exampleIds[name]}`
                : `${packageName} page-integrity ${name} reject ${exampleIds[name]} --message "${exampleRejections[name]}"`,
          },
          ...(name === 'headers'
            ? [
                {
                  name: 'Reject one value by its hash',
                  placeholders: ['<HASH>'],
                  value: `${packageName} page-integrity ${name} reject ${exampleIds[name]} --hash <HASH> --message "${exampleRejections[name]}"`,
                },
              ]
            : []),
          {
            name: 'Reject in CI and read the result as JSON',
            ...(name === 'headers' && { placeholders: ['<HASH>'] }),
            value: `${packageName} page-integrity ${name} reject ${exampleIds[name]}${name === 'headers' ? ' --hash <HASH>' : ''} --message "${exampleRejections[name]}" --project storefront --json`,
          },
        ],
        helpSections: [
          {
            title: 'Notes',
            body: [rejectNotes[name]],
          },
        ],
      },
    ],
    examples: [],
  } as const;
}

export const scriptsCommand = collectionCommand('scripts', 'script');
export const headersCommand = collectionCommand('headers', 'header');
export const connectionsCommand = collectionCommand(
  'connections',
  'connection'
);

export const statusCommand = {
  name: 'status',
  aliases: [],
  default: true,
  description: 'Show monitoring, blocking, and what needs review',
  arguments: [],
  options: [jsonOption, { ...projectOption, shorthand: 'p' }],
  examples: [
    {
      name: 'Show status for the linked project',
      value: `${packageName} page-integrity`,
    },
    {
      name: 'Show status for a specific project as JSON',
      value: `${packageName} page-integrity status --project storefront --json`,
    },
  ],
} as const;

export const enableCommand = {
  name: 'enable',
  aliases: [],
  description: 'Start monitoring paths in report-only mode',
  arguments: [],
  options: [
    {
      name: 'path',
      shorthand: null,
      type: [String],
      argument: 'PATTERN',
      deprecated: false,
      description:
        'Path pattern to monitor, such as /checkout/:path*. Repeat for more paths',
    },
    {
      name: 'exact',
      shorthand: null,
      type: [String],
      argument: 'PATH',
      deprecated: false,
      description: 'Exact path to monitor. Repeat for more paths',
    },
    {
      name: 'regex',
      shorthand: null,
      type: [String],
      argument: 'REGEX',
      deprecated: false,
      description:
        'Regular expression for the paths to monitor. Repeat for more',
    },
    {
      ...yesOption,
      description: 'Reuse the saved paths without asking',
    },
    jsonOption,
    { ...projectOption, shorthand: 'p' },
  ],
  examples: [
    {
      name: 'Monitor everything under /checkout',
      value: `${packageName} page-integrity enable --path "/checkout/:path*"`,
    },
    {
      name: 'Monitor exact pages',
      value: `${packageName} page-integrity enable --exact /checkout --exact /cart`,
    },
    {
      name: 'Monitor with a regular expression',
      value: `${packageName} page-integrity enable --regex '^/(checkout|cart)(/.*)?$'`,
    },
    {
      name: 'Turn monitoring back on for the saved paths',
      value: `${packageName} page-integrity enable`,
    },
  ],
} as const;

export const disableCommand = {
  name: 'disable',
  aliases: [],
  description: 'Stop monitoring and turn off blocking',
  arguments: [],
  options: [
    { ...yesOption, description: 'Skip the confirmation prompt' },
    jsonOption,
    { ...projectOption, shorthand: 'p' },
  ],
  examples: [
    {
      name: 'Turn off Page Integrity for the linked project',
      value: `${packageName} page-integrity disable`,
    },
    {
      name: 'Turn it off without a prompt',
      value: `${packageName} page-integrity disable --project storefront --yes`,
    },
  ],
} as const;

export const pageIntegrityCommand = {
  name: 'page-integrity',
  aliases: [],
  hidden: true,
  summary:
    'Monitor and block the scripts, headers, and connections your pages load',
  description:
    'Page Integrity protects your pages from unexpected client-side code. It records the scripts, security headers, and outgoing connections your pages load, notifies you when they change, and can block new or changed ones until you approve them. ' +
    'From the CLI you can check status, turn monitoring on and off, and review scripts, headers, and connections. ' +
    'Learn more: https://vercel.com/docs/vercel-firewall/page-integrity',
  arguments: [],
  options: [jsonOption],
  subcommands: [
    statusCommand,
    enableCommand,
    disableCommand,
    scriptsCommand,
    headersCommand,
    connectionsCommand,
  ],
  examples: [],
} as const;

export const collectionCommands = {
  scripts: scriptsCommand,
  headers: headersCommand,
  connections: connectionsCommand,
};

type CollectionSubcommand =
  (typeof collectionCommands)[keyof typeof collectionCommands]['subcommands'][number];

/** A collection's subcommand by name, so no caller depends on its position. */
export function collectionSubcommand<Name extends CollectionSubcommand['name']>(
  collection: keyof typeof collectionCommands,
  name: Name
): Extract<CollectionSubcommand, { name: Name }> {
  const subcommands: readonly CollectionSubcommand[] =
    collectionCommands[collection].subcommands;
  return subcommands.find(subcommand => subcommand.name === name) as Extract<
    CollectionSubcommand,
    { name: Name }
  >;
}
