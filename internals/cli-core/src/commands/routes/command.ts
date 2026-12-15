import { packageName } from '../../util/pkg-name';
import {
  confirmNameOption,
  effectsDigestOption,
  jsonOption,
  limitOption,
  projectOption,
  yesOption,
} from '../../util/arg-common';

export const listSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description:
    'List all routing rules for the current project. These routes apply to all deployments and environments.',
  arguments: [],
  options: [
    projectOption,
    jsonOption,
    {
      name: 'query',
      description: 'Search by name, description, source, or destination',
      shorthand: 'q',
      type: String,
      argument: 'TEXT',
      deprecated: false,
    },
    // Hidden: `--search` and `-s` are the old names of `--query`.
    {
      name: 'search',
      description: 'Deprecated alias for `--query`',
      shorthand: 's',
      type: String,
      argument: 'QUERY',
      deprecated: true,
    },
    {
      name: 'type',
      description: 'Filter by type: rewrite, redirect, set_status, transform',
      shorthand: null,
      type: String,
      argument: 'TYPE',
      deprecated: false,
    },
    // Hidden: `--filter` and `-f` are the old names of `--type`.
    {
      name: 'filter',
      description: 'Deprecated alias for `--type`',
      shorthand: 'f',
      type: String,
      argument: 'TYPE',
      deprecated: true,
    },
    {
      name: 'production',
      description: 'List routes from the live production version',
      shorthand: null,
      type: Boolean,
      deprecated: false,
    },
    {
      name: 'routes-version',
      description: 'List routes from a specific version',
      shorthand: null,
      type: String,
      argument: 'VERSION',
      deprecated: false,
    },
    // Hidden: `--version-id` is the old name of `--routes-version`.
    {
      name: 'version-id',
      description: 'Deprecated alias for `--routes-version`',
      shorthand: null,
      type: String,
      argument: 'VERSION_ID',
      deprecated: true,
    },
    {
      name: 'diff',
      description:
        'Compare staged changes against production. Use with --routes-version to compare a specific version.',
      shorthand: null,
      type: Boolean,
      deprecated: false,
    },
    {
      name: 'expand',
      description: 'Show expanded details for each route',
      shorthand: null,
      deprecatedShorthand: 'e',
      type: Boolean,
      deprecated: false,
    },
  ],
  examples: [
    {
      name: 'List all routes',
      value: `${packageName} routes list`,
    },
    {
      name: 'Search for routes',
      value: `${packageName} routes list --query "api"`,
    },
    {
      name: 'Filter by type',
      value: `${packageName} routes list --type rewrite`,
    },
    {
      name: 'Show staged changes',
      value: `${packageName} routes list --diff`,
    },
    {
      name: 'Show live production routes',
      value: `${packageName} routes list --production`,
    },
    {
      name: 'Show expanded details',
      value: `${packageName} routes list --expand`,
    },
  ],
} as const;

export const listVersionsSubcommand = {
  name: 'list-versions',
  aliases: ['ls-versions'],
  description: 'List all versions of routing rules',
  arguments: [],
  options: [
    projectOption,
    jsonOption,
    {
      ...limitOption,
      description: 'Number of versions to fetch (default: 20, max: 100)',
    },
    // Hidden: `--count` is the old name of `--limit`.
    {
      name: 'count',
      description: 'Deprecated alias for `--limit`',
      shorthand: null,
      type: Number,
      argument: 'NUMBER',
      deprecated: true,
    },
  ],
  examples: [
    {
      name: 'List route versions',
      value: `${packageName} routes list-versions`,
    },
    {
      name: 'List more versions',
      value: `${packageName} routes list-versions --limit 50`,
    },
  ],
} as const;

export const inspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description: 'Show detailed information about a specific route',
  arguments: [
    {
      name: 'name-or-id',
      required: true,
    },
  ],
  options: [
    projectOption,
    jsonOption,
    {
      name: 'diff',
      description: 'Compare staged changes against production for this route',
      shorthand: null,
      type: Boolean,
      deprecated: false,
    },
  ],
  examples: [
    {
      name: 'Inspect a route by name',
      value: `${packageName} routes inspect "API rewrite"`,
    },
    {
      name: 'Inspect a route by ID',
      value: `${packageName} routes inspect abc123`,
    },
    {
      name: 'Show staged changes for a route',
      value: `${packageName} routes inspect "My route" --diff`,
    },
  ],
} as const;

