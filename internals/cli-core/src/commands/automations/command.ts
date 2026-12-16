import {
  confirmNameOption,
  effectsDigestOption,
  jsonOption,
  limitOption,
  nextCursorOption,
  sinceOption,
  untilOption,
  yesOption,
} from '../../util/arg-common';
import { packageName } from '../../util/pkg-name';

const automationArgument = {
  name: 'automation',
  required: true,
  description: 'Automation ID (auto_...) or exact name',
} as const;

const runArgument = {
  name: 'run',
  required: true,
  description: 'Automation run ID (run_...)',
} as const;

const planArgument = {
  name: 'plan',
  required: true,
  description: 'Plan ID (plan_...)',
} as const;

const followOption = {
  name: 'follow',
  shorthand: 'f',
  type: Boolean,
  deprecated: false,
  description: 'Follow run progress until completion',
} as const;

const timeoutOption = {
  name: 'timeout',
  shorthand: null,
  type: String,
  argument: 'DURATION',
  deprecated: false,
  description:
    'Maximum time to wait with --follow, such as 30s, 5m, or 1h (default: 10m)',
} as const;

const scriptInputOption = {
  name: 'script',
  shorthand: null,
  type: String,
  argument: 'FILE',
  deprecated: false,
  description: 'Path to the TypeScript automation script, or - for stdin',
} as const;

const configInputOption = {
  name: 'config',
  shorthand: null,
  type: String,
  argument: 'FILE',
  deprecated: false,
  description: 'Path to a JSON config file, or - for stdin',
} as const;

const setOption = {
  name: 'set',
  shorthand: null,
  type: [String],
  argument: 'KEY=VALUE',
  deprecated: false,
  description:
    'Set a config value parsed against its schema (repeatable; conflicts with --config)',
} as const;

const automationFilterOption = {
  name: 'automation',
  shorthand: null,
  type: String,
  argument: 'AUTOMATION',
  deprecated: false,
  description: 'Filter by automation ID or exact name',
} as const;

const example = (
  name: string,
  args: string,
  placeholders?: ReadonlyArray<string>
) => ({
  name,
  value: `${packageName} automations ${args}`,
  ...(placeholders ? { placeholders } : {}),
});

// ---------------------------------------------------------------------------
// Automations leaf subcommands
// ---------------------------------------------------------------------------

export const listSubcommand = {
  name: 'list',
  aliases: ['ls'],
  default: true,
  description: 'List automations for the team',
  arguments: [],
  options: [
    {
      name: 'status',
      shorthand: null,
      type: String,
      argument: 'STATUS',
      deprecated: false,
      description: 'Filter by status: enabled or disabled',
    },
    {
      name: 'approval',
      shorthand: null,
      type: String,
      argument: 'STATUS',
      deprecated: false,
      description:
        'Filter by approval status: pending, approved, rejected, or revoked',
    },
    limitOption,
    nextCursorOption,
    jsonOption,
  ],
  examples: [
    example('List team automations', 'list'),
    example('List enabled automations as JSON', 'list --status enabled --json'),
    example('Continue listing automations', 'list --next <CURSOR>', [
      '<CURSOR>',
    ]),
  ],
} as const;

export const inspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description:
    'Show an automation, its triggers, permissions, capabilities, and approval status',
  arguments: [automationArgument],
  options: [
    {
      name: 'include-script',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Include the automation script source',
    },
    jsonOption,
  ],
  examples: [
    example('Inspect an automation by name', 'inspect stale-previews'),
    example(
      'Inspect an automation with its script source',
      'inspect auto_01J9ABC --include-script --json'
    ),
  ],
} as const;

export const createSubcommand = {
  name: 'create',
  aliases: [],
  description: 'Create an API-managed automation from a TypeScript script',
  arguments: [],
  options: [
    scriptInputOption,
    configInputOption,
    {
      name: 'no-enable',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Create the automation disabled (default: enabled)',
    },
    jsonOption,
  ],
  examples: [
    example(
      'Create an automation from a script file',
      'create --script ./stale-previews.ts'
    ),
    example(
      'Create a disabled automation with initial config',
      'create --script ./stale-previews.ts --config ./config.json --no-enable --json'
    ),
  ],
} as const;

