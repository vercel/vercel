import { packageName } from '../../util/pkg-name';
import { namedAutoRoutersEnabled } from '../../util/ai-gateway/auto-routers';
import type { Command } from '../help';
import {
  confirmNameOption,
  environmentOption,
  formatOption,
  jsonOption,
  limitOption,
  nextCursorOption,
  projectOption,
  sinceOption,
  untilOption,
  yesOption,
} from '../../util/arg-common';

const tokenPassOption = {
  name: 'token-pass',
  shorthand: null,
  type: Boolean,
  deprecated: false,
  description:
    "Scope the key to Vercel Token Pass: it spends only the team's Token Pass credits, on Token Pass models only. Cannot be changed after creation.",
} as const;

export const createSubcommand = {
  name: 'create',
  aliases: [],
  description: 'Create a new AI Gateway API key',
  arguments: [],
  options: [
    tokenPassOption,
    {
      name: 'name',
      shorthand: null,
      type: String,
      argument: 'NAME',
      deprecated: false,
      description: 'Human-readable name for the API key',
    },
    {
      name: 'amount',
      shorthand: null,
      type: Number,
      argument: 'USD',
      deprecated: false,
      description: 'Quota budget limit in dollars (minimum 1)',
    },
    // Hidden: `--limit` and `--budget` are the old names of `--amount`.
    {
      name: 'limit',
      shorthand: null,
      type: Number,
      argument: 'AMOUNT',
      deprecated: true,
      description: 'Deprecated alias for `--amount`',
    },
    {
      name: 'budget',
      shorthand: null,
      type: Number,
      argument: 'AMOUNT',
      deprecated: true,
      description: 'Deprecated alias for `--amount`',
    },
    {
      name: 'refresh-period',
      shorthand: null,
      type: String,
      argument: 'PERIOD',
      deprecated: false,
      description:
        'Quota refresh cadence: daily, weekly, monthly, or none (default: none)',
    },
    {
      name: 'include-byok',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Include BYOK usage in quota (default: false)',
    },
    {
      name: 'alert-thresholds',
      shorthand: null,
      type: String,
      argument: 'LIST',
      deprecated: false,
      description:
        'Comma-separated spend percentages to alert at, a subset of 50,75,100 (e.g. 75,100)',
    },
    {
      name: 'expiration',
      shorthand: null,
      type: String,
      argument: 'PERIOD',
      deprecated: false,
      description:
        'Expiry for the key: 7d, 30d, 60d, 90d, 1y, or none (default: none)',
    },
    {
      name: 'zdr-exempt',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description:
        "Exempt the key from the team's ZDR-only model restriction (team owners only)",
    },
    {
      name: 'bypass-all-settings',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description:
        "Exempt the key from all of the team's restrictions: ZDR-only models, the provider/model allowlist, and the HIPAA and prompt-training filters (team owners only)",
    },
  ],
  examples: [
    {
      name: 'Create an API key with defaults',
      value: `${packageName} ai-gateway api-keys create`,
    },
    {
      name: 'Create a key scoped to Vercel Token Pass',
      value: `${packageName} ai-gateway api-keys create --name token-pass --token-pass`,
    },
    {
      name: 'Create an API key with a budget',
      value: `${packageName} ai-gateway api-keys create --name my-key --amount 500 --refresh-period monthly`,
    },
    {
      name: 'Create a key that expires and alerts on spend',
      value: `${packageName} ai-gateway api-keys create --amount 500 --alert-thresholds 75,100 --expiration 90d`,
    },
    {
      name: 'Create a ZDR-exempt key (team owners only)',
      value: `${packageName} ai-gateway api-keys create --name escape-hatch --zdr-exempt --expiration 7d`,
    },
    {
      name: 'Create a key that bypasses all team restrictions (team owners only)',
      value: `${packageName} ai-gateway api-keys create --name escape-hatch --bypass-all-settings --expiration 7d`,
    },
  ],
} as const;

export const listSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description: 'List AI Gateway API keys',
  arguments: [],
  options: [
    {
      name: 'query',
      shorthand: 'q',
      type: String,
      argument: 'TEXT',
      deprecated: false,
      description:
        'Only keys whose name or key suffix contains this text (case-insensitive)',
    },
    {
      // Hidden alias; other list commands spell free-text search this way.
      name: 'search',
      shorthand: null,
      type: String,
      argument: 'TEXT',
      deprecated: true,
      description: 'Alias for --query',
    },
    {
      name: 'creator',
      shorthand: null,
      type: String,
      argument: 'USER',
      deprecated: false,
      description:
        'Only keys created by this team member (email, username, or user id), or "me"; an unknown user id is used as-is',
    },
    {
      name: 'state',
      shorthand: null,
      type: String,
      argument: 'STATE',
      deprecated: false,
      description:
        'Which keys to list: active (unexpired), expired, deleted, or any (default: active)',
    },
    {
      name: 'sort',
      shorthand: null,
      type: String,
      argument: 'FIELD',
      deprecated: false,
      description:
        'Order by createdAt, lastActiveAt, name, or expiresAt, optionally with :asc or :desc (default: lastActiveAt:desc)',
    },
    limitOption,
    nextCursorOption,
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'List API keys',
      value: `${packageName} ai-gateway api-keys list`,
    },
    {
      name: 'Find keys by name or suffix',
      value: `${packageName} ai-gateway api-keys list --query prod`,
    },
    {
      name: 'List your own unexpired keys, newest first',
      value: `${packageName} ai-gateway api-keys list --creator me --state active --sort createdAt`,
    },
    {
      name: 'Fetch the next 50 keys, using the cursor from pagination.next',
      placeholders: ['<CURSOR>'],
      value: `${packageName} ai-gateway api-keys list --limit 50 --next=<CURSOR> --json`,
    },
  ],
} as const;

export const inspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description: 'Show details about an AI Gateway API key',
  arguments: [{ name: 'id', required: true }],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Inspect an API key',
      value: `${packageName} ai-gateway api-keys inspect key_123`,
    },
  ],
} as const;

export const removeSubcommand = {
  name: 'revoke',
  aliases: ['remove', 'rm', 'delete'],
  description: 'Revoke an AI Gateway API key',
  arguments: [{ name: 'id', required: true }],
  options: [
    {
      ...confirmNameOption,
      description: 'Approve the revoke by naming the API key ID',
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
      name: 'Revoke an API key',
      value: `${packageName} ai-gateway api-keys revoke key_123`,
    },
    {
      name: 'Revoke an API key without a prompt, once a person approves',
      value: `${packageName} ai-gateway api-keys revoke key_123 --confirm-name key_123`,
    },
  ],
  consequence: 'destructive',
} as const;

export const apiKeysSubcommand = {
  name: 'api-keys',
  aliases: [],
  description: 'Manage AI Gateway API keys',
  arguments: [],
  subcommands: [
    createSubcommand,
    listSubcommand,
    inspectSubcommand,
    removeSubcommand,
  ],
  options: [],
  examples: [],
} as const;

export const rulesAddSubcommand = {
  name: 'add',
  aliases: [],
  description: 'Add an AI Gateway routing rule',
  arguments: [],
  options: [
    {
      name: 'type',
      shorthand: null,
      type: String,
      argument: 'TYPE',
      deprecated: false,
      description: 'Rule type: rewrite or deny',
    },
    {
      name: 'source',
      shorthand: null,
      type: String,
      argument: 'MODEL',
      deprecated: false,
      description: 'Model the rule matches (e.g. anthropic/claude-sonnet-4.5)',
    },
    {
      name: 'destination',
      shorthand: null,
      type: String,
      argument: 'MODEL',
      deprecated: false,
      description: 'Target model a rewrite rule routes to',
    },
    {
      name: 'reason',
      shorthand: null,
      type: String,
      argument: 'TEXT',
      deprecated: false,
      description: 'Reason surfaced when the rule applies',
    },
    {
      name: 'description',
      shorthand: null,
      type: String,
      argument: 'TEXT',
      deprecated: false,
      description: 'Human-readable description of the rule',
    },
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Rewrite one model to another',
      value: `${packageName} ai-gateway rules add --type rewrite --source anthropic/claude-fable-5 --destination anthropic/claude-opus-4.8`,
    },
    {
      name: 'Deny a model',
      value: `${packageName} ai-gateway rules add --type deny --source openai/gpt-4o`,
    },
  ],
} as const;

export const rulesListSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description: 'List AI Gateway routing rules',
  arguments: [],
  options: [
    {
      name: 'include-disabled',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Include disabled rules',
    },
    limitOption,
    nextCursorOption,
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'List routing rules',
      value: `${packageName} ai-gateway rules list`,
    },
    {
      name: 'Fetch the next 50 rules, using the cursor from pagination.next',
      placeholders: ['<CURSOR>'],
      value: `${packageName} ai-gateway rules list --limit 50 --next=<CURSOR> --json`,
    },
  ],
} as const;

export const rulesEditSubcommand = {
  name: 'update',
  aliases: ['edit'],
  description: 'Update an AI Gateway routing rule',
  arguments: [{ name: 'ruleId', required: true }],
  options: [
    {
      name: 'enable',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Turn the rule on',
    },
    {
      name: 'no-enable',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Turn the rule off',
    },
    {
      // Hidden: the old name of `--no-enable`.
      name: 'disable',
      shorthand: null,
      type: Boolean,
      deprecated: true,
      description: 'Deprecated alias for `--no-enable`',
    },
    {
      name: 'destination',
      shorthand: null,
      type: String,
      argument: 'MODEL',
      deprecated: false,
      description: 'Target model a rewrite rule routes to',
    },
    {
      name: 'reason',
      shorthand: null,
      type: String,
      argument: 'TEXT',
      deprecated: false,
      description: 'Reason surfaced when the rule applies',
    },
    {
      name: 'description',
      shorthand: null,
      type: String,
      argument: 'TEXT',
      deprecated: false,
      description: 'Human-readable description of the rule',
    },
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Disable a rule',
      value: `${packageName} ai-gateway rules update rule_123 --no-enable`,
    },
  ],
} as const;

