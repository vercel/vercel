import {
  confirmNameOption,
  effectsDigestOption,
  formatOption,
  gitBranchOption,
  jsonOption,
  nextCursorOption,
  projectOption,
  yesOption,
} from '../../util/arg-common';
import { packageName } from '../../util/pkg-name';

// Hidden: `--trigger-branch` is the old name of `--git-branch`.
const triggerBranchOption = {
  name: 'trigger-branch',
  shorthand: null,
  type: String,
  argument: 'BRANCH',
  deprecated: true,
  description: 'Deprecated alias for `--git-branch`',
} as const;

export const createSubcommand = {
  name: 'create',
  aliases: [],
  dynamicHelp: true,
  description:
    'Create a new connector\n\nAccepts a known service (slack, notion, okta) or the URL of an OAuth or MCP server (mcp.notion.com/mcp). Run `create <service> --help` to see how a specific service can be connected to.',
  arguments: [
    {
      name: 'service',
      required: true,
    },
  ],
  options: [
    {
      name: 'name',
      shorthand: null,
      deprecatedShorthand: 'n',
      type: String,
      argument: 'NAME',
      deprecated: false,
      description: 'Name of the connector',
    },
    {
      name: 'triggers',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Enable webhook triggers for this connector',
    },
    {
      name: 'trigger-input',
      shorthand: null,
      type: String,
      argument: 'JSON',
      deprecated: false,
      description:
        'Trigger input with verification and optional registration objects. Requires --triggers. Use @<path> or @- for secrets; manual webhook setup still requires an interactive terminal and cannot use piped stdin. Run create <service> --help for fields and examples.',
    },
    {
      name: 'trigger-event',
      shorthand: null,
      type: [String],
      argument: 'EVENT',
      deprecated: false,
      description:
        "Webhook event to receive. Repeatable. Requires --triggers and replaces the provider's default events.",
    },
    {
      name: 'trigger-project',
      shorthand: null,
      type: String,
      argument: 'PROJECT',
      deprecated: false,
      description:
        'Target a project by name or ID instead of the linked project. Requires --triggers.',
    },
    {
      name: 'trigger-path',
      shorthand: null,
      type: String,
      argument: 'PATH',
      deprecated: false,
      description:
        'Set the path on the destination project that receives forwarded webhooks. Requires --triggers.',
    },
    {
      ...gitBranchOption,
      description:
        'Target a preview deployment by Git branch name. Omit the option to target production. Cannot be combined with --trigger-environment. Requires --triggers.',
    },
    triggerBranchOption,
    {
      name: 'trigger-environment',
      shorthand: null,
      type: String,
      argument: 'ENVIRONMENT',
      deprecated: false,
      description:
        'Target a custom environment by slug or stable ID. Cannot be combined with --git-branch. Requires --triggers.',
    },
    {
      name: 'connection-method',
      shorthand: null,
      type: String,
      argument: 'METHOD',
      deprecated: false,
      description:
        'How to connect to the service (e.g. oauth, mcp, api-key). Run without it to choose interactively; the error lists the valid values for a service.',
    },
    {
      name: 'target',
      shorthand: null,
      type: String,
      argument: 'TARGET',
      deprecated: false,
      description:
        "Which of the service's products to connect to (e.g. api, mcp). Only needed when a service exposes more than one.",
    },
    {
      name: 'param',
      shorthand: null,
      type: [String],
      argument: 'KEY=VALUE',
      deprecated: false,
      description:
        'Value for a connection method template field (e.g. domain=acme.okta.com). Repeatable.',
    },
    {
      ...yesOption,
      description: 'Skip the single-connection-method confirmation prompt',
    },
    {
      name: 'data',
      shorthand: null,
      type: String,
      argument: 'JSON',
      deprecated: false,
      description:
        'JSON object for non-managed connector creation. When set, posts directly to the connector create API. Pass `@<path>` to read from a file or `@-` to read from stdin — recommended for secrets (e.g. client secrets), which leak into shell history when passed inline.',
    },
    {
      name: 'connector-type',
      shorthand: null,
      type: String,
      argument: 'TYPE',
      deprecated: false,
      description:
        'Connector type for non-managed creation (default: resolved from the service).',
    },
    {
      name: 'icon',
      shorthand: null,
      type: String,
      argument: 'PATH',
      deprecated: false,
      description:
        'Path to a PNG or JPEG image to use as the connector icon (uploaded to Vercel)',
    },
    {
      name: 'background-color',
      shorthand: null,
      type: String,
      argument: 'HEX',
      deprecated: false,
      description: 'Background color for the connector icon (e.g. #1A2B3C)',
    },
    {
      name: 'accent-color',
      shorthand: null,
      type: String,
      argument: 'HEX',
      deprecated: false,
      description: 'Accent color for the connector icon (e.g. #1A2B3C)',
    },
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Create a Slack app',
      value: `${packageName} connect create slack`,
    },
    {
      name: 'Create with a custom name',
      value: `${packageName} connect create slack --name my-bot`,
    },
    {
      name: 'Create with webhook triggers enabled',
      value: `${packageName} connect create slack --name my-bot --triggers`,
    },
    {
      name: 'Create with selected webhook events',
      value: `${packageName} connect create linear --name linear --triggers --trigger-event Issue --trigger-event Comment --trigger-event Project`,
    },
    {
      name: 'Create with trigger input from a file (discover fields with create <service> --help)',
      value: `${packageName} connect create resend --connection-method api-key --name resend --data @key.json --triggers --trigger-input @triggers.json`,
    },
    {
      name: 'Create with a custom trigger path',
      value: `${packageName} connect create github --name github --triggers --trigger-path /eve/v1/github`,
    },
    {
      name: 'Create with branch-specific trigger routing',
      value: `${packageName} connect create github --name github --triggers --trigger-path /api/webhooks --git-branch staging`,
    },
    {
      name: 'Create with trigger routing on another project',
      value: `${packageName} connect create github --name github --triggers --trigger-project my-api --trigger-path /api/webhooks`,
    },
    {
      name: 'Create with branding (icon and colors)',
      value: `${packageName} connect create slack --name my-bot --icon ./logo.png --background-color '#1A2B3C' --accent-color '#FF0066'`,
    },
    {
      name: 'Create with a specific connection method',
      value: `${packageName} connect create notion --connection-method mcp --name notion-mcp`,
    },
    {
      name: 'Create with an API key, reading it from a file',
      value: `${packageName} connect create notion --connection-method api-key --name notion --data @key.json`,
    },
    {
      name: 'Create from a connection method that needs template values',
      value: `${packageName} connect create okta --connection-method custom-server --param domain=acme.okta.com --param auth_server_id=default --name okta --data @creds.json`,
    },
    {
      name: 'Target a specific product of a service',
      value: `${packageName} connect create notion --target api --connection-method oauth --name notion --data @creds.json`,
    },
    {
      name: 'Create a non-managed connector from explicit data',
      value: `${packageName} connect create mcp.linear.app --name linear --data '{"clientId":"abc123"}'`,
    },
    {
      name: 'Create a non-managed connector, reading credentials from a file (keeps secrets out of shell history)',
      value: `${packageName} connect create slack --name my-bot --connector-type slack --data @slack-app.json`,
    },
    {
      name: 'Create a non-managed connector, reading credentials from stdin',
      value: `cat slack-app.json | ${packageName} connect create slack --name my-bot --connector-type slack --data @-`,
    },
    {
      name: 'Output as JSON',
      value: `${packageName} connect create slack --json`,
    },
  ],
} as const;