export const addSubcommand = {
  name: 'add',
  aliases: [],
  description: 'Add a new routing rule to the project',
  arguments: [
    {
      name: 'name',
      required: false,
    },
  ],
  options: [
    projectOption,
    // Path & Matching
    {
      name: 'src',
      description: 'Path pattern (required in non-interactive mode)',
      shorthand: null,
      type: String,
      argument: 'PATTERN',
      deprecated: false,
    },
    {
      name: 'src-syntax',
      description:
        'Path syntax: regex, path-to-regexp, equals (default: regex)',
      shorthand: null,
      type: String,
      argument: 'TYPE',
      deprecated: false,
    },
    // Primary Actions
    {
      name: 'action',
      description:
        'Action type: rewrite, redirect, or set-status (required with --dest/--status)',
      shorthand: null,
      type: String,
      argument: 'TYPE',
      deprecated: false,
    },
    {
      name: 'dest',
      description: 'Destination URL for rewrite or redirect',
      shorthand: null,
      type: String,
      argument: 'URL',
      deprecated: false,
    },
    {
      name: 'status',
      description:
        'Status code (301/302/307/308 for redirect, or any for set-status)',
      shorthand: null,
      type: Number,
      argument: 'CODE',
      deprecated: false,
    },
    // Response Headers
    {
      name: 'set-response-header',
      description: 'Set response header: key=value (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'HEADER',
      deprecated: false,
    },
    {
      name: 'append-response-header',
      description: 'Append to response header: key=value (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'HEADER',
      deprecated: false,
    },
    {
      name: 'delete-response-header',
      description: 'Delete response header: key (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'KEY',
      deprecated: false,
    },
    // Request Headers
    {
      name: 'set-request-header',
      description: 'Set request header: key=value (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'HEADER',
      deprecated: false,
    },
    {
      name: 'append-request-header',
      description: 'Append to request header: key=value (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'HEADER',
      deprecated: false,
    },
    {
      name: 'delete-request-header',
      description: 'Delete request header: key (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'KEY',
      deprecated: false,
    },
    // Request Query
    {
      name: 'set-request-query',
      description: 'Set query parameter: key=value (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'PARAM',
      deprecated: false,
    },
    {
      name: 'append-request-query',
      description: 'Append to query parameter: key=value (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'PARAM',
      deprecated: false,
    },
    {
      name: 'delete-request-query',
      description: 'Delete query parameter: key (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'KEY',
      deprecated: false,
    },
    // Conditions
    {
      name: 'has',
      description:
        'Condition that must match: type:key or type:key:value (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'CONDITION',
      deprecated: false,
    },
    {
      name: 'missing',
      description:
        '"Does not have" condition: type:key or type:key:value (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'CONDITION',
      deprecated: false,
    },
    // Metadata
    {
      name: 'description',
      description: 'Route description (max 1024 chars)',
      shorthand: null,
      type: String,
      argument: 'TEXT',
      deprecated: false,
    },
    {
      name: 'no-enable',
      description: 'Add the route turned off (default: on)',
      shorthand: null,
      type: Boolean,
      deprecated: false,
    },
    {
      // Hidden: the old name of `--no-enable`.
      name: 'disabled',
      description: 'Deprecated alias for `--no-enable`',
      shorthand: null,
      type: Boolean,
      deprecated: true,
    },
    {
      name: 'ai',
      description:
        'Generate route from a natural language description (AI-powered)',
      shorthand: null,
      type: String,
      argument: 'PROMPT',
      deprecated: false,
    },
    {
      name: 'position',
      description: 'Position: start, end, after:<id>, before:<id>',
      shorthand: null,
      type: String,
      argument: 'POSITION',
      deprecated: false,
    },
    {
      name: 'yes',
      description: 'Skip confirmation prompts',
      shorthand: 'y',
      type: Boolean,
      deprecated: false,
    },
  ],
  examples: [
    {
      name: 'Interactive mode',
      value: `${packageName} routes add`,
    },
    {
      name: 'Create with AI',
      value: `${packageName} routes add --ai "Rewrite /api/* to https://backend.internal/*"`,
    },
    {
      name: 'Add a rewrite',
      value: `${packageName} routes add "API Proxy" --src "/api/:path*" --src-syntax path-to-regexp --action rewrite --dest "https://api.example.com/:path*" --yes`,
    },
    {
      name: 'Add a redirect',
      value: `${packageName} routes add "Old Blog" --src "/blog" --src-syntax equals --action redirect --dest "/articles" --status 301 --yes`,
    },
    {
      name: 'Add CORS headers',
      value: `${packageName} routes add "CORS" --src "^/api/.*$" --set-response-header "Access-Control-Allow-Origin=*" --yes`,
    },
    {
      name: 'Block access (set status)',
      value: `${packageName} routes add "Block Admin" --src "^/admin/.*$" --action set-status --status 403 --yes`,
    },
    {
      name: 'Conditional redirect',
      value: `${packageName} routes add "Auth Required" --src "/protected/:path*" --src-syntax path-to-regexp --action redirect --dest "/login" --status 307 --missing "cookie:session" --yes`,
    },
    {
      name: 'Rewrite with request headers',
      value: `${packageName} routes add "Backend Proxy" --src "/backend/:path*" --src-syntax path-to-regexp --action rewrite --dest "https://internal.example.com/:path*" --set-request-header "X-Forwarded-Host=myapp.com" --yes`,
    },
    {
      name: 'Add route at start',
      value: `${packageName} routes add "Priority Route" --src "/priority" --src-syntax equals --action rewrite --dest "/handler" --position start --yes`,
    },
  ],
} as const;

