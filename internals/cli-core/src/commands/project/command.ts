import { packageName } from '../../util/pkg-name';
import { projectOption } from '../../util/arg-common';
import {
  allOption,
  confirmNameOption,
  formatOption,
  gitBranchOption,
  jsonOption,
  limitOption,
  nextCursorOption,
  yesOption,
} from '../../util/arg-common';

const sandboxRegionOption = {
  name: 'sandbox-region',
  shorthand: null,
  type: String,
  argument: 'REGION',
  description:
    'Set the default region for sandboxes created in the project. See the Vercel docs for available regions. Use "" to clear',
  deprecated: false,
} as const;

const sandboxFailoverRegionsOption = {
  name: 'sandbox-failover-regions',
  shorthand: null,
  type: String,
  argument: 'REGIONS',
  description:
    'Set the ordered, comma-separated failover regions for sandboxes created in the project. Requires a primary region and must not include it. Use "" to clear',
  deprecated: false,
} as const;

export const addSubcommand = {
  name: 'create',
  aliases: ['add'],
  description: 'Create a new project',
  arguments: [
    {
      name: 'name',
      required: true,
    },
  ],
  options: [],
  examples: [
    {
      name: 'Create a new project',
      value: `${packageName} project create my-project`,
    },
  ],
} as const;

const checksBlocksOption = {
  name: 'blocks',
  shorthand: null,
  type: String,
  description:
    'When listing: filter by blocking stage. When adding: blocking stage for the new check. Values: build-start, deployment-start, deployment-alias, deployment-promotion, none',
  deprecated: false,
} as const;

export const checksAddFlags = [
  formatOption,
  jsonOption,
  checksBlocksOption,
  {
    name: 'file',
    shorthand: null,
    type: String,
    description:
      'Path to JSON file for the POST body (see REST: Create a check). Overrides --check-name / related options.',
    deprecated: false,
  },
  {
    name: 'check-name',
    shorthand: null,
    type: String,
    description:
      'Name of the deployment check (required with --requires unless --file is set)',
    deprecated: false,
  },
  {
    name: 'requires',
    shorthand: null,
    type: String,
    description:
      'When the check runs: build-ready, deployment-url, or none (required with --check-name unless --file)',
    deprecated: false,
  },
  {
    name: 'timeout',
    shorthand: null,
    type: Number,
    description: 'Timeout in seconds for the new check (default: 300)',
    deprecated: false,
  },
  {
    name: 'targets',
    shorthand: null,
    type: String,
    description: 'Comma-separated deployment targets (e.g. production,preview)',
    deprecated: false,
  },
  {
    name: 'source',
    shorthand: null,
    type: String,
    description:
      'JSON string for the `source` object (integration, webhook, or git-provider)',
    deprecated: false,
  },
] as const;

/** Flags for `vercel project checks remove` / `rm` (subset of shared `checks` help). */
export const checksRemoveFlags = [formatOption, jsonOption] as const;

export const checksSubcommand = {
  name: 'checks',
  aliases: [],
  summary: 'List, add, or remove deployment checks for a project',
  description:
    'List, add, or remove deployment checks for a project (GET/POST/DELETE /v2/projects/.../checks)',
  arguments: [
    {
      name: 'name',
      required: false,
    },
  ],
  options: [...checksAddFlags],
  examples: [
    {
      name: 'List checks for the linked project',
      value: `${packageName} project checks`,
    },
    {
      name: 'Checks that block production alias assignment',
      value: `${packageName} project checks --blocks deployment-alias`,
    },
    {
      name: 'Add a check from a JSON file',
      value: `${packageName} project checks add my-app --file ./check.json`,
    },
    {
      name: 'Add a check with options (requires integration/webhook setup in the body via --file or --source)',
      value: `${packageName} project checks add --check-name "CI" --requires deployment-url --blocks deployment-alias`,
    },
    {
      name: 'Remove a check by id',
      value: `${packageName} project checks remove chk_abc123 my-app`,
    },
  ],
} as const;

export const inspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description: 'Displays information related to a project',
  arguments: [
    {
      name: 'name',
      required: false,
    },
  ],
  options: [yesOption, formatOption, jsonOption],
  examples: [
    {
      name: 'Inspect the linked project from the current directory',
      value: `${packageName} project inspect`,
    },
    {
      name: 'Inspect the project named "my-project"',
      value: `${packageName} project inspect my-project`,
    },
    {
      name: 'Inspect a project as JSON',
      value: `${packageName} project inspect my-project --json`,
    },
  ],
} as const;

export const listSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description: 'Show all projects in the selected scope',
  default: true,
  arguments: [],
  options: [
    {
      ...allOption,
      description:
        "Show the projects from every page (can't be used with --limit or --next)",
    },
    nextCursorOption,
    limitOption,
    formatOption,
    jsonOption,
    {
      name: 'update-required',
      description: 'A list of projects affected by an upcoming deprecation',
      shorthand: null,
      type: Boolean,
      deprecated: false,
    },
    {
      name: 'paused',
      description: 'Show only projects whose production traffic is paused',
      shorthand: null,
      type: Boolean,
      deprecated: false,
    },
    {
      name: 'query',
      shorthand: 'q',
      type: String,
      argument: 'TEXT',
      description:
        'Search projects by name or domain on the server (returns at most 300 projects)',
      deprecated: false,
    },
    // Hidden: `--filter` and `-f` are the old names of `--query`.
    {
      name: 'filter',
      shorthand: 'f',
      type: String,
      argument: 'NAME',
      description: 'Deprecated alias for `--query`',
      deprecated: true,
    },
  ],
  examples: [
    {
      name: 'Show the next page, using the cursor from the previous output',
      placeholders: ['<CURSOR>'],
      value: `${packageName} project list --next <CURSOR>`,
    },
    {
      name: 'List projects using a deprecated Node.js version in JSON format',
      value: `${packageName} project list --update-required --json`,
    },
    {
      name: 'Search projects by name',
      value: `${packageName} project list --query my-app`,
    },
    {
      name: 'List paused projects',
      value: `${packageName} project list --paused`,
    },
  ],
} as const;