export const updateSubcommand = {
  name: 'update',
  aliases: [],
  description: 'Update connector branding or triggers',
  arguments: [
    {
      name: 'id',
      required: true,
    },
  ],
  options: [
    {
      name: 'triggers',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description:
        'Enable triggers using the same setup as connector creation. Already enabled triggers are unchanged. Cannot be combined with --no-triggers.',
    },
    {
      name: 'trigger-input',
      shorthand: null,
      type: String,
      argument: 'JSON',
      deprecated: false,
      description:
        'Trigger input with verification and optional registration objects. Requires --triggers on a disabled connector. Use @<path> or @- for secrets. Discover required fields and examples with connect create <service> --help (or --help --json). Manual setup requires an interactive terminal and cannot use piped stdin.',
    },
    {
      name: 'no-triggers',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description:
        'Disable triggers and clear trigger setup data. Verification and registration can only run again after triggers are disabled and re-enabled. Re-enable with --triggers.',
    },
    {
      name: 'icon',
      shorthand: null,
      type: String,
      argument: 'PATH',
      deprecated: false,
      description:
        'Path to a PNG or JPEG image to use as the connector icon (uploaded to Vercel)',
    },
    {
      name: 'background-color',
      shorthand: null,
      type: String,
      argument: 'HEX',
      deprecated: false,
      description: 'Background color for the connector icon (e.g. #1A2B3C)',
    },
    {
      name: 'accent-color',
      shorthand: null,
      type: String,
      argument: 'HEX',
      deprecated: false,
      description: 'Accent color for the connector icon (e.g. #1A2B3C)',
    },
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Enable triggers with interactive setup',
      value: `${packageName} connect update scl_abc123 --triggers`,
    },
    {
      name: 'Enable triggers with verification and registration input from a file',
      value: `${packageName} connect update scl_abc123 --triggers --trigger-input @triggers.json --json`,
    },
    {
      name: 'Disable triggers for a connector',
      value: `${packageName} connect update scl_abc123 --no-triggers`,
    },
    {
      name: 'Update the connector icon',
      value: `${packageName} connect update scl_abc123 --icon ./logo.png`,
    },
    {
      name: 'Update the connector colors',
      value: `${packageName} connect update scl_abc123 --background-color '#1A2B3C' --accent-color '#FF0066'`,
    },
    {
      name: 'Output as JSON',
      value: `${packageName} connect update scl_abc123 --icon ./logo.png --json`,
    },
  ],
} as const;