export const rulesRemoveSubcommand = {
  name: 'remove',
  aliases: ['rm', 'delete'],
  description: 'Remove an AI Gateway routing rule',
  arguments: [{ name: 'ruleId', required: true }],
  options: [
    {
      ...confirmNameOption,
      description: 'Approve the removal by naming the rule ID',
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
      name: 'Remove a rule',
      value: `${packageName} ai-gateway rules remove rule_123`,
    },
    {
      name: 'Remove a rule without a prompt, once a person approves',
      value: `${packageName} ai-gateway rules remove rule_123 --confirm-name rule_123`,
    },
  ],
  consequence: 'destructive',
} as const;

export const rulesSubcommand = {
  name: 'rules',
  aliases: [],
  description: 'Manage AI Gateway routing rules',
  arguments: [],
  subcommands: [
    rulesAddSubcommand,
    rulesListSubcommand,
    rulesEditSubcommand,
    rulesRemoveSubcommand,
  ],
  options: [],
  examples: [],
} as const;

export const setupSubcommand = {
  name: 'setup',
  aliases: [],
  description: 'Connect local coding agents to the AI Gateway',
  arguments: [],
  options: [
    tokenPassOption,
    {
      name: 'agent',
      shorthand: null,
      type: [String],
      argument: 'NAME',
      deprecated: false,
      description:
        'Coding agent to configure, repeatable; omit to pick from the detected agents',
    },
    {
      name: 'all',
      shorthand: 'a',
      type: Boolean,
      deprecated: false,
      description: 'Configure every supported coding agent',
    },
    {
      name: 'key',
      shorthand: null,
      type: String,
      argument: 'KEY',
      deprecated: false,
      description: 'Use an existing AI Gateway API key instead of creating one',
    },
    {
      name: 'amount',
      shorthand: null,
      type: Number,
      argument: 'USD',
      deprecated: false,
      description:
        'Quota budget in dollars for a newly created key (minimum 1)',
    },
    // Hidden: `--budget` is the old name of `--amount`.
    {
      name: 'budget',
      shorthand: null,
      type: Number,
      argument: 'AMOUNT',
      deprecated: true,
      description: 'Deprecated alias for `--amount`',
    },
    {
      name: 'refresh-period',
      shorthand: null,
      type: String,
      argument: 'PERIOD',
      deprecated: false,
      description:
        'Quota refresh cadence for a new key: daily, weekly, monthly, or none',
    },
    {
      name: 'include-byok',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Include BYOK usage in the new key quota',
    },
    {
      name: 'expiration',
      shorthand: null,
      type: String,
      argument: 'PERIOD',
      deprecated: false,
      description:
        'Expiry for a new key: 7d, 30d, 60d, 90d, 1y, or none (default: none)',
    },
    {
      name: 'name',
      shorthand: null,
      type: String,
      argument: 'NAME',
      deprecated: false,
      description: 'Name for a newly created API key',
    },
    {
      name: 'reconfigure',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description:
        'Re-run even if already configured, to rotate the key or switch team',
    },
    {
      name: 'dry-run',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Show what would change without writing any files',
    },
    {
      name: 'no-backup',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Do not write .bak backups of changed files',
    },
    {
      name: 'no-session-migration',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description:
        'Do not copy existing Codex Desktop sessions for use with the Vercel AI Gateway provider.',
    },
    {
      name: 'no-keychain',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description:
        'Always write the key into config files instead of the macOS Keychain',
    },
    {
      name: 'agent-config',
      shorthand: null,
      type: [String],
      argument: 'AGENT=PATH',
      deprecated: false,
      description:
        "Override an agent's config file path, e.g. claude-code=/path/settings.json (repeatable)",
    },
    {
      name: 'shell-rc',
      shorthand: null,
      type: String,
      argument: 'PATH',
      deprecated: false,
      description: 'Shell rc file to write the env exports into',
    },
    {
      name: 'apply',
      shorthand: null,
      type: String,
      argument: 'MODE',
      deprecated: false,
      description:
        'How to apply non-interactively: edit (write files) or prompt (emit an agent prompt on stdout; requires the macOS Keychain) (default: edit)',
    },
    {
      name: 'base-url',
      shorthand: null,
      type: String,
      argument: 'URL',
      deprecated: false,
      description:
        'Override the AI Gateway base URL written into agent configs (advanced; e.g. a preview deployment). Written verbatim.',
    },
    yesOption,
  ],
  examples: [
    {
      name: 'Connect all detected coding agents (creates a key)',
      value: `${packageName} ai-gateway setup`,
    },
    {
      name: 'Connect Claude Code with a Token Pass key',
      value: `${packageName} ai-gateway setup --token-pass --agent claude-code --yes`,
    },
    {
      name: 'Emit a prompt to hand to a coding agent instead of writing files',
      value: `${packageName} ai-gateway setup --apply prompt --yes`,
    },
    {
      name: 'Connect specific agents with a budgeted key',
      value: `${packageName} ai-gateway setup --agent claude-code --amount 500 --refresh-period monthly`,
    },
    {
      name: 'Rotate the key on an already-configured setup',
      value: `${packageName} ai-gateway setup --reconfigure`,
    },
    {
      name: 'Reuse an existing key and preview changes only',
      placeholders: ['<key>'],
      value: `${packageName} ai-gateway setup --key <key> --dry-run`,
    },
    {
      name: 'Point an agent at a different gateway base URL',
      value: `${packageName} ai-gateway setup --agent codex --base-url https://preview.ai-gateway.vercel.sh/v1`,
    },
  ],
} as const;

// The older spelling of `ai-gateway setup`, kept working but not listed.
export const codingAgentsSubcommand = {
  name: 'coding-agents',
  aliases: [],
  description: 'Connect local coding agents to the AI Gateway',
  hidden: true,
  arguments: [],
  subcommands: [setupSubcommand],
  options: [],
  examples: [],
} as const;

export const modelsListSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description: 'List AI Gateway models',
  arguments: [],
  options: [
    {
      name: 'query',
      shorthand: 'q',
      type: String,
      argument: 'TEXT',
      deprecated: false,
      description:
        'Only models whose id or name contains this text (case-insensitive)',
    },
    formatOption,
    jsonOption,
    {
      name: 'virtual',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: "Show only your team's virtual models",
    },
    {
      name: 'no-virtual',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Hide virtual models',
    },
  ],
  examples: [
    {
      name: 'List available models',
      value: `${packageName} ai-gateway models list`,
    },
    {
      name: 'Find models by id or name',
      value: `${packageName} ai-gateway models list --query claude`,
    },
    {
      name: "List only your team's virtual models",
      value: `${packageName} ai-gateway models list --virtual`,
    },
  ],
} as const;

export const modelsEndpointsSubcommand = {
  name: 'endpoints',
  aliases: [],
  description: 'List provider endpoints for an AI Gateway model',
  arguments: [{ name: 'model', required: true }],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'List provider endpoints for a model',
      value: `${packageName} ai-gateway models endpoints anthropic/claude-opus-4.8`,
    },
  ],
} as const;

export const modelsSubcommand = {
  name: 'models',
  aliases: [],
  description: 'Manage AI Gateway models',
  arguments: [],
  subcommands: [modelsListSubcommand, modelsEndpointsSubcommand],
  options: [],
  examples: [],
} as const;

const budgetDefaultOption = {
  name: 'default',
  shorthand: null,
  type: Boolean,
  deprecated: false,
  description:
    'Target the default budget for the scope, applied to resources of that scope without their own budget',
} as const;

const budgetMessageOption = {
  name: 'message',
  shorthand: null,
  type: String,
  argument: 'TEXT',
  deprecated: false,
  description:
    'The reason for the change, recorded in the activity log, up to 500 characters',
} as const;

export const budgetsSetSubcommand = {
  name: 'set',
  aliases: [],
  description:
    'Create or update an AI Gateway budget for a scope (team, project <name>, user <email>, or api-key <name>), or the default budget for a scope with --default',
  arguments: [
    { name: 'scope', required: true },
    { name: 'name', required: false },
  ],
  options: [
    {
      name: 'amount',
      shorthand: null,
      type: Number,
      argument: 'USD',
      deprecated: false,
      description: 'Budget limit in dollars (minimum 1)',
    },
    {
      name: 'increase',
      shorthand: null,
      type: Number,
      argument: 'USD',
      deprecated: false,
      description:
        "Dollars to add to the current budget, or to the scope's default budget if it has none (team, project, and user budgets)",
    },
    // Hidden: `--limit` is the old name of `--amount`.
    {
      name: 'limit',
      shorthand: null,
      type: Number,
      argument: 'AMOUNT',
      deprecated: true,
      description: 'Deprecated alias for `--amount`',
    },
    {
      name: 'refresh-period',
      shorthand: null,
      type: String,
      argument: 'PERIOD',
      deprecated: false,
      description:
        'Budget refresh cadence: daily, weekly, monthly, or none (default: monthly; with --increase, the current cadence)',
    },
    budgetMessageOption,
    budgetDefaultOption,
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Set a team budget',
      value: `${packageName} ai-gateway budgets set team --amount 500 --refresh-period monthly`,
    },
    {
      name: 'Set a project budget',
      value: `${packageName} ai-gateway budgets set project my-project --amount 200`,
    },
    {
      name: "Set a user's budget",
      value: `${packageName} ai-gateway budgets set user teammate@example.com --amount 100 --message "Eval run for the launch"`,
    },
    {
      name: 'Raise your own budget by $5,000',
      value: `${packageName} ai-gateway budgets set user my-username --increase 5000 --message "Eval run for the launch"`,
    },
    {
      name: "Set an API key's budget",
      value: `${packageName} ai-gateway budgets set api-key my-key --amount 50`,
    },
    {
      name: 'Set the default budget for team members without their own',
      value: `${packageName} ai-gateway budgets set user --default --amount 50 --refresh-period monthly`,
    },
  ],
} as const;