export const pauseSubcommand = {
  descriptionTone: 'normal',
  name: 'pause',
  aliases: [],
  description:
    'Pause production traffic for a project (visitors will see an error page)',
  arguments: [
    {
      name: 'project',
      required: false,
    },
  ],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Pause the linked project',
      value: `${packageName} project pause`,
    },
    {
      name: 'Pause the project named "my-project"',
      value: `${packageName} project pause my-project`,
    },
    {
      name: 'Pause a project and print the result as JSON',
      value: `${packageName} project pause my-project --json`,
    },
  ],
} as const;

export const keepSubcommand = {
  name: 'keep',
  aliases: [],
  description:
    'Keep a temporary project by removing its scheduled automatic deletion',
  arguments: [
    {
      name: 'project',
      required: false,
    },
  ],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Keep the linked project',
      value: `${packageName} project keep`,
    },
    {
      name: 'Keep the project named "my-project"',
      value: `${packageName} project keep my-project`,
    },
  ],
} as const;

export const resumeSubcommand = {
  name: 'resume',
  aliases: ['unpause'],
  description: 'Resume production traffic for paused projects',
  arguments: [
    {
      name: 'project',
      required: false,
      multiple: true,
    },
  ],
  options: [
    {
      ...allOption,
      // Acting on many projects takes `--all` spelled out, not `-a`.
      shorthand: null,
      description: 'Resume every paused project in the team',
    },
    {
      ...yesOption,
      description:
        'Skip the confirmation prompt when resuming several projects (--all also needs --scope or VERCEL_ORG_ID)',
    },
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Resume the linked project',
      value: `${packageName} project resume`,
    },
    {
      name: 'Resume the project named "my-project"',
      value: `${packageName} project resume my-project`,
    },
    {
      name: 'Resume several projects',
      value: `${packageName} project resume my-site my-api`,
    },
    {
      name: 'Resume every paused project in the team',
      value: `${packageName} project resume --all`,
    },
    {
      name: 'Resume every paused project in a team without a prompt',
      value: `${packageName} project resume --all --yes --scope my-team`,
    },
    {
      name: 'Resume a project and print the result as JSON',
      value: `${packageName} project resume my-project --json`,
    },
  ],
} as const;

export const removeSubcommand = {
  name: 'delete',
  aliases: ['rm', 'del', 'remove'],
  description: 'Delete a project',
  arguments: [
    {
      name: 'name',
      required: true,
    },
  ],
  options: [
    {
      ...confirmNameOption,
      description:
        'Approve the delete by naming the project. Without a terminal, also pass --scope unless you belong to only one team',
    },
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
  ],
  examples: [
    {
      name: 'Delete a project without a prompt, once a person approves',
      value: `${packageName} project delete my-app --confirm-name my-app --scope my-team`,
    },
  ],
  consequence: 'severe',
} as const;

export const renameSubcommand = {
  name: 'rename',
  aliases: [],
  description: 'Rename a project',
  arguments: [
    {
      name: 'name',
      required: true,
    },
    {
      name: 'new-name',
      required: true,
    },
  ],
  options: [],
  examples: [
    {
      name: 'Rename a project',
      value: `${packageName} project rename my-project my-renamed-project`,
    },
  ],
} as const;