export const listSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description:
    'List connectors linked to the current project (falls back to every connector in the team when no project is linked or when --all-projects is set)',
  arguments: [],
  options: [
    {
      name: 'all-projects',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description:
        'List every connector in the team, regardless of project link',
    },
    {
      name: 'limit',
      shorthand: 'n',
      type: Number,
      argument: 'COUNT',
      deprecated: false,
      description: 'Number of connectors to return per page',
    },
    {
      name: 'next',
      shorthand: null,
      type: String,
      argument: 'CURSOR',
      deprecated: false,
      description:
        'Show the next page using the cursor from the previous output',
    },
    {
      name: 'query',
      shorthand: 'q',
      type: String,
      argument: 'TEXT',
      deprecated: false,
      description: 'Search connectors by name or UID',
    },
    // Hidden: `--search` is the old name of `--query`.
    {
      name: 'search',
      shorthand: null,
      type: String,
      argument: 'TEXT',
      deprecated: true,
      description: 'Deprecated alias for `--query`',
    },
    {
      name: 'service',
      shorthand: null,
      type: [String],
      argument: 'NAME',
      deprecated: false,
      description:
        'Filter by service name (e.g. slack, mcp.linear.app). Repeatable.',
    },
    {
      name: 'type',
      shorthand: null,
      type: [String],
      argument: 'TYPE',
      deprecated: false,
      description:
        'Filter by connector type (slack, github, oauth, custom). Repeatable.',
    },
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'List connectors linked to the current project',
      value: `${packageName} connect list`,
    },
    {
      name: 'List every connector in the team',
      value: `${packageName} connect list --all-projects`,
    },
    {
      name: 'Filter by connector type',
      value: `${packageName} connect list --type slack`,
    },
    {
      name: 'Filter by multiple types',
      value: `${packageName} connect list --type oauth --type github`,
    },
    {
      name: 'Filter by service name',
      value: `${packageName} connect list --service mcp.linear.app`,
    },
    {
      name: 'Search by text',
      value: `${packageName} connect list --query linear`,
    },
    {
      name: 'Combine filters',
      value: `${packageName} connect list --type oauth --query prod`,
    },
    {
      name: 'Limit the number of results',
      value: `${packageName} connect list --limit 10`,
    },
    {
      name: 'Show the next page, using the cursor from the previous output',
      placeholders: ['<CURSOR>'],
      value: `${packageName} connect list --next <CURSOR>`,
    },
    {
      name: 'Output as JSON',
      value: `${packageName} connect list --json`,
    },
  ],
} as const;

export const removeSubcommand = {
  name: 'delete',
  aliases: ['rm', 'del', 'remove'],
  description: 'Delete a connector',
  arguments: [
    {
      name: 'connector',
      required: true,
    },
  ],
  options: [
    {
      name: 'disconnect-all',
      description:
        'Disconnects all projects from the connector before deletion',
      shorthand: null,
      deprecatedShorthand: 'a',
      type: Boolean,
      deprecated: false,
    },
    {
      ...confirmNameOption,
      description: 'Approve the deletion by naming the connector ID',
    },
    effectsDigestOption,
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
      name: 'Delete a connector by ID',
      value: `${packageName} connect delete scl_abc123`,
    },
    {
      name: 'Delete a connector by UID',
      value: `${packageName} connect delete slack/my-bot`,
    },
    {
      name: 'Disconnect all projects from a connector, then delete it',
      value: [
        `${packageName} connect delete scl_abc123 --disconnect-all`,
        `${packageName} connect delete slack/my-bot --disconnect-all`,
      ],
    },
    {
      name: 'Delete a connector without a prompt, once a person approves',
      value: `${packageName} connect delete scl_abc123 --confirm-name scl_abc123`,
    },
    {
      name: 'Output as JSON',
      value: `${packageName} connect delete scl_abc123 --json --confirm-name scl_abc123`,
    },
  ],
  consequence: 'destructive',
} as const;