export const publishSubcommand = {
  name: 'publish',
  aliases: [],
  description: 'Publish all staged routing changes to production',
  arguments: [],
  options: [
    projectOption,
    {
      ...yesOption,
      description: 'Skip the confirmation prompt when publishing',
    },
  ],
  examples: [
    {
      name: 'Publish staged changes',
      value: `${packageName} routes publish`,
    },
    {
      name: 'Publish without confirmation',
      value: `${packageName} routes publish --yes`,
    },
  ],
} as const;

export const restoreSubcommand = {
  name: 'restore',
  aliases: [],
  description: 'Restore a previous routing version to production',
  arguments: [
    {
      name: 'version-id',
      required: true,
    },
  ],
  options: [
    projectOption,
    {
      ...confirmNameOption,
      description: 'Approve the restore by naming the project',
    },
    effectsDigestOption,
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
  ],
  examples: [
    {
      name: 'Restore a previous version',
      placeholders: ['<version-id>'],
      value: `${packageName} routes restore <version-id>`,
    },
    {
      name: 'Restore without a prompt, once a person approves',
      placeholders: ['<version-id>'],
      value: `${packageName} routes restore <version-id> --confirm-name my-app`,
    },
  ],
  consequence: 'destructive',
} as const;

export const discardSubcommand = {
  name: 'discard-staging',
  aliases: [],
  description: 'Discard staged routing changes',
  arguments: [],
  options: [
    projectOption,
    {
      ...confirmNameOption,
      description:
        'Approve discarding the staged changes by naming the project',
    },
    effectsDigestOption,
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
  ],
  examples: [
    {
      name: 'Discard staged changes',
      value: `${packageName} routes discard-staging`,
    },
    {
      name: 'Discard without a prompt, once a person approves',
      value: `${packageName} routes discard-staging --confirm-name my-app`,
    },
  ],
  consequence: 'destructive',
} as const;

export const deleteSubcommand = {
  name: 'remove',
  aliases: ['rm', 'delete'],
  description: 'Remove one or more routing rules',
  arguments: [
    {
      name: 'name-or-id',
      required: true,
      multiple: true,
    },
  ],
  options: [
    projectOption,
    {
      ...confirmNameOption,
      type: [String],
      description:
        'Approve the removal by naming each route ID. Repeat it once for each',
    },
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
  ],
  examples: [
    {
      name: 'Remove a route by name',
      value: `${packageName} routes remove "Old Redirect"`,
    },
    {
      name: 'Remove a route by ID',
      value: `${packageName} routes remove abc123`,
    },
    {
      name: 'Remove multiple routes',
      value: `${packageName} routes remove "Route A" "Route B"`,
    },
    {
      name: 'Remove without a prompt, once a person approves',
      value: `${packageName} routes remove "Old Route" --confirm-name abc123`,
    },
  ],
  consequence: 'destructive',
} as const;

export const enableSubcommand = {
  name: 'enable',
  aliases: [],
  description: 'Enable a disabled routing rule',
  arguments: [
    {
      name: 'name-or-id',
      required: true,
    },
  ],
  options: [projectOption],
  examples: [
    {
      name: 'Enable a route by name',
      value: `${packageName} routes enable "API Proxy"`,
    },
    {
      name: 'Enable a route by ID',
      value: `${packageName} routes enable abc123`,
    },
  ],
} as const;