export const updateSubcommand = {
  name: 'update',
  aliases: ['set'],
  description:
    'Update one or more project settings; omitted settings remain unchanged',
  arguments: [
    {
      name: 'name',
      required: false,
    },
  ],
  options: [
    {
      name: 'framework',
      shorthand: null,
      type: String,
      argument: 'SLUG',
      description:
        'Set the framework preset by slug; use "other" to clear the preset',
      deprecated: false,
    },
    {
      name: 'build-command',
      shorthand: null,
      type: String,
      argument: 'COMMAND',
      description: 'Set the build command',
      deprecated: false,
    },
    {
      name: 'dev-command',
      shorthand: null,
      type: String,
      argument: 'COMMAND',
      description: 'Set the development command',
      deprecated: false,
    },
    {
      name: 'install-command',
      shorthand: null,
      type: String,
      argument: 'COMMAND',
      description: 'Set the install command',
      deprecated: false,
    },
    {
      name: 'output-directory',
      shorthand: null,
      type: String,
      argument: 'DIR',
      description: 'Set the output directory',
      deprecated: false,
    },
    {
      name: 'root-directory',
      shorthand: null,
      type: String,
      argument: 'DIR',
      description: 'Set the project root directory',
      deprecated: false,
    },
    {
      name: 'ignore-command',
      shorthand: null,
      type: String,
      argument: 'COMMAND',
      description:
        'Set the Ignore Command; the build is ignored when the command exits with code 0',
      deprecated: false,
    },
    {
      name: 'auto-detect',
      shorthand: null,
      type: [String],
      argument: 'SETTING',
      description:
        'Reset a setting to automatic detection; repeat for build-command, dev-command, install-command, output-directory, root-directory, or ignore-command',
      deprecated: false,
    },
    {
      name: 'source-files-outside-root-directory',
      shorthand: null,
      type: Boolean,
      description:
        'Include source files outside of the Root Directory in the Build Step',
      deprecated: false,
    },
    {
      name: 'no-source-files-outside-root-directory',
      shorthand: null,
      type: Boolean,
      description:
        'Exclude source files outside of the Root Directory from the Build Step',
      deprecated: false,
    },
    {
      name: 'fluid-compute',
      shorthand: null,
      type: Boolean,
      description: 'Turn on Fluid compute',
      deprecated: false,
      legacyValues: { on: 'on', off: 'off' },
    },
    {
      name: 'no-fluid-compute',
      shorthand: null,
      type: Boolean,
      description: 'Turn off Fluid compute',
      deprecated: false,
    },
    {
      name: 'function-cpu',
      shorthand: null,
      type: String,
      argument: 'TIER',
      description:
        'Set the default function CPU/memory tier: standard_legacy, standard, performance, or performance_xl',
      deprecated: false,
    },
    sandboxRegionOption,
    sandboxFailoverRegionsOption,
    {
      name: 'build-machine',
      shorthand: null,
      type: String,
      argument: 'TYPE',
      description:
        'Set the build machine type: basic, standard, enhanced, turbo, or elastic',
      deprecated: false,
    },
    {
      name: 'elastic-concurrency',
      shorthand: null,
      type: Boolean,
      description: 'Turn on elastic concurrency for builds',
      deprecated: false,
      legacyValues: { on: 'on', off: 'off' },
    },
    {
      name: 'no-elastic-concurrency',
      shorthand: null,
      type: Boolean,
      description: 'Turn off elastic concurrency for builds',
      deprecated: false,
    },
    {
      name: 'node-version',
      shorthand: null,
      type: String,
      argument: 'VERSION',
      description:
        'Set the Node.js major version as <major>.x, such as 24.x. See https://vercel.com/docs/functions/runtimes/node-js/node-js-versions for supported versions',
      deprecated: false,
    },
    {
      ...gitBranchOption,
      description:
        'Set the Production Branch, the Git branch that creates Production deployments',
    },
    {
      name: 'git-commit-status',
      shorthand: null,
      type: Boolean,
      description:
        'Turn on Vercel commit statuses in the connected Git repository',
      deprecated: false,
    },
    {
      name: 'no-git-commit-status',
      shorthand: null,
      type: Boolean,
      description: 'Turn off Vercel commit statuses',
      deprecated: false,
    },
    {
      name: 'git-pr-comments',
      shorthand: null,
      type: Boolean,
      description: 'Turn on Vercel comments on pull requests',
      deprecated: false,
    },
    {
      name: 'no-git-pr-comments',
      shorthand: null,
      type: Boolean,
      description: 'Turn off Vercel comments on pull requests',
      deprecated: false,
    },
    {
      name: 'github-deployment-events',
      shorthand: null,
      type: Boolean,
      description:
        'Turn on GitHub deployments and deployment_status events for each deployment',
      deprecated: false,
    },
    {
      name: 'no-github-deployment-events',
      shorthand: null,
      type: Boolean,
      description: 'Turn off GitHub deployments and deployment_status events',
      deprecated: false,
    },
    {
      name: 'require-verified-commits',
      shorthand: null,
      type: Boolean,
      description: 'Only create deployments for signed, verified commits',
      deprecated: false,
    },
    {
      name: 'no-require-verified-commits',
      shorthand: null,
      type: Boolean,
      description:
        'Create deployments for unverified commits, overriding the team setting',
      deprecated: false,
    },
    {
      name: 'inherit-verified-commits',
      shorthand: null,
      type: Boolean,
      description: 'Use the team setting for verified commits',
      deprecated: false,
    },
    {
      name: 'repository-dispatch-events',
      shorthand: null,
      type: Boolean,
      description:
        'Turn on GitHub repository_dispatch events for deployment events',
      deprecated: false,
    },
    {
      name: 'no-repository-dispatch-events',
      shorthand: null,
      type: Boolean,
      description: 'Turn off GitHub repository_dispatch events',
      deprecated: false,
    },
    {
      ...yesOption,
      description: 'Deprecated: has no effect',
    },
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Set the linked project framework preset to Next.js',
      value: `${packageName} project update --framework nextjs`,
    },
    {
      name: 'Set a named project framework preset to Vite',
      value: `${packageName} project update my-project --framework vite`,
    },
    {
      name: 'Update multiple settings in one command',
      value: `${packageName} project update my-project --build-command "pnpm build" --output-directory dist`,
    },
    {
      name: 'Reset individual settings to automatic detection',
      value: `${packageName} project update my-project --auto-detect build-command --auto-detect output-directory`,
    },
    {
      name: 'Enable Fluid compute and set the function CPU tier',
      value: `${packageName} project update my-project --fluid-compute --function-cpu performance`,
    },
    {
      name: 'Clear the framework preset and return JSON',
      value: `${packageName} project update my-project --framework other --json`,
    },
    {
      name: 'Set the sandbox default and failover regions',
      value: `${packageName} project update my-project --sandbox-region sfo1 --sandbox-failover-regions cle1,iad1`,
    },
    {
      name: 'Turn off Vercel comments on pull requests and commit statuses',
      value: `${packageName} project update my-project --no-git-pr-comments --no-git-commit-status`,
    },
    {
      name: 'Set the Root Directory, Ignore Command, and Production Branch of a monorepo project',
      value: `${packageName} project update my-project --root-directory apps/web --ignore-command "git diff --quiet HEAD^ HEAD ./" --git-branch main`,
    },
    {
      name: 'Build a monorepo project with only the files in its Root Directory',
      value: `${packageName} project update my-project --no-source-files-outside-root-directory`,
    },
  ],
} as const;