export const budgetsInspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description:
    'Show one AI Gateway budget for a scope (team, project <name>, user <email>, or api-key <name>), or the default budget for a scope with --default',
  arguments: [
    { name: 'scope', required: true },
    { name: 'name', required: false },
  ],
  options: [budgetDefaultOption, formatOption, jsonOption],
  examples: [
    {
      name: "Inspect a user's budget",
      value: `${packageName} ai-gateway budgets inspect user teammate@example.com`,
    },
    {
      name: 'Inspect a project budget as JSON',
      value: `${packageName} ai-gateway budgets inspect project my-project --json`,
    },
    {
      name: 'Inspect the per-member default budget',
      value: `${packageName} ai-gateway budgets inspect user --default`,
    },
  ],
} as const;

export const budgetsListSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description: 'List AI Gateway budgets',
  arguments: [],
  options: [
    {
      name: 'scope-type',
      shorthand: null,
      type: String,
      argument: 'SCOPE',
      deprecated: false,
      description:
        'Only list budgets for one scope: team, project, user, or api-key',
    },
    {
      name: 'defaults',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description:
        "List the team's default budgets instead of individual budgets",
    },
    limitOption,
    nextCursorOption,
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'List budgets',
      value: `${packageName} ai-gateway budgets list`,
    },
    {
      name: 'List user budgets',
      value: `${packageName} ai-gateway budgets list --scope-type user`,
    },
    {
      name: 'List the default budgets',
      value: `${packageName} ai-gateway budgets list --defaults`,
    },
    {
      name: 'Fetch the next 50 budgets, using the cursor from pagination.next',
      placeholders: ['<CURSOR>'],
      value: `${packageName} ai-gateway budgets list --limit 50 --next=<CURSOR> --json`,
    },
  ],
} as const;

export const budgetsRemoveSubcommand = {
  name: 'remove',
  aliases: ['rm', 'delete'],
  description:
    'Remove an AI Gateway budget for a scope (team, project <name>, user <email>, or api-key <name>), or the default budget for a scope with --default',
  arguments: [
    { name: 'scope', required: true },
    { name: 'name', required: false },
  ],
  options: [
    {
      ...confirmNameOption,
      description:
        'Approve the removal by naming what the budget is on: the team, project, user, or API key, or the scope with --default',
    },
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
    budgetMessageOption,
    budgetDefaultOption,
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Remove the team budget',
      value: `${packageName} ai-gateway budgets remove team`,
    },
    {
      name: 'Remove a project budget',
      value: `${packageName} ai-gateway budgets remove project my-project`,
    },
    {
      name: "Remove a user's budget",
      value: `${packageName} ai-gateway budgets remove user teammate@example.com --message "Left the team"`,
    },
    {
      name: "Remove an API key's budget",
      value: `${packageName} ai-gateway budgets remove api-key my-key`,
    },
    {
      name: 'Remove the default budget for API keys',
      value: `${packageName} ai-gateway budgets remove api-key --default`,
    },
    {
      name: 'Remove a project budget without a prompt, once a person approves',
      value: `${packageName} ai-gateway budgets remove project my-project --confirm-name my-project`,
    },
  ],
  consequence: 'destructive',
} as const;

const leaderboardFormatOption = {
  name: 'format',
  shorthand: null,
  deprecatedShorthand: 'F',
  type: String,
  argument: 'FORMAT',
  deprecated: false,
  description:
    'Output format: table, json, or csv (default: table in a terminal, json otherwise)',
} as const;

const leaderboardOutputOption = {
  name: 'output',
  shorthand: 'o',
  type: String,
  argument: 'PATH',
  deprecated: false,
  description:
    'Write the payload to a file instead of stdout (default: json; use --format csv for CSV)',
} as const;

// Hidden: `--out` is the old name of `--output`.
const leaderboardOutOption = {
  name: 'out',
  shorthand: null,
  type: String,
  argument: 'FILE',
  deprecated: true,
  description: 'Deprecated alias for `--output`',
} as const;

const leaderboardModalityOption = {
  name: 'modality',
  shorthand: null,
  type: String,
  argument: 'MODALITY',
  deprecated: false,
  description: 'Filter by modality: all, text, image, or video (default: all)',
} as const;

const leaderboardMetricOption = {
  name: 'metric',
  shorthand: null,
  type: String,
  argument: 'METRIC',
  deprecated: false,
  description:
    'Metric for the table view: requests, tokens, spend, imageCount, or videoCount (default: requests)',
} as const;

const leaderboardDateOption = {
  name: 'date',
  shorthand: null,
  type: String,
  argument: 'YYYY-MM-DD',
  deprecated: false,
  description: 'Day to show in the table view (default: most recent)',
} as const;

export const leaderboardModelsSubcommand = {
  name: 'models',
  aliases: [],
  description: 'Show the most-used models on AI Gateway',
  arguments: [],
  options: [
    leaderboardModalityOption,
    leaderboardMetricOption,
    leaderboardDateOption,
    leaderboardFormatOption,
    leaderboardOutputOption,
    leaderboardOutOption,
  ],
  examples: [
    {
      name: 'Show the top text models',
      value: `${packageName} ai-gateway leaderboard models --modality text`,
    },
    {
      name: 'Export the full model data as CSV',
      value: `${packageName} ai-gateway leaderboard models --format csv --output models.csv`,
    },
  ],
} as const;

export const budgetsDefaultsListSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description: "List the team's AI Gateway budget defaults",
  arguments: [],
  options: [formatOption],
  examples: [
    {
      name: 'List budget defaults',
      value: `${packageName} ai-gateway budgets defaults list`,
    },
  ],
} as const;

export const budgetsDefaultsSetSubcommand = {
  name: 'set',
  aliases: [],
  description:
    'Create or update the AI Gateway budget default for a scope (project, api-key, or user), applied to resources of that scope without an explicit budget',
  arguments: [{ name: 'scope', required: true }],
  options: [
    {
      name: 'amount',
      shorthand: null,
      type: Number,
      argument: 'USD',
      deprecated: false,
      description: 'Default budget limit in dollars (minimum 1)',
    },
    // Hidden: `--limit` is the old name of `--amount`.
    {
      name: 'limit',
      shorthand: null,
      type: Number,
      argument: 'AMOUNT',
      deprecated: true,
      description: 'Deprecated alias for `--amount`',
    },
    {
      name: 'refresh-period',
      shorthand: null,
      type: String,
      argument: 'PERIOD',
      deprecated: false,
      description:
        'Budget refresh cadence: daily, weekly, monthly, or none (default: monthly)',
    },
    formatOption,
  ],
  examples: [
    {
      name: 'Set the per-project default',
      value: `${packageName} ai-gateway budgets defaults set project --amount 200 --refresh-period monthly`,
    },
    {
      name: 'Set the per-api-key default',
      value: `${packageName} ai-gateway budgets defaults set api-key --amount 50`,
    },
    {
      name: 'Set the per-member default',
      value: `${packageName} ai-gateway budgets defaults set user --amount 50`,
    },
  ],
} as const;

export const budgetsDefaultsRemoveSubcommand = {
  name: 'remove',
  aliases: ['rm', 'delete'],
  description:
    'Remove the AI Gateway budget default for a scope (project, api-key, or user)',
  arguments: [{ name: 'scope', required: true }],
  options: [
    {
      ...confirmNameOption,
      description: 'Approve the removal by naming the scope',
    },
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
    formatOption,
  ],
  examples: [
    {
      name: 'Remove the per-project default',
      value: `${packageName} ai-gateway budgets defaults remove project`,
    },
  ],
  consequence: 'destructive',
} as const;

export const budgetsDefaultsSubcommand = {
  name: 'defaults',
  aliases: [],
  // Deprecated: kept routable, hidden from help. `--default` on budgets
  // set|inspect|remove and `budgets ls --defaults` replace it.
  hidden: true,
  description:
    'Manage AI Gateway budget defaults (per-project, per-api-key, and per-member spend limits applied by default)',
  arguments: [],
  subcommands: [
    budgetsDefaultsListSubcommand,
    budgetsDefaultsSetSubcommand,
    budgetsDefaultsRemoveSubcommand,
  ],
  options: [],
  examples: [],
} as const;

export const budgetsSubcommand = {
  name: 'budgets',
  aliases: [],
  description: 'Manage AI Gateway budgets (metered spend limits per scope)',
  arguments: [],
  subcommands: [
    budgetsSetSubcommand,
    budgetsListSubcommand,
    budgetsInspectSubcommand,
    budgetsRemoveSubcommand,
    budgetsDefaultsSubcommand,
  ],
  options: [],
  examples: [],
} as const;

export const leaderboardLabsSubcommand = {
  name: 'labs',
  aliases: [],
  description: 'Show the most-used model creators (labs) on AI Gateway',
  arguments: [],
  options: [
    leaderboardModalityOption,
    leaderboardMetricOption,
    leaderboardDateOption,
    leaderboardFormatOption,
    leaderboardOutputOption,
    leaderboardOutOption,
  ],
  examples: [
    {
      name: 'Show the top labs by spend',
      value: `${packageName} ai-gateway leaderboard labs --metric spend`,
    },
  ],
} as const;

export const leaderboardAppsSubcommand = {
  name: 'apps',
  aliases: [],
  description: 'Show the top apps built on AI Gateway',
  arguments: [],
  options: [
    leaderboardFormatOption,
    leaderboardOutputOption,
    leaderboardOutOption,
  ],
  examples: [
    {
      name: 'Show the top apps',
      value: `${packageName} ai-gateway leaderboard apps`,
    },
  ],
} as const;