export const updateSubcommand = {
  name: 'update',
  aliases: [],
  description: "Update an automation's script or configuration values",
  arguments: [automationArgument],
  options: [
    scriptInputOption,
    {
      ...configInputOption,
      description:
        'Replace the full config object from a JSON file or - for stdin (conflicts with --set)',
    },
    setOption,
    {
      ...confirmNameOption,
      description: 'Approve replacing a script by naming its Automation ID',
    },
    effectsDigestOption,
    {
      ...yesOption,
      description:
        "Confirm replacing a script (agents can't approve with --yes)",
    },
    jsonOption,
  ],
  examples: [
    example(
      'Update a config field',
      'update stale-previews --set maxAgeDays=7'
    ),
    example(
      'Replace an automation script',
      'update stale-previews --script ./stale-previews.ts'
    ),
    example(
      'Replace all config values from a file',
      'update stale-previews --config ./config.json --json'
    ),
  ],
  consequence: 'destructive',
} as const;

export const enableSubcommand = {
  name: 'enable',
  aliases: [],
  description: 'Enable an automation (idempotent; never approves permissions)',
  arguments: [automationArgument],
  options: [jsonOption],
  examples: [example('Enable an automation', 'enable stale-previews')],
} as const;

export const disableSubcommand = {
  name: 'disable',
  aliases: [],
  description: 'Disable an automation (idempotent; in-flight runs finish)',
  arguments: [automationArgument],
  options: [jsonOption],
  examples: [example('Disable an automation', 'disable stale-previews')],
} as const;

export const approveSubcommand = {
  name: 'approve',
  aliases: [],
  description:
    "Approve an automation's standing permissions for future runs (never starts a run)",
  arguments: [automationArgument],
  options: [
    {
      ...confirmNameOption,
      description: 'Approve standing permissions by naming the automation',
    },
    effectsDigestOption,
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
    jsonOption,
  ],
  examples: [
    example(
      'Preview and approve standing permissions',
      'approve stale-previews'
    ),
    example(
      'Approve standing permissions without a prompt, once a person approves',
      'approve auto_01J9STALE --confirm-name auto_01J9STALE --json'
    ),
  ],
  consequence: 'destructive',
} as const;

export const revokeSubcommand = {
  name: 'revoke',
  aliases: [],
  description: "Revoke an automation's standing permissions",
  arguments: [automationArgument],
  options: [
    {
      ...confirmNameOption,
      description:
        'Approve revoking standing permissions by naming the automation',
    },
    effectsDigestOption,
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
    jsonOption,
  ],
  examples: [
    example('Revoke standing permissions', 'revoke stale-previews'),
    example(
      'Revoke standing permissions without a prompt, once a person approves',
      'revoke auto_01J9STALE --confirm-name auto_01J9STALE --json'
    ),
  ],
  consequence: 'destructive',
} as const;

export const deleteSubcommand = {
  name: 'delete',
  aliases: ['rm', 'del'],
  description: 'Delete an API-created automation',
  arguments: [automationArgument],
  options: [
    {
      ...confirmNameOption,
      description: 'Approve the deletion by naming the automation',
    },
    effectsDigestOption,
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
    jsonOption,
  ],
  examples: [
    example('Delete an automation', 'delete stale-previews'),
    example(
      'Delete an automation without a prompt, once a person approves',
      'delete auto_01J9STALE --confirm-name auto_01J9STALE'
    ),
  ],
  consequence: 'destructive',
} as const;