export const tokenSubcommand = {
  name: 'token',
  aliases: [],
  description: 'Get a development OIDC token for a project',
  arguments: [
    {
      name: 'name',
      required: false,
    },
  ],
  options: [yesOption, formatOption, jsonOption],
  examples: [
    {
      name: 'Get a development OIDC token for the linked project',
      value: `${packageName} project token`,
    },
    {
      name: 'Get a development OIDC token for the project named "my-project"',
      value: `${packageName} project token my-project`,
    },
    {
      name: 'Get a development OIDC token as JSON',
      value: `${packageName} project token my-project --json`,
    },
  ],
} as const;

export const accessSummarySubcommand = {
  descriptionTone: 'normal',
  name: 'access-summary',
  aliases: ['summary'],
  description:
    'Show member counts by team role for project access (requires access groups entitlement)',
  arguments: [
    {
      name: 'name',
      required: false,
    },
  ],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Summary for the linked project',
      value: `${packageName} project access-summary`,
    },
    {
      name: 'Summary as JSON',
      value: `${packageName} project access-summary my-app --json`,
    },
  ],
} as const;

export const membersRemoveFlags = [formatOption, jsonOption] as const;

export const PROJECT_MEMBER_ROLES = [
  'ADMIN',
  'PROJECT_DEVELOPER',
  'PROJECT_VIEWER',
  'PROJECT_GUEST',
] as const;

const memberRoleOption = {
  name: 'role',
  shorthand: null,
  type: String,
  argument: 'ROLE',
  description: `Project role when adding a member: ${PROJECT_MEMBER_ROLES.join(', ')}`,
  deprecated: false,
} as const;

export const membersAddFlags = [
  formatOption,
  jsonOption,
  memberRoleOption,
] as const;

export const membersSubcommand = {
  name: 'members',
  aliases: ['member'],
  description: 'List, add, or remove project members for a project',
  arguments: [
    {
      name: 'name',
      required: false,
    },
  ],
  options: [
    formatOption,
    jsonOption,
    {
      name: 'query',
      shorthand: 'q',
      type: String,
      argument: 'TEXT',
      description: 'Search project members by name, username, or email',
      deprecated: false,
    },
    // Hidden: `--search` is the old name of `--query`.
    {
      name: 'search',
      shorthand: null,
      type: String,
      description: 'Deprecated alias for `--query`',
      deprecated: true,
    },
    {
      name: 'limit',
      shorthand: 'n',
      type: Number,
      description: 'Limit number of project members returned (1-100)',
      deprecated: false,
    },
    nextCursorOption,
    memberRoleOption,
  ],
  examples: [
    {
      name: 'List members for the linked project',
      value: `${packageName} project members`,
    },
    {
      name: 'List members for a named project as JSON',
      value: `${packageName} project members my-project --json`,
    },
    {
      name: 'Add a member to a project by email with a role',
      value: `${packageName} project members add my-project user@example.com --role PROJECT_VIEWER`,
    },
    {
      name: 'Remove a member from a project',
      value: `${packageName} project members remove my-project user@example.com`,
    },
  ],
} as const;

const protectionPasswordValueOption = {
  name: 'protection-password',
  shorthand: null,
  type: String,
  argument: 'PASSWORD',
  description: 'Password that visitors must enter (max 72 characters)',
  deprecated: false,
} as const;

// Password Protection is a paid add-on. It is bought with
// `project buy password-protection` and stopped with
// `project cancel password-protection`, so `enable` and `disable` keep
// `--password` only as a hidden, deprecated option.
const deprecatedEnablePasswordOptions = [
  {
    name: 'password',
    shorthand: null,
    type: Boolean,
    description:
      'Deprecated. Buy Password Protection with `vercel project buy password-protection`',
    deprecated: true,
  },
  {
    ...protectionPasswordValueOption,
    description:
      'Deprecated. Pass it to `vercel project buy password-protection`',
    deprecated: true,
  },
] as const;

const disablePasswordOptions = [
  {
    name: 'password',
    shorthand: null,
    type: Boolean,
    description:
      'Deprecated. Cancel Password Protection with `vercel project cancel password-protection <name>`',
    deprecated: true,
  },
  // Parsed so `disable` can say it only belongs to buying.
  {
    ...protectionPasswordValueOption,
    description: 'Not used when disabling',
    deprecated: true,
  },
] as const;

// The settings `project protection enable` and `disable` change.
const protectionToggleOptions = [
  {
    name: 'vercel-authentication',
    shorthand: null,
    type: Boolean,
    description: 'Apply action to Vercel Authentication.',
    deprecated: false,
  },
  // Hidden: `--sso` is the old name of `--vercel-authentication`.
  {
    name: 'sso',
    shorthand: null,
    type: Boolean,
    description: 'Deprecated alias for `--vercel-authentication`',
    deprecated: true,
  },
  {
    name: 'deployment-type',
    shorthand: null,
    type: String,
    argument: 'TYPE',
    description:
      'When enabling --vercel-authentication or --password, which deployments to protect: standard (Standard Protection), all (All Deployments), preview (legacy Pre-Production Deployments), or legacy-standard (legacy Standard Protection) (default: the existing setting, otherwise legacy-standard)',
    deprecated: false,
  },
  {
    name: 'customer-support-code-visibility',
    shorthand: null,
    type: Boolean,
    description: 'Apply action to customer support code visibility protection.',
    deprecated: false,
  },
  {
    name: 'skew',
    shorthand: null,
    type: Boolean,
    description: 'Apply action to skew protection.',
    deprecated: false,
  },
  {
    name: 'skew-max-age',
    shorthand: null,
    type: String,
    argument: 'SECONDS',
    description:
      'When enabling with --skew, max age in seconds for skew protection (default: 2592000, 30 days).',
    deprecated: false,
  },
  {
    name: 'protection-bypass',
    shorthand: null,
    type: Boolean,
    description: 'Apply action to automation protection bypass secrets.',
    deprecated: false,
  },
  {
    name: 'protection-bypass-secret',
    shorthand: null,
    type: String,
    argument: 'SECRET',
    description:
      'Optional secret value for protection bypass. Required when disabling bypass.',
    deprecated: false,
  },
  {
    name: 'git-fork-protection',
    shorthand: null,
    type: Boolean,
    description: 'Apply action to Git fork protection.',
    deprecated: false,
  },
] as const;