export const leaderboardProvidersSubcommand = {
  name: 'providers',
  aliases: [],
  description: 'Show the top inference providers on AI Gateway',
  arguments: [],
  options: [
    leaderboardFormatOption,
    leaderboardOutputOption,
    leaderboardOutOption,
  ],
  examples: [
    {
      name: 'Show the top providers as JSON',
      value: `${packageName} ai-gateway leaderboard providers --format json`,
    },
  ],
} as const;

export const leaderboardSubcommand = {
  name: 'leaderboard',
  aliases: ['leaderboards'],
  description:
    'Explore AI Gateway usage leaderboards (open, anonymized data under CC BY 4.0)',
  arguments: [],
  subcommands: [
    leaderboardModelsSubcommand,
    leaderboardLabsSubcommand,
    leaderboardAppsSubcommand,
    leaderboardProvidersSubcommand,
  ],
  options: [],
  examples: [],
} as const;

export const virtualModelsListSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description: 'List AI Gateway virtual models',
  arguments: [],
  options: [
    {
      name: 'include-archived',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Include archived virtual models',
    },
    limitOption,
    nextCursorOption,
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'List virtual models',
      value: `${packageName} ai-gateway virtual-models list`,
    },
    {
      name: 'Fetch the next 50 virtual models, using the cursor from pagination.next',
      placeholders: ['<CURSOR>'],
      value: `${packageName} ai-gateway virtual-models list --limit 50 --next=<CURSOR> --json`,
    },
  ],
} as const;

export const virtualModelsInspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description: 'Show details about an AI Gateway virtual model',
  arguments: [{ name: 'slug', required: true }],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Inspect a virtual model',
      value: `${packageName} ai-gateway virtual-models inspect my-model`,
    },
  ],
} as const;

const virtualModelConfigOption = {
  name: 'config',
  shorthand: null,
  type: String,
  argument: 'JSON',
  deprecated: false,
  description:
    'JSON object of virtual model fields, for anything without a dedicated option. Options win over keys set here',
} as const;

const virtualModelFieldOptions = [
  {
    name: 'model',
    shorthand: null,
    type: String,
    argument: 'SLUG',
    deprecated: false,
    description: 'Model the virtual model points at (e.g. openai/gpt-5.1)',
  },
  {
    name: 'display-name',
    shorthand: null,
    type: String,
    argument: 'NAME',
    deprecated: false,
    description: 'Human-readable name shown in the dashboard',
  },
  {
    name: 'description',
    shorthand: null,
    type: String,
    argument: 'TEXT',
    deprecated: false,
    description: 'Description of the virtual model',
  },
  {
    name: 'provider-order',
    shorthand: null,
    type: String,
    argument: 'LIST',
    deprecated: false,
    description: 'Comma-separated providers to try, in order',
  },
  {
    name: 'provider-only',
    shorthand: null,
    type: String,
    argument: 'LIST',
    deprecated: false,
    description: 'Comma-separated providers to restrict routing to',
  },
] as const;

export const virtualModelsCreateSubcommand = {
  name: 'create',
  aliases: [],
  description: 'Create an AI Gateway virtual model',
  arguments: [{ name: 'slug', required: false }],
  options: [
    {
      name: 'kind',
      shorthand: null,
      type: String,
      argument: 'KIND',
      deprecated: false,
      description: 'Virtual model kind: alias or relay (default: alias)',
    },
    ...virtualModelFieldOptions,
    virtualModelConfigOption,
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Create a virtual model interactively',
      value: `${packageName} ai-gateway virtual-models create`,
    },
    {
      name: 'Create a virtual model in one line',
      value: `${packageName} ai-gateway virtual-models create my-model --model openai/gpt-5.1`,
    },
    {
      name: 'Create a virtual model with fields that have no option',
      value: `${packageName} ai-gateway virtual-models create my-model --model openai/gpt-5.1 --config '{"sort":"cost","zeroDataRetention":true}'`,
    },
  ],
} as const;

export const virtualModelsEditSubcommand = {
  name: 'update',
  aliases: ['edit'],
  description: 'Update an AI Gateway virtual model',
  arguments: [{ name: 'slug', required: true }],
  options: [
    ...virtualModelFieldOptions,
    virtualModelConfigOption,
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Point a virtual model at a different model',
      value: `${packageName} ai-gateway virtual-models update my-model --model anthropic/claude-sonnet-4.5`,
    },
  ],
} as const;

export const virtualModelsRemoveSubcommand = {
  name: 'delete',
  aliases: ['rm', 'del', 'remove'],
  description: 'Delete an AI Gateway virtual model',
  arguments: [{ name: 'slug', required: true }],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Delete a virtual model',
      value: `${packageName} ai-gateway virtual-models delete my-model`,
    },
  ],
} as const;

export const virtualModelsRestoreSubcommand = {
  name: 'restore',
  aliases: [],
  description: 'Restore a deleted AI Gateway virtual model',
  arguments: [{ name: 'slug', required: true }],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Restore a deleted virtual model',
      value: `${packageName} ai-gateway virtual-models restore my-model`,
    },
  ],
} as const;

export const virtualModelsSubcommand = {
  name: 'virtual-models',
  aliases: [],
  description:
    'Manage AI Gateway virtual models, reusable model configurations callable as vmc/<slug>',
  arguments: [],
  subcommands: [
    virtualModelsCreateSubcommand,
    virtualModelsListSubcommand,
    virtualModelsInspectSubcommand,
    virtualModelsEditSubcommand,
    virtualModelsRemoveSubcommand,
    virtualModelsRestoreSubcommand,
  ],
  options: [],
  examples: [],
} as const;

export const privateInferenceProvidersListSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description: 'List the private providers in the current team',
  arguments: [],
  options: [jsonOption],
  examples: [
    {
      name: 'List private providers',
      value: `${packageName} ai-gateway private-inference providers list`,
    },
    {
      name: 'List private providers as JSON',
      value: `${packageName} ai-gateway private-inference providers list --json`,
    },
  ],
  helpSections: [
    {
      title: 'Notes',
      body: [
        'Shows every private provider in the team, sorted by slug. A team can have up to 25.',
      ],
    },
  ],
} as const;

export const privateInferenceProvidersInspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description: 'Show a private provider and the private models that use it',
  arguments: [{ name: 'slug', required: true }],
  options: [jsonOption],
  examples: [
    {
      name: 'Inspect a private provider',
      value: `${packageName} ai-gateway private-inference providers inspect acme-vllm`,
    },
  ],
  helpSections: [
    {
      title: 'Notes',
      body: [
        'Shows only the last four characters of the API key. The JSON result is the provider alone.',
      ],
    },
  ],
} as const;

export const privateInferenceProvidersDiscoverSubcommand = {
  name: 'discover',
  aliases: [],
  description:
    'List the models a private provider serves, marking the ones already added',
  arguments: [{ name: 'slug', required: true }],
  options: [
    jsonOption,
    {
      name: 'query',
      shorthand: 'q',
      type: String,
      argument: 'TEXT',
      deprecated: false,
      description:
        'Show only models whose ID or name contains this text (case-insensitive)',
    },
  ],
  examples: [
    {
      name: 'Find the Llama models a private provider serves',
      value: `${packageName} ai-gateway private-inference providers discover acme-vllm --query llama`,
    },
  ],
  helpSections: [
    {
      title: 'Notes',
      body: [
        "Asks the provider for up to 1,000 models with its stored API key, and changes nothing. Needs permission to update private providers, which developers don't have.",
      ],
    },
  ],
} as const;

const privateProviderOptions = {
  baseUrl: {
    name: 'base-url',
    shorthand: null,
    type: String,
    argument: 'URL',
    deprecated: false,
    description:
      "Base URL of the provider's API, such as https://vllm.example.com/v1 (https, port 443)",
  },
  connectionType: {
    name: 'connection-type',
    shorthand: null,
    type: String,
    argument: 'TYPE',
    deprecated: false,
    description: 'Connection type, such as openai or anthropic',
  },
  name: {
    name: 'name',
    shorthand: null,
    type: String,
    argument: 'NAME',
    deprecated: false,
    description: 'Display name',
  },
  iconUrl: {
    name: 'icon-url',
    shorthand: null,
    type: String,
    argument: 'URL',
    deprecated: false,
    description: 'https URL of an icon for the dashboard',
  },
  apiKey: {
    name: 'api-key',
    shorthand: null,
    type: String,
    argument: 'FILE',
    deprecated: false,
    description:
      "Read the provider's API key from stdin. Takes only -, never the key itself",
  },
  zdr: {
    name: 'zdr',
    shorthand: null,
    type: Boolean,
    deprecated: false,
    rejectsValue: true,
    description: 'Mark the provider as retaining no request data',
  },
  noEnable: {
    name: 'no-enable',
    shorthand: null,
    type: Boolean,
    deprecated: false,
    rejectsValue: true,
    description: 'Turn the provider off, so its models serve no requests',
  },
} as const;