export const runSubcommand = {
  name: 'run',
  aliases: [],
  description: 'Start a manual run of an automation',
  arguments: [automationArgument],
  options: [
    {
      name: 'input',
      shorthand: null,
      type: String,
      argument: 'FILE',
      deprecated: false,
      description: 'Path to a JSON input file, or - for stdin',
    },
    followOption,
    timeoutOption,
    jsonOption,
  ],
  examples: [
    example('Start a manual run', 'run stale-previews'),
    example(
      'Start a manual run with input and follow progress',
      'run stale-previews --input ./input.json --follow --timeout 5m --json'
    ),
  ],
} as const;

export const validateSubcommand = {
  name: 'validate',
  aliases: [],
  description: 'Validate an automation script against the team environment',
  arguments: [
    {
      name: 'file',
      required: true,
      description: 'Path to the TypeScript automation script, or - for stdin',
    },
  ],
  options: [jsonOption],
  examples: [
    example('Validate an automation script', 'validate ./stale-previews.ts'),
    example(
      'Validate an automation script as JSON',
      'validate ./stale-previews.ts --json'
    ),
  ],
} as const;

// ---------------------------------------------------------------------------
// `automations runs` group
// ---------------------------------------------------------------------------

export const runsListSubcommand = {
  name: 'list',
  aliases: ['ls'],
  default: true,
  description: 'List automation runs newest first',
  arguments: [],
  options: [
    automationFilterOption,
    {
      name: 'status',
      shorthand: null,
      type: String,
      argument: 'STATUS',
      deprecated: false,
      description:
        'Filter by run status: running, completed, failed, or cancelled',
    },
    {
      name: 'trigger',
      shorthand: null,
      type: String,
      argument: 'TRIGGER',
      deprecated: false,
      description: 'Filter by trigger type: event, cron, or manual',
    },
    sinceOption,
    untilOption,
    limitOption,
    nextCursorOption,
    jsonOption,
  ],
  examples: [
    example('List recent automation runs', 'runs list'),
    example(
      'List failed runs from the last 24 hours',
      'runs list --status failed --since 24h --json'
    ),
    example('Continue listing runs', 'runs list --next <CURSOR>', ['<CURSOR>']),
  ],
} as const;

export const runsInspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description:
    'Show an automation run, its execution Plan, and any proposed Plans',
  arguments: [runArgument],
  options: [
    {
      name: 'step',
      shorthand: null,
      type: String,
      argument: 'STEP',
      deprecated: false,
      description: 'Show status, logs, and tool calls for one step ID',
    },
    followOption,
    timeoutOption,
    jsonOption,
  ],
  examples: [
    example('Inspect an automation run', 'runs inspect run_01J9ABC'),
    example(
      'Inspect one step of a run as JSON',
      'runs inspect run_01J9ABC --step summarize --json'
    ),
    example(
      'Follow a running automation run',
      'runs inspect run_01J9ABC --follow --timeout 5m'
    ),
  ],
} as const;

export const runsCancelSubcommand = {
  name: 'cancel',
  aliases: [],
  description: 'Cancel an in-flight automation run',
  arguments: [runArgument],
  options: [jsonOption],
  examples: [
    example('Cancel a running automation run', 'runs cancel run_01J9ABC'),
  ],
} as const;

export const runsSubcommand = {
  name: 'runs',
  // No singular `run` alias: avoids colliding with `vercel automations run <automation>`.
  aliases: [],
  description: 'Inspect and manage automation runs',
  arguments: [],
  subcommands: [
    runsListSubcommand,
    runsInspectSubcommand,
    runsCancelSubcommand,
  ],
  options: [jsonOption],
  examples: [],
} as const;

// ---------------------------------------------------------------------------
// `automations plans` group
// ---------------------------------------------------------------------------

export const plansListSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description: 'List proposed Plans',
  arguments: [],
  options: [
    {
      name: 'status',
      shorthand: null,
      type: String,
      argument: 'STATUS',
      deprecated: false,
      description:
        'Filter by approval status: pending, approved, rejected, or revoked',
    },
    automationFilterOption,
    {
      name: 'run',
      shorthand: null,
      type: String,
      argument: 'RUN',
      deprecated: false,
      description: 'Filter by parent automation run ID',
    },
    limitOption,
    nextCursorOption,
    jsonOption,
  ],
  examples: [
    example('List pending Plans', 'plans list --status pending'),
    example('Continue listing Plans', 'plans list --next <CURSOR>', [
      '<CURSOR>',
    ]),
  ],
} as const;