export const protectionEnableSubcommand = {
  name: 'enable',
  aliases: [],
  description: 'Turn on deployment protection settings for a project',
  arguments: [{ name: 'name', required: false }],
  options: [
    formatOption,
    jsonOption,
    {
      ...yesOption,
      description:
        'Accepted for scripts. Enabling these settings never prompts',
    },
    ...deprecatedEnablePasswordOptions,
    ...protectionToggleOptions,
  ],
  examples: [
    {
      name: 'Enable Vercel Authentication for Preview deployments only',
      value: `${packageName} project protection enable my-app --vercel-authentication --deployment-type preview`,
    },
    {
      name: 'Enable Vercel Authentication with Standard Protection',
      value: `${packageName} project protection enable my-app --vercel-authentication --deployment-type standard`,
    },
    {
      name: 'Enable Vercel Authentication (legacy Standard Protection)',
      value: `${packageName} project protection enable my-app --vercel-authentication`,
    },
    {
      name: 'Enable customer support code visibility',
      value: `${packageName} project protection enable my-app --customer-support-code-visibility`,
    },
    {
      name: 'Enable skew protection',
      value: `${packageName} project protection enable my-app --skew`,
    },
    {
      name: 'Enable skew protection with custom max age (seconds)',
      value: `${packageName} project protection enable my-app --skew --skew-max-age 604800`,
    },
    {
      name: 'Enable automation protection bypass',
      value: `${packageName} project protection enable my-app --protection-bypass`,
    },
    {
      name: 'Enable Git fork protection',
      value: `${packageName} project protection enable my-app --git-fork-protection`,
    },
  ],
} as const;

export const protectionDisableSubcommand = {
  name: 'disable',
  aliases: [],
  description: 'Turn off deployment protection settings for a project',
  arguments: [{ name: 'name', required: false }],
  options: [
    formatOption,
    jsonOption,
    {
      ...yesOption,
      description:
        'Accepted for scripts. Disabling never asks for confirmation',
    },
    ...disablePasswordOptions,
    ...protectionToggleOptions,
  ],
  examples: [
    {
      name: 'Disable Vercel Authentication',
      value: `${packageName} project protection disable my-app --vercel-authentication`,
    },
    {
      name: 'Disable customer support code visibility',
      value: `${packageName} project protection disable my-app --customer-support-code-visibility`,
    },
    {
      name: 'Disable skew protection',
      value: `${packageName} project protection disable my-app --skew`,
    },
    {
      name: 'Disable bypass with secret',
      placeholders: ['<secret>'],
      value: `${packageName} project protection disable my-app --protection-bypass --protection-bypass-secret <secret>`,
    },
    {
      name: 'Disable Git fork protection',
      value: `${packageName} project protection disable my-app --git-fork-protection`,
    },
  ],
} as const;

export const protectionStatusSubcommand = {
  name: 'status',
  aliases: [],
  description: 'Show deployment protection settings for a project',
  arguments: [{ name: 'name', required: false }],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Protection settings for the linked project',
      value: `${packageName} project protection status`,
    },
    {
      name: 'Named project as JSON',
      value: `${packageName} project protection status my-app --json`,
    },
  ],
} as const;

export const protectionSubcommand = {
  name: 'protection',
  aliases: [],
  description:
    'Show or change Deployment Protection settings (Vercel Authentication, Skew Protection, and more) for a project',
  runsWithoutSubcommand: true,
  arguments: [{ name: 'name', required: false }],
  subcommands: [
    protectionStatusSubcommand,
    protectionEnableSubcommand,
    protectionDisableSubcommand,
  ],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Protection settings for the linked project',
      value: `${packageName} project protection status`,
    },
    {
      name: 'Named project as JSON',
      value: `${packageName} project protection status my-app --json`,
    },
    {
      name: 'Protect Preview deployments with Vercel Authentication',
      value: `${packageName} project protection enable my-app --vercel-authentication --deployment-type preview`,
    },
    {
      name: 'Buy Password Protection, a paid add-on',
      value: `${packageName} project buy password-protection my-app`,
    },
    {
      name: 'Cancel Password Protection',
      value: `${packageName} project cancel password-protection my-app`,
    },
  ],
} as const;