export const disableSubcommand = {
  name: 'disable',
  aliases: [],
  description: 'Disable a routing rule without deleting it',
  arguments: [
    {
      name: 'name-or-id',
      required: true,
    },
  ],
  options: [projectOption],
  examples: [
    {
      name: 'Disable a route by name',
      value: `${packageName} routes disable "API Proxy"`,
    },
    {
      name: 'Disable a route by ID',
      value: `${packageName} routes disable abc123`,
    },
  ],
} as const;

export const reorderSubcommand = {
  name: 'move',
  aliases: ['reorder'],
  description: 'Move a routing rule to a different position',
  arguments: [
    {
      name: 'name-or-id',
      required: true,
    },
  ],
  options: [
    projectOption,
    {
      name: 'position',
      description:
        'Target position: start, end, a number (1-based), before:<id>, after:<id>',
      shorthand: null,
      type: String,
      argument: 'POSITION',
      deprecated: false,
    },
    {
      name: 'first',
      description: 'Move to the first position (highest priority)',
      shorthand: null,
      type: Boolean,
      deprecated: false,
    },
    {
      name: 'last',
      description: 'Move to the last position (lowest priority)',
      shorthand: null,
      type: Boolean,
      deprecated: false,
    },
    {
      ...confirmNameOption,
      description: 'Approve the move by naming the route ID',
    },
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
  ],
  examples: [
    {
      name: 'Move to first position',
      value: `${packageName} routes move "Catch All" --first`,
    },
    {
      name: 'Move to last position',
      value: `${packageName} routes move "Catch All" --last`,
    },
    {
      name: 'Move to a specific position',
      value: `${packageName} routes move "API Proxy" --position 3`,
    },
    {
      name: 'Move after another route',
      value: `${packageName} routes move "API Proxy" --position after:route-id-123`,
    },
    {
      name: 'Interactive move (prompts for position)',
      value: `${packageName} routes move "API Proxy"`,
    },
    {
      name: 'Move without a prompt, once a person approves',
      value: `${packageName} routes move "API Proxy" --first --confirm-name abc123`,
    },
  ],
  consequence: 'destructive',
} as const;