export const tokenSubcommand = {
  name: 'token',
  aliases: [],
  description:
    'Get a token for a connector (accepts a connector ID like scl_abc or a UID like slack/my-bot)',
  arguments: [
    {
      name: 'id',
      required: true,
    },
  ],
  options: [
    {
      name: 'subject',
      shorthand: null,
      deprecatedShorthand: 's',
      type: String,
      argument: 'TYPE',
      deprecated: false,
      description:
        'Subject type: "user" (acts on behalf of you) or "app" (uses the connector\'s default installation) (default: "user")',
    },
    {
      name: 'installation',
      shorthand: null,
      type: String,
      argument: 'INSTALLATION',
      deprecated: false,
      description:
        "Target a specific installation (only useful with --subject app) (default: the connector's default installation)",
    },
    // Hidden: `--installation-id` is the old name of `--installation`.
    {
      name: 'installation-id',
      shorthand: null,
      type: String,
      argument: 'ID',
      deprecated: true,
      description: 'Deprecated alias for `--installation`',
    },
    {
      name: 'scopes',
      shorthand: null,
      type: String,
      argument: 'SCOPES',
      deprecated: false,
      description:
        'Scopes (comma- or space-separated) (default: connector defaults)',
    },
    {
      name: 'no-default-scopes',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Do not request the connector default scopes',
    },
    yesOption,
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Get a user token by connector ID',
      value: `${packageName} connect token scl_abc123`,
    },
    {
      name: 'Get a token by connector UID',
      value: `${packageName} connect token slack/my-bot`,
    },
    {
      name: 'Get an app token (default installation)',
      value: `${packageName} connect token scl_abc123 --subject app`,
    },
    {
      name: 'Get an app token for a specific installation',
      value: `${packageName} connect token scl_abc123 --subject app --installation inst_1`,
    },
    {
      name: 'Open the browser automatically if authorization/installation is required',
      value: `${packageName} connect token scl_abc123 --yes`,
    },
    {
      name: 'Output as JSON (includes expiresAt, installationId, etc.)',
      value: `${packageName} connect token scl_abc123 --json`,
    },
  ],
} as const;

export const revokeTokensSubcommand = {
  name: 'revoke-tokens',
  aliases: [],
  description: 'Revoke tokens issued from a connector',
  arguments: [
    {
      name: 'connector',
      required: true,
    },
  ],
  options: [
    {
      name: 'my-tokens',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Revoke only your own tokens for this connector',
    },
    {
      name: 'all-tokens',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description:
        'Revoke every token for all users and installations. Requires team owner or member permissions.',
    },
    {
      ...confirmNameOption,
      description: 'Approve revoking the tokens by naming the connector ID',
    },
    effectsDigestOption,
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
      name: 'Interactively select which tokens to revoke',
      value: `${packageName} connect revoke-tokens scl_abc123`,
    },
    {
      name: 'Revoke only your own tokens',
      value: `${packageName} connect revoke-tokens scl_abc123 --my-tokens`,
    },
    {
      name: 'Revoke all tokens for all users',
      value: `${packageName} connect revoke-tokens scl_abc123 --all-tokens`,
    },
    {
      name: 'Revoke your tokens without a prompt, once a person approves',
      value: `${packageName} connect revoke-tokens scl_abc123 --my-tokens --confirm-name scl_abc123`,
    },
    {
      name: 'Output as JSON',
      value: `${packageName} connect revoke-tokens scl_abc123 --my-tokens --confirm-name scl_abc123 --json`,
    },
  ],
  consequence: 'destructive',
} as const;

export const openSubcommand = {
  name: 'open',
  aliases: [],
  description: 'Open a connector in the Vercel dashboard',
  arguments: [
    {
      name: 'id',
      required: true,
    },
  ],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Open a connector by ID',
      value: `${packageName} connect open scl_abc123`,
    },
    {
      name: 'Open a connector by UID',
      value: `${packageName} connect open slack/my-bot`,
    },
    {
      name: 'Print the dashboard URL as JSON',
      value: `${packageName} connect open scl_abc123 --json`,
    },
  ],
} as const;