export const accessGroupsSubcommand = {
  name: 'access-groups',
  aliases: ['accessgroups'],
  description: 'List access groups for a project',
  arguments: [
    {
      name: 'name',
      required: false,
    },
  ],
  options: [
    formatOption,
    jsonOption,
    nextCursorOption,
    {
      name: 'query',
      shorthand: 'q',
      type: String,
      argument: 'TEXT',
      description: 'Search access groups by name',
      deprecated: false,
    },
    // Hidden: `--search` is the old name of `--query`.
    {
      name: 'search',
      shorthand: null,
      type: String,
      description: 'Deprecated alias for `--query`',
      deprecated: true,
    },
    {
      name: 'limit',
      shorthand: 'n',
      type: Number,
      description: 'Limit number of access groups returned (1-100)',
      deprecated: false,
    },
  ],
  examples: [
    {
      name: 'List access groups for the linked project',
      value: `${packageName} project access-groups`,
    },
    {
      name: 'List access groups for a named project as JSON',
      value: `${packageName} project access-groups my-project --json`,
    },
  ],
} as const;

export const webAnalyticsEnableSubcommand = {
  name: 'enable',
  aliases: [],
  default: true,
  description: 'Turn on Web Analytics for a project',
  arguments: [{ name: 'name', required: false }],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Enable Web Analytics for a named project',
      value: `${packageName} project web-analytics enable my-project`,
    },
    {
      name: 'Enable Web Analytics and print the result as JSON',
      value: `${packageName} project web-analytics enable my-project --json`,
    },
  ],
} as const;

export const webAnalyticsDisableSubcommand = {
  name: 'disable',
  aliases: [],
  description: 'Turn off Web Analytics for a project',
  arguments: [{ name: 'name', required: false }],
  options: [
    {
      ...yesOption,
      description:
        'Skip the confirmation prompt when disabling. Without a terminal, team projects also need --scope',
    },
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Disable Web Analytics for a named project',
      value: `${packageName} project web-analytics disable my-project`,
    },
    {
      name: 'Disable Web Analytics and print the result as JSON (non-interactive / agents)',
      value: `${packageName} project web-analytics disable my-project --yes --json`,
    },
  ],
} as const;

export const webAnalyticsSubcommand = {
  name: 'web-analytics',
  aliases: [],
  description: 'Enable or disable Web Analytics for a project',
  arguments: [],
  subcommands: [webAnalyticsEnableSubcommand, webAnalyticsDisableSubcommand],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Enable Web Analytics for the linked project (omitting the action defaults to enable)',
      value: `${packageName} project web-analytics`,
    },
    {
      name: 'Enable Web Analytics for a named project',
      value: `${packageName} project web-analytics enable my-project`,
    },
    {
      name: 'Disable Web Analytics for a named project',
      value: `${packageName} project web-analytics disable my-project`,
    },
    {
      name: 'Disable Web Analytics and print the result as JSON (non-interactive / agents)',
      value: `${packageName} project web-analytics disable my-project --yes --json`,
    },
    {
      name: 'Enable Web Analytics and print the result as JSON',
      value: `${packageName} project web-analytics enable my-project --json`,
    },
  ],
} as const;

// The `speed-insights` group is deprecated: kept routable, hidden from help.
// Speed Insights Plus is bought with `project buy speed-insights-plus` and
// stopped with `project cancel speed-insights-plus`.
export const speedInsightsEnableSubcommand = {
  name: 'enable',
  aliases: [],
  hidden: true,
  description:
    'Deprecated, and buys nothing. Buy Speed Insights Plus with `vercel project buy speed-insights-plus <name>`',
  arguments: [{ name: 'name', required: false }],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Buy Speed Insights Plus for a project',
      value: `${packageName} project buy speed-insights-plus my-project`,
    },
  ],
} as const;

export const speedInsightsDisableSubcommand = {
  name: 'disable',
  aliases: [],
  hidden: true,
  description:
    'Deprecated. Cancel Speed Insights Plus with `vercel project cancel speed-insights-plus <name>`',
  arguments: [{ name: 'name', required: false }],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Cancel Speed Insights Plus for a project',
      value: `${packageName} project cancel speed-insights-plus my-project`,
    },
  ],
} as const;

export const speedInsightsSubcommand = {
  name: 'speed-insights',
  aliases: [],
  hidden: true,
  description:
    'Deprecated. Buy Speed Insights Plus with `vercel project buy speed-insights-plus <name>`, and cancel it with `vercel project cancel speed-insights-plus <name>`',
  arguments: [],
  subcommands: [speedInsightsEnableSubcommand, speedInsightsDisableSubcommand],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Buy Speed Insights Plus for a project',
      value: `${packageName} project buy speed-insights-plus my-project`,
    },
    {
      name: 'Cancel Speed Insights Plus for a project',
      value: `${packageName} project cancel speed-insights-plus my-project`,
    },
  ],
} as const;

export const buySpeedInsightsPlusSubcommand = {
  descriptionTone: 'normal',
  name: 'speed-insights-plus',
  aliases: [],
  description:
    'Buy Speed Insights Plus for a project. It is a paid add-on, and the purchase starts right away with no confirmation. To stop it, run `vercel project cancel speed-insights-plus <name>`',
  arguments: [{ name: 'name', required: true }],
  options: [jsonOption],
  examples: [
    {
      name: 'Buy Speed Insights Plus for a project',
      value: `${packageName} project buy speed-insights-plus my-project`,
    },
    {
      name: 'From an agent or a script: name the team too',
      value: `${packageName} project buy speed-insights-plus my-project --scope my-team`,
    },
    {
      name: 'Buy it and print the result as JSON',
      value: `${packageName} project buy speed-insights-plus my-project --json`,
    },
    {
      name: 'Cancel it for that project',
      value: `${packageName} project cancel speed-insights-plus my-project`,
    },
  ],
} as const;