export const plansInspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description: 'Show a Plan, its steps, permissions, approvers, and run status',
  arguments: [planArgument],
  options: [jsonOption],
  examples: [example('Inspect a Plan', 'plans inspect plan_01J9FIX --json')],
} as const;

export const plansApproveSubcommand = {
  name: 'approve',
  aliases: [],
  description:
    'Approve a single-use Plan and start it once 100% approved unless --no-run is set',
  arguments: [planArgument],
  options: [
    {
      name: 'no-run',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description:
        'Record approval without starting the run once fully approved',
    },
    {
      ...confirmNameOption,
      description: 'Approve the Plan by naming its Plan ID',
    },
    effectsDigestOption,
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
    followOption,
    timeoutOption,
    jsonOption,
  ],
  examples: [
    example(
      'Preview, approve, and follow a Plan',
      'plans approve plan_01J9FIX --follow'
    ),
    example(
      'Approve a Plan without starting it yet',
      'plans approve plan_01J9FIX --no-run --confirm-name plan_01J9FIX --json'
    ),
  ],
  consequence: 'destructive',
} as const;

export const plansRejectSubcommand = {
  name: 'reject',
  aliases: [],
  description: 'Reject a pending Plan',
  arguments: [planArgument],
  options: [
    {
      name: 'message',
      shorthand: null,
      type: String,
      argument: 'TEXT',
      deprecated: false,
      description: 'Reason for rejecting the Plan',
    },
    jsonOption,
  ],
  examples: [
    example(
      'Reject a pending Plan',
      'plans reject plan_01J9FIX --message "Rollback not needed"'
    ),
  ],
} as const;

export const plansRevokeSubcommand = {
  name: 'revoke',
  aliases: [],
  description: 'Revoke an approved Plan before it runs',
  arguments: [planArgument],
  options: [
    {
      ...confirmNameOption,
      description: 'Approve revoking the Plan by naming its Plan ID',
    },
    effectsDigestOption,
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
    jsonOption,
  ],
  examples: [example('Revoke an approved Plan', 'plans revoke plan_01J9FIX')],
  consequence: 'destructive',
} as const;

export const plansRunSubcommand = {
  name: 'run',
  aliases: [],
  description: 'Start an already-approved single-use Plan',
  arguments: [planArgument],
  options: [followOption, timeoutOption, jsonOption],
  examples: [
    example(
      'Run an approved Plan and follow progress',
      'plans run plan_01J9FIX --follow --json'
    ),
  ],
} as const;

export const plansSubcommand = {
  name: 'plans',
  aliases: ['plan'],
  description: 'Inspect, approve, reject, revoke, and run proposed Plans',
  arguments: [],
  subcommands: [
    plansListSubcommand,
    plansInspectSubcommand,
    plansApproveSubcommand,
    plansRejectSubcommand,
    plansRevokeSubcommand,
    plansRunSubcommand,
  ],
  options: [jsonOption],
  examples: [],
} as const;

// ---------------------------------------------------------------------------
// Root `vercel automations` command
// ---------------------------------------------------------------------------

export const automationsCommand = {
  name: 'automations',
  aliases: ['automation'],
  description: 'Manage team automations, runs, and Plans',
  hidden: true,
  arguments: [],
  subcommands: [
    listSubcommand,
    inspectSubcommand,
    createSubcommand,
    updateSubcommand,
    enableSubcommand,
    disableSubcommand,
    approveSubcommand,
    revokeSubcommand,
    deleteSubcommand,
    runSubcommand,
    validateSubcommand,
    runsSubcommand,
    plansSubcommand,
  ],
  options: [jsonOption],
  examples: [],
} as const;