export const privateInferenceProvidersCreateSubcommand = {
  name: 'create',
  aliases: [],
  description:
    'Create a private provider: an inference endpoint of your own that serves private models',
  arguments: [{ name: 'slug', required: true }],
  options: [
    privateProviderOptions.baseUrl,
    {
      ...privateProviderOptions.connectionType,
      description: `${privateProviderOptions.connectionType.description} (default: openai)`,
    },
    {
      ...privateProviderOptions.apiKey,
      description: `${privateProviderOptions.apiKey.description}. A terminal asks for it, masked, when it's left out`,
    },
    {
      ...privateProviderOptions.name,
      description: 'Display name (default: the slug)',
    },
    privateProviderOptions.iconUrl,
    privateProviderOptions.zdr,
    privateProviderOptions.noEnable,
    jsonOption,
  ],
  examples: [
    {
      name: 'Create a provider, entering its API key at a masked prompt',
      value: `${packageName} ai-gateway private-inference providers create acme-vllm --base-url https://vllm.example.com/v1`,
    },
    {
      name: 'Create an Anthropic Messages provider in a script, with the API key on stdin',
      value: `cat key.txt | ${packageName} ai-gateway private-inference providers create acme-vllm --base-url https://vllm.example.com --connection-type anthropic --api-key - --json`,
    },
  ],
} as const;

export const privateInferenceProvidersUpdateSubcommand = {
  name: 'update',
  aliases: [],
  description:
    "Change a private provider's settings. Settings you leave out stay as they are",
  arguments: [{ name: 'slug', required: true }],
  options: [
    ...Object.values(privateProviderOptions),
    {
      name: 'no-zdr',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      rejectsValue: true,
      description: 'Mark the provider as one that may retain request data',
    },
    {
      name: 'enable',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      rejectsValue: true,
      description: 'Turn the provider on',
    },
    jsonOption,
  ],
  examples: [
    {
      name: "Replace a provider's API key, reading it from stdin",
      value: `cat key.txt | ${packageName} ai-gateway private-inference providers update acme-vllm --api-key -`,
    },
    {
      name: 'Turn a provider off',
      value: `${packageName} ai-gateway private-inference providers update acme-vllm --no-enable`,
    },
  ],
} as const;

export const privateInferenceProvidersDeleteSubcommand = {
  name: 'delete',
  aliases: ['rm', 'del'],
  description: 'Delete a private provider',
  arguments: [{ name: 'slug', required: true }],
  options: [
    {
      name: 'with-models',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Delete the private models that use the provider first',
    },
    {
      ...confirmNameOption,
      description: 'Approve the delete by naming the private provider slug',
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
      name: 'Delete a private provider and its models, once a person approves',
      value: `${packageName} ai-gateway private-inference providers delete my-vllm --with-models --confirm-name my-vllm`,
    },
  ],
  consequence: 'destructive',
} as const;

export const privateInferenceProvidersSubcommand = {
  name: 'providers',
  aliases: [],
  description:
    'List the private providers in the current team, the inference endpoints that serve private models',
  summary:
    'Manage private providers, the inference endpoints for private models',
  runsWithoutSubcommand: true,
  arguments: [],
  subcommands: [
    privateInferenceProvidersListSubcommand,
    privateInferenceProvidersInspectSubcommand,
    privateInferenceProvidersDiscoverSubcommand,
    privateInferenceProvidersCreateSubcommand,
    privateInferenceProvidersUpdateSubcommand,
    privateInferenceProvidersDeleteSubcommand,
  ],
  options: privateInferenceProvidersListSubcommand.options,
  examples: [
    {
      name: 'List private providers',
      value: `${packageName} ai-gateway private-inference providers`,
    },
  ],
} as const;

export const privateInferenceModelsListSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description: 'List the private models in the current team',
  arguments: [],
  options: [
    {
      name: 'provider',
      shorthand: null,
      type: String,
      argument: 'PROVIDER',
      deprecated: false,
      description: 'Show only the models of this private provider (slug)',
    },
    jsonOption,
  ],
  examples: [
    {
      name: 'List private models',
      value: `${packageName} ai-gateway private-inference models list`,
    },
    {
      name: "List one provider's models as JSON",
      value: `${packageName} ai-gateway private-inference models list --provider acme-vllm --json`,
    },
  ],
  helpSections: [
    {
      title: 'Notes',
      body: [
        'Shows every private model in the team, sorted by slug. A team can have up to 100. Requests call a model by its Model ID, private/<slug>.',
        '--provider filters the list in the CLI and fails when the team has no private provider with that slug.',
      ],
    },
  ],
} as const;

export const privateInferenceModelsInspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description: "Show a private model's Model ID, provider, limits, and status",
  arguments: [
    {
      name: 'slug',
      required: true,
      description: 'Slug, or the Model ID private/<slug>',
    },
  ],
  options: [jsonOption],
  examples: [
    {
      name: 'Inspect a private model',
      value: `${packageName} ai-gateway private-inference models inspect acme-llama`,
    },
  ],
} as const;

export const privateInferenceModelsCreateSubcommand = {
  name: 'create',
  aliases: [],
  description:
    'Create private models from the models a private provider serves, one or several at a time. In a terminal, leave out --provider or --api-model to pick them',
  summary: 'Create private models',
  arguments: [
    {
      name: 'slug',
      required: false,
      description:
        'Slug of one model, or its Model ID private/<slug> (default: from the API model ID)',
    },
  ],
  options: [
    {
      name: 'api-model',
      shorthand: null,
      type: [String],
      argument: 'MODEL',
      deprecated: false,
      description:
        "Model ID the provider's API expects, repeatable to create a private model for each",
    },
    {
      name: 'context-window',
      shorthand: null,
      type: Number,
      argument: 'NUMBER',
      deprecated: false,
      description: 'Context window in tokens, for one model',
    },
    {
      name: 'description',
      shorthand: null,
      type: String,
      argument: 'TEXT',
      deprecated: false,
      description: 'Description, for one model',
    },
    jsonOption,
    {
      name: 'max-tokens',
      shorthand: null,
      type: Number,
      argument: 'NUMBER',
      deprecated: false,
      description: 'Maximum output tokens, for one model',
    },
    {
      name: 'name',
      shorthand: null,
      type: String,
      argument: 'NAME',
      deprecated: false,
      description: 'Display name, for one model (default: the API model ID)',
    },
    {
      name: 'no-enable',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      rejectsValue: true,
      description: 'Create the models turned off',
    },
    {
      name: 'provider',
      shorthand: null,
      type: String,
      argument: 'PROVIDER',
      deprecated: false,
      description: 'Private provider that serves the models',
    },
    {
      name: 'capability',
      shorthand: null,
      type: [String],
      argument: 'CAPABILITY',
      deprecated: false,
      description:
        'Model capability, such as tool-use, reasoning, or vision, repeatable',
    },
    {
      name: 'label',
      shorthand: null,
      type: [String],
      argument: 'LABEL',
      deprecated: false,
      description: 'Label shown with the models, repeatable up to 20 times',
    },
    {
      name: 'type',
      shorthand: null,
      type: String,
      argument: 'TYPE',
      deprecated: false,
      description:
        'Model type, such as language or embedding (default: language)',
    },
  ],
  examples: [
    {
      name: 'Create a private model',
      value: `${packageName} ai-gateway private-inference models create --provider acme-vllm --api-model acme/llama-70b`,
    },
    {
      name: 'Pick models from the ones the provider lists',
      value: `${packageName} ai-gateway private-inference models create --provider acme-vllm`,
    },
    {
      name: 'Create two models and read the result',
      value: `${packageName} ai-gateway private-inference models create --provider acme-vllm --api-model acme/small --api-model acme/large --json`,
    },
  ],
} as const;

export const privateInferenceModelsUpdateSubcommand = {
  name: 'update',
  aliases: [],
  description: 'Update a private model. It keeps its private/<slug> ID',
  arguments: [
    {
      name: 'slug',
      required: true,
      description: 'Slug, or the Model ID private/<slug>',
    },
  ],
  options: [
    {
      name: 'provider',
      shorthand: null,
      type: String,
      argument: 'PROVIDER',
      deprecated: false,
      description: 'Private provider to serve it; the ID stays private/<slug>',
    },
    {
      name: 'api-model',
      shorthand: null,
      type: String,
      argument: 'MODEL',
      deprecated: false,
      description: 'Model ID the provider is called with',
    },
    {
      name: 'name',
      shorthand: null,
      type: String,
      argument: 'NAME',
      deprecated: false,
      description: 'Display name',
    },
    {
      name: 'type',
      shorthand: null,
      type: String,
      argument: 'TYPE',
      deprecated: false,
      description: 'Model type, such as language or embedding',
    },
    {
      name: 'description',
      shorthand: null,
      type: String,
      argument: 'TEXT',
      deprecated: false,
      description: 'Description of the model. An empty value clears it',
    },
    {
      name: 'context-window',
      shorthand: null,
      type: Number,
      argument: 'NUMBER',
      deprecated: false,
      description: 'Context window in tokens',
    },
    {
      name: 'max-tokens',
      shorthand: null,
      type: Number,
      argument: 'NUMBER',
      deprecated: false,
      description: 'Maximum output tokens',
    },
    {
      name: 'capability',
      shorthand: null,
      type: [String],
      argument: 'CAPABILITY',
      deprecated: false,
      description:
        'Model capability, such as tool-use, reasoning, or vision, repeatable. Replaces every capability',
    },
    {
      name: 'no-capability',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Remove every capability',
    },
    {
      name: 'label',
      shorthand: null,
      type: [String],
      argument: 'LABEL',
      deprecated: false,
      description:
        'Label shown with the model, repeatable up to 20 times. Replaces every label',
    },
    {
      name: 'no-label',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Remove every label',
    },
    {
      name: 'enable',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      rejectsValue: true,
      description: 'Turn the model on',
    },
    {
      name: 'no-enable',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      rejectsValue: true,
      description: 'Turn the model off; requests to it fail until it is on',
    },
    jsonOption,
  ],
  examples: [
    {
      name: 'Serve a private model from another provider; its ID stays private/<slug>',
      value: `${packageName} ai-gateway private-inference models update my-llama --provider acme-vllm-2`,
    },
    {
      name: 'Turn a private model off',
      value: `${packageName} ai-gateway private-inference models update my-llama --no-enable`,
    },
  ],
} as const;