export const attachSubcommand = {
  name: 'attach',
  aliases: [],
  description:
    'Attach a Vercel project to a connector for one or more environments',
  arguments: [
    {
      name: 'connector',
      required: true,
    },
  ],
  options: [
    {
      name: 'environment',
      shorthand: 'e',
      type: [String],
      argument: 'ENVIRONMENT',
      deprecated: false,
      description:
        'Environments to enable by system name, custom slug, or custom ID. Repeatable and comma-separated (default: production, preview, and development).',
    },
    {
      ...projectOption,
      shorthand: 'p',
      description: 'Project name or ID (default: current linked project)',
    },
    {
      name: 'triggers',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description:
        'Also register this project as a trigger destination so the connector forwards verified webhooks to it (max 3 destinations per connector)',
    },
    {
      ...gitBranchOption,
      description:
        'Target a preview deployment by Git branch name. Omit the option to target production. Cannot be combined with --trigger-environment. Only valid with --triggers.',
    },
    triggerBranchOption,
    {
      name: 'trigger-environment',
      shorthand: null,
      type: String,
      argument: 'ENVIRONMENT',
      deprecated: false,
      description:
        'Target a custom environment by slug or stable ID. Cannot be combined with --git-branch. Only valid with --triggers.',
    },
    {
      name: 'trigger-path',
      shorthand: null,
      type: String,
      argument: 'PATH',
      deprecated: false,
      description:
        'Path on the destination project that receives the forwarded webhook (default: /{service}). Only valid with --triggers.',
    },
    {
      ...yesOption,
      description: 'Skip the confirmation prompt',
    },
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Attach the current project for all system environments',
      value: `${packageName} connect attach scl_abc123`,
    },
    {
      name: 'Restrict to specific environments',
      value: `${packageName} connect attach scl_abc123 -e production -e preview`,
    },
    {
      name: 'Attach to a custom environment by slug',
      value: `${packageName} connect attach scl_abc123 -e qa`,
    },
    {
      name: 'Attach to a custom environment by stable ID',
      value: `${packageName} connect attach scl_abc123 -e env_qa123`,
    },
    {
      name: 'Attach a different project by name',
      value: `${packageName} connect attach slack/my-bot --project my-app`,
    },
    {
      name: 'Attach and register the project as a trigger destination',
      value: `${packageName} connect attach scl_abc123 --triggers`,
    },
    {
      name: 'Attach and register a preview-branch trigger destination',
      value: `${packageName} connect attach scl_abc123 --triggers --git-branch staging --trigger-path /slack`,
    },
    {
      name: 'Attach and register a custom-environment trigger destination',
      value: `${packageName} connect attach scl_abc123 --triggers --trigger-environment qa --trigger-path /slack`,
    },
    {
      name: 'Non-interactive output as JSON',
      value: `${packageName} connect attach scl_abc123 --yes --json`,
    },
  ],
} as const;

export const detachSubcommand = {
  name: 'detach',
  aliases: [],
  description: 'Detach a Vercel project from a connector',
  arguments: [
    {
      name: 'connector',
      required: true,
    },
  ],
  options: [
    {
      ...projectOption,
      shorthand: 'p',
      description: 'Project name or ID (default: current linked project)',
    },
    {
      ...confirmNameOption,
      description: 'Approve the detach by naming the project',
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
      name: 'Detach the current project from a connector',
      value: `${packageName} connect detach scl_abc123`,
    },
    {
      name: 'Detach a different project by name',
      value: `${packageName} connect detach slack/my-bot --project my-app`,
    },
    {
      name: 'Detach without a prompt, once a person approves',
      value: `${packageName} connect detach scl_abc123 --project my-app --confirm-name my-app`,
    },
    {
      name: 'Non-interactive output as JSON',
      value: `${packageName} connect detach scl_abc123 --project my-app --confirm-name my-app --json`,
    },
  ],
  consequence: 'destructive',
} as const;