export const buyPasswordProtectionSubcommand = {
  descriptionTone: 'normal',
  name: 'password-protection',
  aliases: [],
  description:
    'Buy Password Protection for a project. It is a paid add-on, and the purchase starts right away with no confirmation. To stop it, run `vercel project cancel password-protection <name>`',
  arguments: [{ name: 'name', required: true }],
  options: [jsonOption, protectionPasswordValueOption],
  examples: [
    {
      name: 'Buy Password Protection for a project and set the password',
      placeholders: ['<password>'],
      value: `${packageName} project buy password-protection my-app --protection-password <password>`,
    },
    {
      name: 'From an agent or a script: name the team too',
      placeholders: ['<password>'],
      value: `${packageName} project buy password-protection my-app --protection-password <password> --scope my-team`,
    },
    {
      name: 'Cancel it for that project',
      value: `${packageName} project cancel password-protection my-app`,
    },
  ],
} as const;

export const buyPrioritySubcommand = {
  descriptionTone: 'normal',
  name: 'priority',
  aliases: [],
  description:
    'Buy Priority for a project. It is a paid add-on in public beta, so a person confirms the price and the Public Beta Agreement in a terminal. To stop it, run `vercel project cancel priority <name>`',
  arguments: [{ name: 'name', required: true }],
  options: [jsonOption],
  examples: [
    {
      name: 'Buy Priority for a project',
      value: `${packageName} project buy priority my-project`,
    },
    {
      name: 'Cancel it for that project',
      value: `${packageName} project cancel priority my-project`,
    },
  ],
} as const;

export const buySubcommand = {
  descriptionTone: 'normal',
  name: 'buy',
  aliases: [],
  description:
    'Buy a paid add-on for a project (`speed-insights-plus`, `password-protection`, `priority`). To stop it, run `vercel project cancel`',
  summary:
    'Buy a paid add-on for a project (`speed-insights-plus`, `password-protection`, `priority`)',
  arguments: [],
  subcommands: [
    buySpeedInsightsPlusSubcommand,
    buyPasswordProtectionSubcommand,
    buyPrioritySubcommand,
  ],
  subcommandsTitle: 'Add-ons',
  options: [jsonOption],
  examples: [
    {
      name: 'Buy Speed Insights Plus for a project',
      value: `${packageName} project buy speed-insights-plus my-project`,
    },
    {
      name: 'Buy Password Protection for a project',
      value: `${packageName} project buy password-protection my-project`,
    },
    {
      name: 'Buy Priority for a project',
      value: `${packageName} project buy priority my-project`,
    },
  ],
} as const;

export const cancelSpeedInsightsPlusSubcommand = {
  descriptionTone: 'normal',
  name: 'speed-insights-plus',
  aliases: [],
  description:
    'Cancel Speed Insights Plus for a project, with no confirmation. The project moves to the Speed Insights free tier, and the charge ends with the current billing period',
  arguments: [{ name: 'name', required: true }],
  options: [jsonOption],
  examples: [
    {
      name: 'Cancel Speed Insights Plus for a project',
      value: `${packageName} project cancel speed-insights-plus my-project`,
    },
    {
      name: 'From an agent or a script: name the team too',
      value: `${packageName} project cancel speed-insights-plus my-project --scope my-team`,
    },
    {
      name: 'Buy it again for that project',
      value: `${packageName} project buy speed-insights-plus my-project`,
    },
  ],
} as const;

export const cancelPasswordProtectionSubcommand = {
  descriptionTone: 'normal',
  name: 'password-protection',
  aliases: [],
  description:
    'Cancel Password Protection for a project, with no confirmation. Its deployments stop asking for a password, and the charge ends with the current billing period',
  arguments: [{ name: 'name', required: true }],
  options: [jsonOption],
  examples: [
    {
      name: 'Cancel Password Protection for a project',
      value: `${packageName} project cancel password-protection my-app`,
    },
    {
      name: 'From an agent or a script: name the team too',
      value: `${packageName} project cancel password-protection my-app --scope my-team`,
    },
    {
      name: 'Buy it again for that project',
      value: `${packageName} project buy password-protection my-app`,
    },
  ],
} as const;

export const cancelPrioritySubcommand = {
  descriptionTone: 'normal',
  name: 'priority',
  aliases: [],
  description:
    'Cancel Priority for a project. Its charge stops, and its Priority features turn off: Firewall rules with bot or response conditions stop running and Page Integrity turns off. A terminal asks first; elsewhere `--confirm-name` approves it',
  arguments: [{ name: 'name', required: true }],
  options: [jsonOption, confirmNameOption],
  examples: [
    {
      name: 'Cancel Priority for a project',
      value: `${packageName} project cancel priority my-project`,
    },
    {
      name: 'From an agent or a script, once a person approves: name the project and the team',
      value: `${packageName} project cancel priority my-project --confirm-name my-project --scope my-team`,
    },
    {
      name: 'Buy it again for that project',
      value: `${packageName} project buy priority my-project`,
    },
  ],
  consequence: 'destructive',
} as const;

export const cancelSubcommand = {
  descriptionTone: 'normal',
  name: 'cancel',
  aliases: [],
  description:
    'Cancel a paid add-on for a project (`speed-insights-plus`, `password-protection`, `priority`). To buy one, run `vercel project buy`',
  summary:
    'Cancel a paid add-on for a project (`speed-insights-plus`, `password-protection`, `priority`)',
  arguments: [],
  subcommands: [
    cancelSpeedInsightsPlusSubcommand,
    cancelPasswordProtectionSubcommand,
    cancelPrioritySubcommand,
  ],
  subcommandsTitle: 'Add-ons',
  options: [jsonOption],
  examples: [
    {
      name: 'Cancel Speed Insights Plus for a project',
      value: `${packageName} project cancel speed-insights-plus my-project`,
    },
    {
      name: 'Cancel Password Protection for a project',
      value: `${packageName} project cancel password-protection my-project`,
    },
    {
      name: 'Cancel Priority for a project',
      value: `${packageName} project cancel priority my-project`,
    },
  ],
} as const;