export const privateInferenceModelsDeleteSubcommand = {
  name: 'delete',
  aliases: ['rm', 'del'],
  description: 'Delete a private model',
  arguments: [
    {
      name: 'slug',
      required: true,
      description: 'Slug, or the Model ID private/<slug>',
    },
  ],
  options: [
    {
      ...confirmNameOption,
      description: 'Approve the delete by naming the private model slug',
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
      name: 'Delete a private model, once a person approves',
      value: `${packageName} ai-gateway private-inference models delete my-model --confirm-name my-model`,
    },
  ],
  consequence: 'destructive',
} as const;

export const privateInferenceModelsSubcommand = {
  name: 'models',
  aliases: [],
  description:
    'List the private models in the current team, callable as private/<slug>',
  summary: 'Manage private models, callable as private/<slug>',
  runsWithoutSubcommand: true,
  arguments: [],
  subcommands: [
    privateInferenceModelsListSubcommand,
    privateInferenceModelsInspectSubcommand,
    privateInferenceModelsCreateSubcommand,
    privateInferenceModelsUpdateSubcommand,
    privateInferenceModelsDeleteSubcommand,
  ],
  options: privateInferenceModelsListSubcommand.options,
  examples: [
    {
      name: 'List private models',
      value: `${packageName} ai-gateway private-inference models`,
    },
    {
      name: "List one provider's models",
      value: `${packageName} ai-gateway private-inference models --provider acme-vllm`,
    },
  ],
} as const;

export const privateInferenceSubcommand = {
  name: 'private-inference',
  aliases: [],
  description:
    'Show each private provider (an inference endpoint connected to AI Gateway) with the private models it serves, callable as private/<slug>',
  summary: 'Manage private providers and models, callable as private/<slug>',
  runsWithoutSubcommand: true,
  arguments: [],
  subcommands: [
    privateInferenceProvidersSubcommand,
    privateInferenceModelsSubcommand,
  ],
  options: [jsonOption],
  examples: [
    {
      name: 'Show each private provider with its private models',
      value: `${packageName} ai-gateway private-inference`,
    },
    {
      name: 'Show them as JSON',
      value: `${packageName} ai-gateway private-inference --json`,
    },
  ],
  helpSections: [
    {
      title: 'Notes',
      body: [
        "Providers and their models are sorted by slug. A model whose provider isn't in the list comes last, under the provider slug it names, and in JSON under privateModelsWithoutProvider.",
      ],
    },
  ],
} as const;

const NAMED_AUTO_ROUTERS = namedAutoRoutersEnabled();

export const routersAutoListSubcommand = NAMED_AUTO_ROUTERS
  ? ({
      name: 'list',
      aliases: ['ls'],
      description: "List vercel/auto and the current team's auto routers",
      arguments: [],
      options: [
        {
          ...limitOption,
          description:
            'Number of auto routers to return (default: 20, max: 100)',
        },
        nextCursorOption,
        jsonOption,
      ],
      examples: [
        {
          name: 'List auto routers',
          value: `${packageName} ai-gateway routers auto list`,
        },
        {
          name: 'List up to 100 auto routers as JSON',
          value: `${packageName} ai-gateway routers auto list --limit 100 --json`,
        },
      ],
      helpSections: [
        {
          title: 'Notes',
          body: [
            "vercel/auto, the auto router Vercel manages, comes first on the first page. The team's auto routers follow, sorted by name, 20 per page by default. A team can have up to 350. Requests call one as router/<name>.",
          ],
        },
      ],
    } as const)
  : ({
      name: 'list',
      aliases: ['ls'],
      description: 'Show vercel/auto, the auto router Vercel manages',
      arguments: [],
      options: [jsonOption],
      examples: [
        {
          name: 'Show vercel/auto',
          value: `${packageName} ai-gateway routers auto list`,
        },
        {
          name: 'Show it as JSON',
          value: `${packageName} ai-gateway routers auto list --json`,
        },
      ],
    } as const);

export const routersAutoInspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description:
    "Show an auto router's decision model, preference, and target models",
  arguments: [
    {
      name: 'router',
      required: true,
      description: NAMED_AUTO_ROUTERS
        ? 'vercel/auto, a name, or the Model ID router/<name>'
        : 'vercel/auto',
    },
  ],
  options: [jsonOption],
  examples: [
    {
      name: 'Inspect vercel/auto',
      value: `${packageName} ai-gateway routers auto inspect vercel/auto`,
    },
    ...(NAMED_AUTO_ROUTERS
      ? [
          {
            name: 'Inspect an auto router',
            value: `${packageName} ai-gateway routers auto inspect support`,
          },
        ]
      : []),
  ],
} as const;

const autoRouterOptions = {
  model: {
    name: 'model',
    shorthand: null,
    type: [String],
    argument: 'MODEL=SCORE',
    deprecated: false,
    description:
      'A target model and the intelligence it handles, from 0 to 100, with an optional :EFFORT, like openai/gpt-6.1-sol=80:high (repeatable, 2 to 4)',
  },
  decisionModel: {
    name: 'decision-model',
    shorthand: null,
    type: String,
    argument: 'MODEL',
    deprecated: false,
    description: 'The model that rates each request',
  },
  preference: {
    name: 'preference',
    shorthand: null,
    type: String,
    argument: 'PREFERENCE',
    deprecated: false,
    description: 'balanced, cost, or quality',
  },
  tierDescriptions: {
    name: 'tier-descriptions',
    shorthand: null,
    type: String,
    argument: 'FILE',
    deprecated: false,
    description:
      'A JSON array of 4 tier descriptions (Light, Standard, Advanced, Frontier). - reads stdin',
  },
  noTierDescriptions: {
    name: 'no-tier-descriptions',
    shorthand: null,
    type: Boolean,
    deprecated: false,
    rejectsValue: true,
    description: 'Go back to the built-in tier descriptions',
  },
} as const;

export const routersAutoCreateSubcommand = {
  name: 'create',
  aliases: [],
  description:
    'Create an auto router, callable as router/<name>. Settings you leave out are copied from vercel/auto',
  arguments: [{ name: 'name', required: false }],
  options: [
    autoRouterOptions.model,
    autoRouterOptions.decisionModel,
    autoRouterOptions.preference,
    autoRouterOptions.tierDescriptions,
    {
      ...autoRouterOptions.noTierDescriptions,
      description: "Use the built-in tier descriptions, not vercel/auto's own",
    },
    jsonOption,
  ],
  examples: [
    {
      name: 'Create an auto router interactively',
      value: `${packageName} ai-gateway routers auto create`,
    },
    {
      name: 'Copy vercel/auto into an auto router of your own',
      value: `${packageName} ai-gateway routers auto create support`,
    },
    {
      name: 'Pick the target models and favor cost',
      value: `${packageName} ai-gateway routers auto create support --model openai/gpt-6.1-sol=80:high --model deepseek/deepseek-v4.1-flash=30 --preference cost`,
    },
  ],
} as const;

export const routersAutoUpdateSubcommand = {
  name: 'update',
  aliases: [],
  description:
    "Change an auto router's settings. Settings you leave out stay as they are",
  arguments: [
    {
      name: 'router',
      required: true,
      description: 'A name, or the Model ID router/<name>',
    },
  ],
  options: [
    {
      ...autoRouterOptions.model,
      description: `${autoRouterOptions.model.description}. Replaces every target model`,
    },
    {
      ...autoRouterOptions.model,
      name: 'add-model',
      description:
        'Add a target model, or change the score of one at the same effort (repeatable)',
    },
    {
      name: 'remove-model',
      shorthand: null,
      type: [String],
      argument: 'MODEL',
      deprecated: false,
      description: 'Remove a target model at every effort (repeatable)',
    },
    autoRouterOptions.decisionModel,
    autoRouterOptions.preference,
    autoRouterOptions.tierDescriptions,
    autoRouterOptions.noTierDescriptions,
    jsonOption,
  ],
  examples: [
    {
      name: 'Favor quality',
      value: `${packageName} ai-gateway routers auto update support --preference quality`,
    },
    {
      name: 'Swap one target model for another',
      value: `${packageName} ai-gateway routers auto update support --remove-model moonshotai/kimi-k3-fast --add-model zai/glm-5=55`,
    },
  ],
} as const;

export const routersAutoDeleteSubcommand = {
  name: 'delete',
  aliases: ['rm', 'del'],
  description: 'Delete an auto router',
  arguments: [
    {
      name: 'router',
      required: true,
      description: 'A name, or the Model ID router/<name>',
    },
  ],
  options: [
    {
      ...confirmNameOption,
      description: 'Approve the delete by naming the auto router',
    },
    jsonOption,
  ],
  examples: [
    {
      name: 'Delete an auto router, once a person approves',
      value: `${packageName} ai-gateway routers auto delete support --confirm-name support`,
    },
  ],
  consequence: 'destructive',
} as const;

export const routersAutoSubcommand = {
  name: 'auto',
  aliases: [],
  description: NAMED_AUTO_ROUTERS
    ? "List vercel/auto and the current team's auto routers. A decision model rates each request, and the auto router picks one of its target models"
    : 'Show vercel/auto, the auto router Vercel manages. A decision model rates each request, and the auto router picks one of its target models',
  summary: NAMED_AUTO_ROUTERS
    ? 'Manage auto routers, callable as router/<name>'
    : 'Show vercel/auto',
  runsWithoutSubcommand: true,
  arguments: [],
  subcommands: [
    routersAutoListSubcommand,
    routersAutoInspectSubcommand,
    ...(NAMED_AUTO_ROUTERS
      ? [
          routersAutoCreateSubcommand,
          routersAutoUpdateSubcommand,
          routersAutoDeleteSubcommand,
        ]
      : []),
  ],
  options: routersAutoListSubcommand.options,
  examples: [
    {
      name: NAMED_AUTO_ROUTERS ? 'List auto routers' : 'Show vercel/auto',
      value: `${packageName} ai-gateway routers auto`,
    },
    {
      name: NAMED_AUTO_ROUTERS ? 'List them as JSON' : 'Show it as JSON',
      value: `${packageName} ai-gateway routers auto --json`,
    },
    {
      name: 'Inspect vercel/auto',
      value: `${packageName} ai-gateway routers auto inspect vercel/auto`,
    },
  ],
} as const;