export const contactsAddSubcommand = {
  name: 'add',
  aliases: [],
  description: 'Add a phone contact that a connector may message',
  arguments: [
    {
      name: 'connector',
      required: true,
    },
  ],
  options: [
    {
      name: 'phone-number',
      shorthand: null,
      type: String,
      argument: 'PHONE',
      deprecated: false,
      description: 'Contact phone number in E.164 format (e.g. +12025551234)',
    },
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Add a contact by connector ID',
      value: `${packageName} connect contacts add scl_abc123 --phone-number +12025551234`,
    },
    {
      name: 'Add a contact by connector UID',
      value: `${packageName} connect contacts add linq/support --phone-number +12025551234`,
    },
    {
      name: 'Output the verification result as JSON',
      value: `${packageName} connect contacts add scl_abc123 --phone-number +12025551234 --json`,
    },
  ],
} as const;

export const contactsSubcommand = {
  name: 'contacts',
  aliases: [],
  description: 'Manage phone contacts for connectors',
  arguments: [],
  options: [],
  subcommands: [contactsAddSubcommand],
  examples: [
    {
      name: 'Add a contact',
      value: `${packageName} connect contacts add scl_abc123 --phone-number +12025551234`,
    },
  ],
} as const;

export const discoverSubcommand = {
  name: 'discover',
  aliases: [],
  description:
    'Discover services you can create a connector for\n\nMatches the query against service names, aliases, keywords, and descriptions.',
  arguments: [
    {
      name: 'query',
      required: false,
    },
  ],
  options: [
    {
      name: 'category',
      shorthand: null,
      type: [String],
      argument: 'SLUG',
      deprecated: false,
      description: `Filter by category. Repeatable. Run \`${packageName} connect categories\` for valid slugs.`,
    },
    {
      name: 'connection-method',
      shorthand: null,
      type: [String],
      argument: 'METHOD',
      deprecated: false,
      description:
        'Filter by connection method (oauth, api-key, mcp, or a service-specific method). Repeatable.',
    },
    {
      name: 'target',
      shorthand: null,
      type: [String],
      argument: 'TARGET',
      deprecated: false,
      description:
        'Filter by the product a service exposes (e.g. mcp). Repeatable.',
    },
    {
      name: 'supports-triggers',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Only show services that can forward webhook triggers',
    },
    {
      name: 'limit',
      shorthand: 'n',
      type: Number,
      argument: 'COUNT',
      deprecated: false,
      description: 'Number of services to return (default: 50, max: 500)',
    },
    {
      name: 'next',
      shorthand: null,
      type: String,
      argument: 'CURSOR',
      deprecated: false,
      description:
        'Show the next page using the cursor from the previous output',
    },
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Discover services',
      value: `${packageName} connect discover`,
    },
    {
      name: 'Search for a service',
      value: `${packageName} connect discover crm`,
    },
    {
      name: 'Filter by category',
      value: `${packageName} connect discover --category ai --category data`,
    },
    {
      name: 'Find services with an MCP server',
      value: `${packageName} connect discover --connection-method mcp`,
    },
    {
      name: 'Find services that support webhook triggers',
      value: `${packageName} connect discover --supports-triggers`,
    },
    {
      name: 'Show the next page, using the cursor from the previous output',
      placeholders: ['<CURSOR>'],
      value: `${packageName} connect discover --next <CURSOR>`,
    },
    {
      name: 'Output as JSON',
      value: `${packageName} connect discover --json`,
    },
  ],
} as const;

export const categoriesSubcommand = {
  name: 'categories',
  aliases: [],
  description: 'List the categories services are grouped into',
  arguments: [],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'List categories',
      value: `${packageName} connect categories`,
    },
    {
      name: 'Output as JSON',
      value: `${packageName} connect categories --json`,
    },
  ],
} as const;

const connectorRequestStatusValues =
  'pending, approved, rejected, withdrawn, provisioning, provisioned, or provisioning-unknown';

const connectorRequestRevisionOption = {
  name: 'revision',
  shorthand: null,
  type: String,
  argument: 'REVISION',
  deprecated: false,
  description:
    'Act only on this revision, as `inspect` prints it (`sha256:…`, or at least its first 6 characters); fails if the request has changed since (default: the current revision)',
} as const;