export const observabilityEnableSubcommand = {
  name: 'enable',
  aliases: [],
  description: 'Turn on Observability Plus for a project',
  arguments: [{ name: 'name', required: false }],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Enable Observability Plus for the linked project',
      value: `${packageName} project observability enable`,
    },
    {
      name: 'Enable Observability Plus and print the result as JSON',
      value: `${packageName} project observability enable my-project --json`,
    },
  ],
} as const;

export const observabilityDisableSubcommand = {
  name: 'disable',
  aliases: [],
  description: 'Turn off Observability Plus for a project',
  arguments: [{ name: 'name', required: false }],
  options: [
    {
      ...yesOption,
      description:
        'Skip the confirmation prompt when disabling. Without a terminal, team projects also need --scope',
    },
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Disable Observability Plus for a named project',
      value: `${packageName} project observability disable my-project`,
    },
    {
      name: 'Disable Observability Plus and print the result as JSON',
      value: `${packageName} project observability disable my-project --yes --scope my-team --json`,
    },
  ],
} as const;

export const observabilitySubcommand = {
  name: 'observability',
  aliases: [],
  description: 'Enable or disable Observability Plus for a project',
  arguments: [],
  subcommands: [observabilityEnableSubcommand, observabilityDisableSubcommand],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Enable Observability Plus for the linked project',
      value: `${packageName} project observability enable`,
    },
    {
      name: 'Disable Observability Plus for a named project',
      value: `${packageName} project observability disable my-project`,
    },
    {
      name: 'Enable Observability Plus and print the result as JSON',
      value: `${packageName} project observability enable my-project --json`,
    },
    {
      name: 'Disable Observability Plus and print the result as JSON',
      value: `${packageName} project observability disable my-project --yes --scope my-team --json`,
    },
  ],
} as const;

// The `priority` group is deprecated: kept routable, hidden from help.
// Priority is bought with `project buy priority` and stopped with
// `project cancel priority`.
export const priorityEnableSubcommand = {
  name: 'enable',
  aliases: [],
  hidden: true,
  description:
    'Deprecated, and buys nothing. Buy Priority with `vercel project buy priority <name>`',
  arguments: [{ name: 'name', required: false }],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Buy Priority for a project',
      value: `${packageName} project buy priority my-project`,
    },
  ],
} as const;

export const priorityDisableSubcommand = {
  name: 'disable',
  aliases: [],
  hidden: true,
  description:
    'Deprecated. Cancel Priority with `vercel project cancel priority <name>`',
  arguments: [{ name: 'name', required: false }],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Cancel Priority for a project',
      value: `${packageName} project cancel priority my-project`,
    },
  ],
} as const;

export const prioritySubcommand = {
  name: 'priority',
  aliases: ['priority-project'],
  hidden: true,
  description:
    'Deprecated. Buy Priority with `vercel project buy priority <name>`, and cancel it with `vercel project cancel priority <name>`',
  arguments: [],
  subcommands: [priorityEnableSubcommand, priorityDisableSubcommand],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Buy Priority for a project',
      value: `${packageName} project buy priority my-project`,
    },
    {
      name: 'Cancel Priority for a project',
      value: `${packageName} project cancel priority my-project`,
    },
  ],
} as const;

export const dangerouslyDeleteImmutableStaticAssetSubcommand = {
  descriptionTone: 'normal',
  name: 'dangerously-delete-immutable-static-asset',
  aliases: [],
  // Break-glass command: excluded from `project --help` on purpose.
  hidden: true,
  description:
    'Permanently delete an immutable static asset from storage. This action can not be undone. Any request to this static asset will serve a 410 response for 7 days and then return a 404.',
  arguments: [
    {
      name: 'path',
      required: true,
    },
  ],
  options: [projectOption],
  examples: [
    {
      name: 'Permanently delete an immutable static asset from storage',
      value: `${packageName} project dangerously-delete-immutable-static-asset _next/static/immutable/chunks/example.js`,
    },
  ],
} as const;

export const projectCommand = {
  name: 'project',
  aliases: ['projects'],
  description: 'Manage your Vercel projects',
  arguments: [],
  subcommands: [
    addSubcommand,
    accessSummarySubcommand,
    buySubcommand,
    cancelSubcommand,
    checksSubcommand,
    inspectSubcommand,
    listSubcommand,
    membersSubcommand,
    accessGroupsSubcommand,
    protectionSubcommand,
    webAnalyticsSubcommand,
    speedInsightsSubcommand,
    pauseSubcommand,
    keepSubcommand,
    observabilitySubcommand,
    prioritySubcommand,
    resumeSubcommand,
    updateSubcommand,
    renameSubcommand,
    removeSubcommand,
    tokenSubcommand,
    dangerouslyDeleteImmutableStaticAssetSubcommand,
  ],
  options: [],
  examples: [
    {
      name: 'List projects in the current scope',
      value: `${packageName} project list`,
    },
    {
      name: 'Inspect a project',
      value: `${packageName} project inspect my-project`,
    },
    {
      name: 'Pause production traffic for a project',
      value: `${packageName} project pause my-project`,
    },
  ],
} as const;