export const routersCustomListSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description: "List the current team's custom routers",
  arguments: [],
  options: [
    {
      ...limitOption,
      description: 'Number of custom routers to return (default: 20, max: 100)',
    },
    nextCursorOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'List custom routers',
      value: `${packageName} ai-gateway routers custom list`,
    },
    {
      name: 'List all of them as JSON',
      value: `${packageName} ai-gateway routers custom list --limit 50 --json`,
    },
  ],
  helpSections: [
    {
      title: 'Notes',
      body: [
        'A custom router orders its members by a selector (declared order, cost, time to first token, tokens per second, or intelligence). They are sorted by name, 20 per page by default. A team can have up to 50, and archived ones are listed too. Requests call one as router/<name>.',
      ],
    },
  ],
} as const;

export const routersCustomInspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description: "Show a custom router's selector and members",
  arguments: [
    {
      name: 'router',
      required: true,
      description: 'A name, or the Model ID router/<name>',
    },
  ],
  options: [jsonOption],
  examples: [
    {
      name: 'Inspect a custom router',
      value: `${packageName} ai-gateway routers custom inspect production-chat`,
    },
  ],
} as const;

const customRouterOptions = {
  model: {
    name: 'model',
    shorthand: null,
    type: [String],
    argument: 'MODEL',
    deprecated: false,
    description:
      'A member: a model, vmc/<name>, or router/<name>, in declared order, with an optional :EFFORT like openai/gpt-6.1-sol:high (repeatable)',
  },
  selector: {
    name: 'selector',
    shorthand: null,
    type: String,
    argument: 'SELECTOR',
    deprecated: false,
    description: 'declared, cost, ttft, or tps',
  },
  displayName: {
    name: 'display-name',
    shorthand: null,
    type: String,
    argument: 'NAME',
    deprecated: false,
    description: 'Human-readable name shown in the dashboard',
  },
  description: {
    name: 'description',
    shorthand: null,
    type: String,
    argument: 'TEXT',
    deprecated: false,
    description: 'Description of the custom router',
  },
  has: {
    name: 'has',
    shorthand: null,
    type: [String],
    argument: 'CAPABILITY',
    deprecated: false,
    description:
      'Send requests only to members with a provider that supports it: implicit-caching, reasoning, structured-output, tool-use, or vision (repeatable)',
  },
  zeroDataRetention: {
    name: 'zero-data-retention',
    shorthand: null,
    type: Boolean,
    deprecated: false,
    rejectsValue: true,
    description: "Send requests only to providers that don't retain data",
  },
  disallowPromptTraining: {
    name: 'disallow-prompt-training',
    shorthand: null,
    type: Boolean,
    deprecated: false,
    rejectsValue: true,
    description:
      "Send requests only to providers that don't train on request data",
  },
} as const;

export const routersCustomCreateSubcommand = {
  name: 'create',
  aliases: [],
  description: 'Create a custom router, callable as router/<name>',
  arguments: [{ name: 'name', required: false }],
  options: [
    customRouterOptions.model,
    {
      ...customRouterOptions.selector,
      description: `${customRouterOptions.selector.description} (default: declared)`,
    },
    customRouterOptions.displayName,
    customRouterOptions.description,
    customRouterOptions.has,
    customRouterOptions.zeroDataRetention,
    customRouterOptions.disallowPromptTraining,
    jsonOption,
  ],
  examples: [
    {
      name: 'Create a custom router interactively',
      value: `${packageName} ai-gateway routers custom create`,
    },
    {
      name: 'Try the cheapest member first',
      value: `${packageName} ai-gateway routers custom create production-chat --model openai/gpt-6.1-sol --model anthropic/claude-sonnet-5 --selector cost`,
    },
  ],
} as const;

export const routersCustomUpdateSubcommand = {
  name: 'update',
  aliases: [],
  description:
    "Change a custom router's settings. Settings you leave out stay as they are",
  arguments: [
    {
      name: 'router',
      required: true,
      description: 'A name, or the Model ID router/<name>',
    },
  ],
  options: [
    {
      ...customRouterOptions.model,
      description: `${customRouterOptions.model.description}. Replaces every member`,
    },
    {
      ...customRouterOptions.model,
      name: 'add-model',
      description:
        'Add a member at the end, or replace one with the same model and effort (repeatable)',
    },
    {
      name: 'remove-model',
      shorthand: null,
      type: [String],
      argument: 'MODEL',
      deprecated: false,
      description:
        'Remove a member at every effort, or only MODEL:EFFORT (repeatable)',
    },
    customRouterOptions.selector,
    {
      ...customRouterOptions.displayName,
      description: `${customRouterOptions.displayName.description}. Pass '' to clear it`,
    },
    {
      ...customRouterOptions.description,
      description: `${customRouterOptions.description.description}. Pass '' to clear it`,
    },
    jsonOption,
  ],
  examples: [
    {
      name: 'Order members by time to first token',
      value: `${packageName} ai-gateway routers custom update production-chat --selector ttft`,
    },
  ],
} as const;

export const routersCustomDeleteSubcommand = {
  name: 'delete',
  aliases: ['rm', 'del'],
  description: 'Delete a custom router',
  arguments: [
    {
      name: 'router',
      required: true,
      description: 'A name, or the Model ID router/<name>',
    },
  ],
  options: [
    {
      ...confirmNameOption,
      description: 'Approve the delete by naming the custom router',
    },
    jsonOption,
  ],
  examples: [
    {
      name: 'Delete a custom router, once a person approves',
      value: `${packageName} ai-gateway routers custom delete production-chat --confirm-name production-chat`,
    },
  ],
  consequence: 'destructive',
} as const;

export const routersCustomSubcommand = {
  name: 'custom',
  aliases: [],
  description:
    "List the current team's custom routers. A custom router orders its members by a selector and tries them in that order",
  summary: 'Manage custom routers, callable as router/<name>',
  runsWithoutSubcommand: true,
  arguments: [],
  subcommands: [
    routersCustomListSubcommand,
    routersCustomInspectSubcommand,
    routersCustomCreateSubcommand,
    routersCustomUpdateSubcommand,
    routersCustomDeleteSubcommand,
  ],
  options: routersCustomListSubcommand.options,
  examples: [
    {
      name: 'List custom routers',
      value: `${packageName} ai-gateway routers custom`,
    },
  ],
} as const;

export const routersSubcommand = {
  name: 'routers',
  aliases: [],
  description: 'Manage routers, callable as router/<name>',
  hidden: true,
  arguments: [],
  subcommands: [routersAutoSubcommand, routersCustomSubcommand],
  options: [],
  examples: [
    {
      name: 'List auto routers',
      value: `${packageName} ai-gateway routers auto`,
    },
    {
      name: 'List custom routers',
      value: `${packageName} ai-gateway routers custom`,
    },
  ],
} as const;

const AUTH_METHODS =
  'api_key, oidc, app_token, personal_access_token, or client_secret';
const USER_FORMS = "me, a team member's email or username, or a user ID";
const USER_NOTE =
  "--user matches the user of a request: the owner of its credential, which is the user behind a personal access token or an app token, or the user an API key's spend is attributed to. It never matches a request made with a project's OIDC token, a request made with a key whose spend is attributed to the team, or a request that cost nothing, like most failed requests. An email or username matches a team member in any letter case; a user ID does not have to be a member's, so it also finds a user who left the team.";
const ATTRIBUTIONS =
  "user with the username, team, project with its name for a project's OIDC token, or nothing when the gateway recorded none.";

export const requestsListSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description: 'List the AI Gateway requests of the current team',
  default: true,
  arguments: [],
  options: [
    {
      ...sinceOption,
      description: `${sinceOption.description} (default: 1h before --until)`,
    },
    untilOption,
    { ...projectOption, description: 'Filter by project name or ID' },
    {
      ...environmentOption,
      type: [String],
      description: 'Filter by environment, like production (repeatable)',
    },
    {
      name: 'model',
      shorthand: null,
      type: [String],
      argument: 'MODEL',
      deprecated: false,
      description: 'Filter by model, like openai/gpt-5 (repeatable)',
    },
    {
      name: 'provider',
      shorthand: null,
      type: [String],
      argument: 'PROVIDER',
      deprecated: false,
      description: 'Filter by provider, like anthropic (repeatable)',
    },
    {
      name: 'key',
      shorthand: null,
      type: [String],
      argument: 'KEY',
      deprecated: false,
      description: 'Filter by API key ID (repeatable)',
    },
    {
      name: 'status',
      shorthand: null,
      type: [String],
      argument: 'STATUS',
      deprecated: false,
      description: 'Filter by HTTP status, like 429 or 5xx (repeatable)',
    },
    {
      name: 'session',
      shorthand: null,
      type: String,
      argument: 'SESSION',
      deprecated: false,
      description: 'Filter by client session ID',
    },
    {
      name: 'agent',
      shorthand: null,
      type: [String],
      argument: 'AGENT',
      deprecated: false,
      description: 'Filter by coding agent, like Codex (repeatable)',
    },
    {
      name: 'auth-method',
      shorthand: null,
      type: [String],
      argument: 'AUTH_METHOD',
      deprecated: false,
      description: `Filter by auth method, like ${AUTH_METHODS} (repeatable)`,
    },
    {
      name: 'user',
      shorthand: null,
      type: [String],
      argument: 'USER',
      deprecated: false,
      description: `Filter by user: ${USER_FORMS} (repeatable)`,
    },
    {
      name: 'order',
      shorthand: null,
      type: String,
      argument: 'ORDER',
      deprecated: false,
      description: 'Sort by time: asc or desc (default: desc)',
    },
    {
      ...limitOption,
      description: 'Number of requests to return (default: 100, max: 1000)',
    },
    nextCursorOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'List the requests of the last hour',
      value: `${packageName} ai-gateway requests list`,
    },
    {
      name: 'List your own failed requests to one model in the last day as JSON',
      value: `${packageName} ai-gateway requests list --since 24h --user me --model openai/gpt-5 --status 4xx --status 5xx --json`,
    },
    {
      name: "List a session's requests, oldest first",
      placeholders: ['<SESSION>'],
      value: `${packageName} ai-gateway requests list --session <SESSION> --since 7d --order asc`,
    },
  ],
  helpSections: [
    {
      title: 'Notes',
      body: [
        'Requests are sorted by time, newest first by default. The time range can start at most 32 days ago. Write an ISO 8601 time with its zone, like 2026-11-15T18:00:00Z. The output shows times in UTC.',
        'Filters run on the server and match exactly. Repeat a repeatable option or separate its values with commas to match any of them; --session takes one ID, commas included. Different options must all match.',
        USER_NOTE,
        `Spend Attribution shows whose spend a request is: ${ATTRIBUTIONS}`,
        '--limit is the total to return, 100 by default. The CLI fetches it in pages of up to 100, and --next continues the same query after the last row. The cursor keeps the filters, sort order, and time range, so only --limit and --json can be passed with --next.',
      ],
    },
  ],
} as const;