export const requestsListSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description:
    "List connector requests in the team's queue, newest first. Shows every request you can read: the whole queue for Connect readers, otherwise only your own.",
  arguments: [],
  options: [
    {
      name: 'status',
      shorthand: null,
      type: String,
      argument: 'STATUS',
      deprecated: false,
      description: `Only list requests with this status: ${connectorRequestStatusValues}`,
    },
    {
      name: 'mine',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Only list requests you submitted',
    },
    {
      ...projectOption,
      description:
        'Only list requests for this project, by name or ID (default: every project and team-level request)',
    },
    nextCursorOption,
    jsonOption,
  ],
  examples: [
    {
      name: "List the team's connector requests",
      value: `${packageName} connect requests list`,
    },
    {
      name: 'List requests waiting for review',
      value: `${packageName} connect requests list --status pending`,
    },
    {
      name: 'List your own requests',
      value: `${packageName} connect requests list --mine`,
    },
    {
      name: 'List requests for one project',
      value: `${packageName} connect requests list --project my-app`,
    },
    {
      name: 'Output as JSON',
      value: `${packageName} connect requests list --json`,
    },
  ],
} as const;

export const requestsInspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description:
    'Show a connector request: its target, status, review and the actions you can take',
  arguments: [
    {
      name: 'request',
      required: true,
    },
  ],
  options: [jsonOption],
  examples: [
    {
      name: 'Show a connector request',
      value: `${packageName} connect requests inspect cdr_3f2a9c1e-8b4d-4e6f-a1b2-c3d4e5f60718`,
    },
    {
      name: 'Output the request, including its manifest, as JSON',
      value: `${packageName} connect requests inspect cdr_3f2a9c1e-8b4d-4e6f-a1b2-c3d4e5f60718 --json`,
    },
  ],
} as const;

export const requestsCreateSubcommand = {
  name: 'create',
  aliases: [],
  description:
    'Request a connector for a reviewer to approve and create, for the linked project, another project (--project), or the team (--no-project)',
  arguments: [],
  options: [
    {
      name: 'name',
      shorthand: null,
      type: String,
      argument: 'NAME',
      deprecated: false,
      description: 'Name of the requested connector (required)',
    },
    {
      name: 'data',
      shorthand: null,
      type: String,
      argument: 'JSON',
      deprecated: false,
      description:
        "Connect manifest to request, as JSON (required). Pass `@<path>` to read it from a file or `@-` to read it from stdin, which keeps secrets out of shell history. Put secrets only in the connector type's encrypted fields in the create body of a `https://vercel.com/schemas/connect/create-request/v1` manifest (such as `create.body.data.clientSecret`); Vercel stores them write-only and never shows them again.",
    },
    {
      name: 'reason',
      shorthand: null,
      type: String,
      argument: 'TEXT',
      deprecated: false,
      description: 'Why you need the connector, shown to reviewers',
    },
    {
      ...projectOption,
      description:
        'Request the connector for this project, by name or ID (default: linked project)',
    },
    {
      name: 'no-project',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description:
        'Request a team-level connector, not linked to a project. Cannot be combined with --project.',
    },
    {
      name: 'environment',
      shorthand: 'e',
      type: [String],
      argument: 'ENVIRONMENT',
      deprecated: false,
      description:
        'Project environment to request access for, by system name, custom slug or custom ID. Repeatable and comma-separated. Requires --project (default: production, preview, and development).',
    },
    {
      ...gitBranchOption,
      description:
        'Limit a preview request to one Git branch. Requires --project; implies --environment preview.',
    },
    jsonOption,
  ],
  examples: [
    {
      name: 'Request a team-level connector',
      value: `${packageName} connect requests create --name support-bot --data @manifest.json --no-project --reason "Support triage"`,
    },
    {
      name: 'Request a connector for a project',
      value: `${packageName} connect requests create --name linear --data @manifest.json --project my-app`,
    },
    {
      name: 'Request a connector for one preview branch',
      value: `${packageName} connect requests create --name linear --data @manifest.json --project my-app --git-branch feature-x`,
    },
    {
      name: 'Read the manifest from stdin',
      value: `cat manifest.json | ${packageName} connect requests create --name linear --data @-`,
    },
    {
      name: 'Output as JSON',
      value: `${packageName} connect requests create --name linear --data @manifest.json --json`,
    },
  ],
} as const;

export const requestsApproveSubcommand = {
  name: 'approve',
  aliases: [],
  description:
    'Approve a pending connector request. Approval creates no connector; create it from the request in the dashboard.',
  arguments: [
    {
      name: 'request',
      required: true,
    },
  ],
  options: [
    {
      name: 'reason',
      shorthand: null,
      type: String,
      argument: 'TEXT',
      deprecated: false,
      description: 'Note for the requester (max 100 characters)',
    },
    connectorRequestRevisionOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Approve a connector request',
      value: `${packageName} connect requests approve cdr_3f2a9c1e-8b4d-4e6f-a1b2-c3d4e5f60718`,
    },
    {
      name: 'Approve only the revision you reviewed',
      value: `${packageName} connect requests approve cdr_3f2a9c1e-8b4d-4e6f-a1b2-c3d4e5f60718 --revision sha256:9b1e4f07`,
    },
    {
      name: 'Output as JSON',
      value: `${packageName} connect requests approve cdr_3f2a9c1e-8b4d-4e6f-a1b2-c3d4e5f60718 --json`,
    },
  ],
} as const;