export const editSubcommand = {
  name: 'update',
  aliases: ['edit'],
  description: 'Update an existing routing rule',
  arguments: [
    {
      name: 'name-or-id',
      required: true,
    },
  ],
  options: [
    projectOption,
    // Metadata
    {
      name: 'name',
      description: 'Change route name',
      shorthand: null,
      type: String,
      argument: 'NAME',
      deprecated: false,
    },
    {
      name: 'description',
      description: 'Change description (use "" to clear)',
      shorthand: null,
      type: String,
      argument: 'TEXT',
      deprecated: false,
    },
    // Path & Matching
    {
      name: 'src',
      description: 'Change source path pattern',
      shorthand: null,
      type: String,
      argument: 'PATTERN',
      deprecated: false,
    },
    {
      name: 'src-syntax',
      description: 'Change path syntax: regex, path-to-regexp, equals',
      shorthand: null,
      type: String,
      argument: 'TYPE',
      deprecated: false,
    },
    // Primary action
    {
      name: 'action',
      description:
        'Set action type: rewrite, redirect, or set-status (required when switching types)',
      shorthand: null,
      type: String,
      argument: 'TYPE',
      deprecated: false,
    },
    {
      name: 'dest',
      description: 'Set destination URL',
      shorthand: null,
      type: String,
      argument: 'URL',
      deprecated: false,
    },
    {
      name: 'status',
      description: 'Set status code',
      shorthand: null,
      type: Number,
      argument: 'CODE',
      deprecated: false,
    },
    {
      name: 'no-dest',
      description: 'Remove destination',
      shorthand: null,
      type: Boolean,
      deprecated: false,
    },
    {
      name: 'no-status',
      description: 'Remove status code',
      shorthand: null,
      type: Boolean,
      deprecated: false,
    },
    // Response Headers
    {
      name: 'set-response-header',
      description: 'Set response header: key=value (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'HEADER',
      deprecated: false,
    },
    {
      name: 'append-response-header',
      description: 'Append to response header: key=value (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'HEADER',
      deprecated: false,
    },
    {
      name: 'delete-response-header',
      description: 'Delete response header: key (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'KEY',
      deprecated: false,
    },
    // Request Headers
    {
      name: 'set-request-header',
      description: 'Set request header: key=value (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'HEADER',
      deprecated: false,
    },
    {
      name: 'append-request-header',
      description: 'Append to request header: key=value (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'HEADER',
      deprecated: false,
    },
    {
      name: 'delete-request-header',
      description: 'Delete request header: key (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'KEY',
      deprecated: false,
    },
    // Request Query
    {
      name: 'set-request-query',
      description: 'Set query parameter: key=value (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'PARAM',
      deprecated: false,
    },
    {
      name: 'append-request-query',
      description: 'Append to query parameter: key=value (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'PARAM',
      deprecated: false,
    },
    {
      name: 'delete-request-query',
      description: 'Delete query parameter: key (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'KEY',
      deprecated: false,
    },
    // Conditions
    {
      name: 'has',
      description:
        'Add a has condition: type:key or type:key:value (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'CONDITION',
      deprecated: false,
    },
    {
      name: 'missing',
      description:
        'Add a "does not have" condition: type:key or type:key:value (repeatable)',
      shorthand: null,
      type: [String],
      argument: 'CONDITION',
      deprecated: false,
    },
    // Clearing
    {
      name: 'clear-conditions',
      description: 'Remove all has/does-not-have conditions',
      shorthand: null,
      type: Boolean,
      deprecated: false,
    },
    {
      name: 'clear-headers',
      description: 'Remove all response headers',
      shorthand: null,
      type: Boolean,
      deprecated: false,
    },
    {
      name: 'clear-transforms',
      description: 'Remove all transforms (request headers, request query)',
      shorthand: null,
      type: Boolean,
      deprecated: false,
    },
    {
      name: 'ai',
      description: 'Describe changes using natural language (AI-powered)',
      shorthand: null,
      type: String,
      argument: 'PROMPT',
      deprecated: false,
    },
    {
      ...yesOption,
      description: 'Skip confirmation prompts',
    },
  ],
  examples: [
    {
      name: 'Interactive mode',
      value: `${packageName} routes update "API Proxy"`,
    },
    {
      name: 'Update with AI',
      value: `${packageName} routes update "API Proxy" --ai "Add CORS headers and change status to 308"`,
    },
    {
      name: 'Change destination',
      value: `${packageName} routes update "API Proxy" --dest "https://new-api.example.com/:path*"`,
    },
    {
      name: 'Switch to redirect',
      value: `${packageName} routes update "Old Route" --action redirect --dest "/new" --status 301`,
    },
    {
      name: 'Add a response header',
      value: `${packageName} routes update "My Route" --set-response-header "Cache-Control=public, max-age=3600"`,
    },
    {
      name: 'Clear all conditions and add new ones',
      value: `${packageName} routes update "My Route" --clear-conditions --has "header:Authorization"`,
    },
  ],
} as const;

export const exportSubcommand = {
  name: 'export',
  aliases: [],
  description: 'Export routes to a vercel.json or vercel.ts file',
  arguments: [
    {
      name: 'name-or-id',
      required: false,
    },
  ],
  options: [
    projectOption,
    {
      name: 'output',
      description: 'Output file format: .json or .ts (default: .json)',
      shorthand: 'o',
      type: String,
      argument: 'json|ts',
      deprecated: false,
    },
  ],
  examples: [
    {
      name: 'Export as vercel.json format',
      value: `${packageName} routes export`,
    },
    {
      name: 'Export as vercel.ts format',
      value: `${packageName} routes export --output ts`,
    },
    {
      name: 'Export a specific route',
      value: `${packageName} routes export "API Proxy"`,
    },
    {
      name: 'Export to a file',
      value: `${packageName} routes export > routes.json`,
    },
  ],
} as const;

export const routesCommand = {
  name: 'routes',
  aliases: [],
  description:
    'Manage routing rules for a project. Routes managed at the project level apply to all deployments and environments.',
  arguments: [],
  subcommands: [
    listSubcommand,
    listVersionsSubcommand,
    inspectSubcommand,
    addSubcommand,
    editSubcommand,
    deleteSubcommand,
    enableSubcommand,
    disableSubcommand,
    reorderSubcommand,
    exportSubcommand,
    publishSubcommand,
    restoreSubcommand,
    discardSubcommand,
  ],
  options: [],
  examples: [],
} as const;