export const requestsInspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description:
    "Show one AI Gateway request's model, status, tokens, cost, and timing",
  arguments: [
    {
      name: 'request',
      required: true,
      description: 'Generation ID, as shown by requests list',
    },
  ],
  options: [jsonOption],
  examples: [
    {
      name: 'Inspect a request',
      value: `${packageName} ai-gateway requests inspect gen_01KA0Z5V7M3QK8T2N9X4B6C1DE`,
    },
  ],
} as const;

export const requestsSubcommand = {
  name: 'requests',
  aliases: [],
  description: requestsListSubcommand.description,
  summary: 'List and inspect AI Gateway requests',
  runsWithoutSubcommand: true,
  arguments: [],
  subcommands: [requestsListSubcommand, requestsInspectSubcommand],
  options: requestsListSubcommand.options,
  helpSections: requestsListSubcommand.helpSections,
  examples: [
    {
      name: "List the last day's failed requests",
      value: `${packageName} ai-gateway requests --since 24h --status 4xx --status 5xx`,
    },
  ],
} as const;

export const sessionsListSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description:
    'List AI Gateway sessions by their last request, newest first. A session is the requests that share a client session ID',
  summary: 'List sessions by their last request, newest first',
  default: true,
  arguments: [],
  options: [
    {
      ...sinceOption,
      description: `${sinceOption.description} (default: 24h before --until, at most 7d ago)`,
    },
    untilOption,
    {
      ...projectOption,
      description: 'Only sessions whose last request was in this project',
    },
    {
      name: 'key',
      shorthand: null,
      type: [String],
      argument: 'KEY',
      deprecated: false,
      description:
        'Only sessions whose last request used this API key, by ID (repeatable)',
    },
    {
      name: 'agent',
      shorthand: null,
      type: [String],
      argument: 'AGENT',
      deprecated: false,
      description:
        'Only sessions whose last request came from this coding agent, like Cursor (repeatable)',
    },
    {
      name: 'auth-method',
      shorthand: null,
      type: [String],
      argument: 'AUTH_METHOD',
      deprecated: false,
      description: `Only sessions whose last request used this auth method, like ${AUTH_METHODS} (repeatable)`,
    },
    {
      name: 'user',
      shorthand: null,
      type: [String],
      argument: 'USER',
      deprecated: false,
      description: `Only sessions whose last request belongs to this user: ${USER_FORMS} (repeatable)`,
    },
    {
      ...limitOption,
      description: 'Number of sessions to return (default: 100, max: 1000)',
    },
    nextCursorOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'List the sessions of today and yesterday in UTC',
      value: `${packageName} ai-gateway sessions list`,
    },
    {
      name: 'List your own sessions with one coding agent in the last 7 days',
      value: `${packageName} ai-gateway sessions list --since 7d --user me --agent "Claude Code"`,
    },
    {
      name: 'Fetch the next page as JSON, using the cursor from pagination.next',
      placeholders: ['<CURSOR>'],
      value: `${packageName} ai-gateway sessions list --json --next=<CURSOR>`,
    },
  ],
  helpSections: [
    {
      title: 'Notes',
      body: [
        'A client session ID is sent by the caller or by a coding agent, or derived from the conversation.',
        "Every filter matches only the session's last request. Filters run on the server and match exact values; repeat --key, --agent, --auth-method, or --user, or separate values with commas, to match any of them.",
        USER_NOTE,
        `Spend Attribution shows whose spend the last request is: ${ATTRIBUTIONS}`,
        '--since and --until pick whole UTC days, not exact times: the list holds every session with a request in the days the time range touches. Totals cover those days, so a session that began before the first of them shows only its part.',
        '--limit is the total to return, 100 by default. The CLI fetches it in pages of up to 100, and --next continues the same query after the last row. The cursor keeps the filters and time range, so only --limit and --json can be passed with --next.',
      ],
    },
  ],
} as const;

export const sessionsInspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description:
    "Show one AI Gateway session: its totals, first and last request, models, providers, and the last request's details",
  summary: "Show one session's totals, models, and last request",
  arguments: [
    {
      name: 'session',
      required: true,
      description: 'Client session ID, as shown by sessions list',
    },
  ],
  options: [
    {
      ...sinceOption,
      description: `${sinceOption.description} (default: 7d ago, the maximum)`,
    },
    untilOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Inspect a session with requests in the last 7 days',
      placeholders: ['<SESSION>'],
      value: `${packageName} ai-gateway sessions inspect <SESSION>`,
    },
    {
      name: 'Read the result as JSON',
      placeholders: ['<SESSION>'],
      value: `${packageName} ai-gateway sessions inspect <SESSION> --json`,
    },
  ],
  helpSections: [
    {
      title: 'Notes',
      body: [
        'A session can be inspected for 7 days after its last request.',
        '--since and --until pick whole UTC days, not exact times: the session is found when it has a request in the days the time range touches. Totals and the last request cover those days, so a session that began before the first of them shows only its part.',
        '--json has every field and up to 50 models and providers. A session ID that starts with - goes after --.',
      ],
    },
  ],
} as const;

export const sessionsSubcommand = {
  name: 'sessions',
  aliases: [],
  description: sessionsListSubcommand.description,
  summary: 'Show sessions, the requests that share a client session ID',
  runsWithoutSubcommand: true,
  arguments: [],
  subcommands: [sessionsListSubcommand, sessionsInspectSubcommand],
  options: sessionsListSubcommand.options,
  helpSections: sessionsListSubcommand.helpSections,
  examples: [
    {
      name: 'List the sessions of today and yesterday in UTC',
      value: `${packageName} ai-gateway sessions`,
    },
    {
      name: 'List the last 7 days of sessions whose last request was in one project',
      value: `${packageName} ai-gateway sessions --since 7d --project acme-web`,
    },
  ],
} as const;

const aiGatewaySubcommands = [
  apiKeysSubcommand,
  budgetsSubcommand,
  rulesSubcommand,
  virtualModelsSubcommand,
  privateInferenceSubcommand,
  ...(process.env.__VERCEL_FF_AI_GATEWAY_ROUTERS === '1'
    ? [routersSubcommand]
    : []),
  setupSubcommand,
  codingAgentsSubcommand,
  modelsSubcommand,
  leaderboardSubcommand,
  requestsSubcommand,
  sessionsSubcommand,
] as const;

export const aiGatewayCommand = {
  name: 'ai-gateway',
  aliases: [],
  description: 'Manage AI Gateway resources',
  arguments: [],
  subcommands: aiGatewaySubcommands,
  options: [],
  examples: [
    {
      name: 'Create an API key with a $50 monthly budget that expires in 90 days',
      value: `${packageName} ai-gateway api-keys create --name my-key --amount 50 --refresh-period monthly --expiration 90d`,
    },
    {
      name: "Show an API key's budget and spend",
      value: `${packageName} ai-gateway budgets inspect api-key my-key --json`,
    },
    {
      name: 'List the model catalog as JSON',
      value: `${packageName} ai-gateway models list --json`,
    },
    {
      name: "Compare a model's providers by price and latency",
      value: `${packageName} ai-gateway models endpoints anthropic/claude-opus-4.8`,
    },
    {
      name: 'Connect local coding agents',
      value: `${packageName} ai-gateway setup`,
    },
  ],
  // Every command in the group, so one `--help` is enough to find a command
  // without a second `--help` on its parent.
  helpSections: [
    {
      title: 'All commands',
      rows: (aiGatewaySubcommands as ReadonlyArray<Command>)
        .filter(group => !group.hidden)
        .flatMap(group =>
          group.subcommands
            ? group.subcommands
                .filter(command => !command.hidden)
                .map(command => ({ path: [group.name, command.name], command }))
            : [{ path: [group.name], command: group }]
        )
        .map(({ path, command }) => ({
          syntax: [
            ...path,
            ...command.arguments.map(
              argument =>
                `${argument.required ? `<${argument.name}>` : `[${argument.name}]`}${argument.multiple ? '...' : ''}`
            ),
          ].join(' '),
          description: command.summary ?? command.description,
        })),
      body: [],
    },
  ],
} as const;