export const requestsRejectSubcommand = {
  name: 'reject',
  aliases: [],
  description:
    'Reject a pending connector request, or revoke an approval before the connector is created',
  arguments: [
    {
      name: 'request',
      required: true,
    },
  ],
  options: [
    {
      name: 'reason',
      shorthand: null,
      type: String,
      argument: 'TEXT',
      deprecated: false,
      description: 'Why the request was rejected (max 100 characters)',
    },
    connectorRequestRevisionOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Reject a connector request with a reason',
      value: `${packageName} connect requests reject cdr_3f2a9c1e-8b4d-4e6f-a1b2-c3d4e5f60718 --reason "Use the shared Linear connector"`,
    },
    {
      name: 'Output as JSON',
      value: `${packageName} connect requests reject cdr_3f2a9c1e-8b4d-4e6f-a1b2-c3d4e5f60718 --json`,
    },
  ],
} as const;

export const requestsWithdrawSubcommand = {
  name: 'withdraw',
  aliases: [],
  description: 'Withdraw a pending connector request you submitted',
  arguments: [
    {
      name: 'request',
      required: true,
    },
  ],
  options: [connectorRequestRevisionOption, jsonOption],
  examples: [
    {
      name: 'Withdraw your connector request',
      value: `${packageName} connect requests withdraw cdr_3f2a9c1e-8b4d-4e6f-a1b2-c3d4e5f60718`,
    },
    {
      name: 'Output as JSON',
      value: `${packageName} connect requests withdraw cdr_3f2a9c1e-8b4d-4e6f-a1b2-c3d4e5f60718 --json`,
    },
  ],
} as const;

// Hidden from `connect --help` until the `connex-connector-requests` flag is
// broadly on; every route returns 404 for teams without it. It still runs
// when invoked directly.
export const requestsSubcommand = {
  name: 'requests',
  aliases: [],
  hidden: true,
  description:
    'Request connectors for review, and approve or reject requests from your team',
  arguments: [],
  options: [],
  subcommands: [
    requestsListSubcommand,
    requestsInspectSubcommand,
    requestsCreateSubcommand,
    requestsApproveSubcommand,
    requestsRejectSubcommand,
    requestsWithdrawSubcommand,
  ],
  examples: [
    {
      name: 'List requests waiting for review',
      value: `${packageName} connect requests list --status pending`,
    },
    {
      name: 'Request a connector for a project',
      value: `${packageName} connect requests create --name linear --data @manifest.json --project my-app`,
    },
    {
      name: 'Approve a connector request',
      value: `${packageName} connect requests approve cdr_3f2a9c1e-8b4d-4e6f-a1b2-c3d4e5f60718`,
    },
  ],
} as const;

export const connexCommand = {
  name: 'connect',
  aliases: [],
  description: 'Manage connectors',
  arguments: [],
  options: [],
  subcommands: [
    discoverSubcommand,
    categoriesSubcommand,
    createSubcommand,
    updateSubcommand,
    listSubcommand,
    tokenSubcommand,
    attachSubcommand,
    detachSubcommand,
    removeSubcommand,
    revokeTokensSubcommand,
    openSubcommand,
    contactsSubcommand,
    requestsSubcommand,
  ],
  examples: [
    {
      name: 'Discover services to connect to',
      value: `${packageName} connect discover`,
    },
    {
      name: 'Create a Slack app',
      value: `${packageName} connect create slack`,
    },
    {
      name: 'List connectors on the current team',
      value: `${packageName} connect list`,
    },
    {
      name: 'Get a token',
      value: `${packageName} connect token scl_abc123`,
    },
    {
      name: 'Attach the current project to a connector',
      value: `${packageName} connect attach scl_abc123`,
    },
    {
      name: 'Open a connector in the dashboard',
      value: `${packageName} connect open scl_abc123`,
    },
  ],
  documentation: {
    label: 'Vercel Connect guide',
    url: 'https://vercel.com/kb/guide/vercel-connect',
  },
} as const;
