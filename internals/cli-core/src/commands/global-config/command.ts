import { packageName } from '../../util/pkg-name';
import {
  confirmNameOption,
  effectsDigestOption,
  formatOption,
  jsonOption,
  yesOption,
} from '../../util/arg-common';

export const listSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description: 'List Global Config stores for the current team',
  default: true,
  arguments: [],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'List Global Configs as JSON',
      value: `${packageName} global-config list --json`,
    },
  ],
} as const;

export const addSubcommand = {
  name: 'create',
  aliases: ['add'],
  description: 'Create a Global Config store',
  arguments: [
    {
      name: 'slug',
      required: true,
    },
  ],
  options: [
    formatOption,
    jsonOption,
    {
      name: 'items',
      shorthand: null,
      type: String,
      argument: 'JSON',
      deprecated: false,
      description:
        'Optional JSON object of initial items `{ "key": <value>, ... }`',
    },
  ],
  examples: [
    {
      name: 'Create a store with slug `flags`',
      value: `${packageName} global-config create flags`,
    },
  ],
} as const;

export const getSubcommand = {
  name: 'inspect',
  aliases: ['get'],
  description: 'Show metadata for a Global Config (id `ecfg_…` or slug)',
  arguments: [
    {
      name: 'id-or-slug',
      required: true,
    },
  ],
  options: [formatOption, jsonOption],
  examples: [],
} as const;

export const updateSubcommand = {
  name: 'update',
  aliases: [],
  description:
    'Rename a Global Config (`--slug`) and/or patch items (`--patch` JSON)',
  arguments: [
    {
      name: 'id-or-slug',
      required: true,
    },
  ],
  options: [
    formatOption,
    jsonOption,
    {
      name: 'slug',
      shorthand: null,
      type: String,
      argument: 'SLUG',
      deprecated: false,
      description: 'New slug for the Global Config',
    },
    {
      name: 'patch',
      shorthand: null,
      type: String,
      argument: 'JSON',
      deprecated: false,
      description:
        'JSON for `PATCH /v1/global-config/:id/items`: `{"items":[...]}` or a bare array. Each item needs `operation` (create | update | upsert | delete), `key`, and usually `value` (see REST API: update-edge-config-items-in-batch)',
    },
  ],
  examples: [],
} as const;

export const removeSubcommand = {
  name: 'delete',
  aliases: ['rm', 'del', 'remove'],
  description: 'Delete a Global Config store',
  arguments: [
    {
      name: 'id-or-slug',
      required: true,
    },
  ],
  options: [
    {
      ...confirmNameOption,
      description:
        'Approve the deletion by naming the Global Config slug (its ID when the slug has other characters)',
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
      name: 'Delete a Global Config',
      value: `${packageName} global-config delete my-store`,
    },
    {
      name: 'Delete a Global Config without a prompt, once a person approves',
      value: `${packageName} global-config delete my-store --confirm-name my-store --scope my-team`,
    },
  ],
  consequence: 'severe',
} as const;

export const itemsSubcommand = {
  name: 'items',
  aliases: [],
  description: 'List items in a Global Config, or show one item with `--key`',
  arguments: [
    {
      name: 'id-or-slug',
      required: true,
    },
  ],
  options: [
    formatOption,
    jsonOption,
    {
      name: 'key',
      shorthand: null,
      deprecatedShorthand: 'k',
      type: String,
      argument: 'KEY',
      deprecated: false,
      description: 'When set, show a single item by key',
    },
  ],
  examples: [],
} as const;

export const tokensSubcommand = {
  name: 'tokens',
  aliases: [],
  description:
    'List, create (`--add`), or revoke (`--remove`) read tokens for a Global Config',
  arguments: [
    {
      name: 'id-or-slug',
      required: true,
    },
  ],
  options: [
    formatOption,
    jsonOption,
    {
      ...confirmNameOption,
      type: [String],
      description:
        'Approve `--remove` by naming each token ID (the Global Config slug when a token is given by value)',
    },
    effectsDigestOption,
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
    {
      name: 'add',
      shorthand: null,
      type: String,
      argument: 'LABEL',
      deprecated: false,
      description: 'Create a token with this label (1–52 characters)',
    },
    {
      name: 'remove',
      shorthand: null,
      type: [String],
      argument: 'ID_OR_TOKEN',
      deprecated: false,
      description:
        'Revoke one or more tokens by id or plaintext token (repeatable). Needs `--confirm-name` in non-interactive mode',
    },
  ],
  examples: [
    {
      name: 'Revoke a token, once a person approves',
      value: `${packageName} global-config tokens my-store --remove tok_123 --confirm-name tok_123`,
    },
  ],
  consequence: 'destructive',
} as const;

export const backupsSubcommand = {
  name: 'backups',
  aliases: [],
  description: 'List, inspect, or restore Global Config backups',
  arguments: [
    {
      name: 'id-or-slug',
      required: true,
    },
  ],
  options: [
    formatOption,
    jsonOption,
    {
      ...confirmNameOption,
      description:
        'Approve `--restore` by naming the Global Config slug (or its ID when the slug is not one plain word)',
    },
    effectsDigestOption,
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
    {
      name: 'backup-version',
      shorthand: null,
      type: String,
      argument: 'VERSION',
      deprecated: false,
      description: 'Show a single backup by version ID',
    },
    {
      name: 'restore',
      shorthand: null,
      type: String,
      argument: 'VERSION_ID',
      deprecated: false,
      description:
        'Restore items from the backup version id. Needs `--confirm-name` in non-interactive mode because it replaces live Global Config items',
    },
    {
      name: 'limit',
      shorthand: 'n',
      type: Number,
      argument: 'NUMBER',
      deprecated: false,
      description: 'Maximum number of backups to list (0-50)',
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
  ],
  examples: [
    {
      name: 'List backups for a Global Config',
      value: `${packageName} global-config backups my-store`,
    },
    {
      name: 'Inspect a backup as JSON',
      placeholders: ['<version-id>'],
      value: `${packageName} global-config backups my-store --backup-version <version-id> --json`,
    },
    {
      name: 'Restore a backup, once a person approves',
      placeholders: ['<version-id>'],
      value: `${packageName} global-config backups my-store --restore <version-id> --confirm-name my-store`,
    },
  ],
  consequence: 'destructive',
} as const;

export const prepareSubcommand = {
  name: 'prepare',
  aliases: [],
  hidden: true,
  description:
    'Write snapshots of the Global Configs connected through environment variables for the build',
  arguments: [],
  options: [
    {
      name: 'output',
      shorthand: 'o',
      type: String,
      deprecated: false,
      argument: 'PATH',
      description:
        'Directory to write the snapshots to (default: .vercel/output/snapshots/global-config)',
    },
    jsonOption,
  ],
  examples: [
    {
      name: 'Write snapshots of the connected Global Configs',
      value: `${packageName} global-config prepare`,
    },
    {
      name: 'Write snapshots to a custom directory',
      value: `${packageName} global-config prepare --output ./snapshots`,
    },
  ],
} as const;

export const globalConfigCommand = {
  name: 'global-config',
  aliases: ['edge-config'],
  description: 'Manage Global Config stores (dashboard API parity)',
  arguments: [],
  subcommands: [
    listSubcommand,
    addSubcommand,
    getSubcommand,
    updateSubcommand,
    removeSubcommand,
    itemsSubcommand,
    tokensSubcommand,
    backupsSubcommand,
    prepareSubcommand,
  ],
  options: [],
  examples: [
    {
      name: 'List stores',
      value: `${packageName} global-config list`,
    },
  ],
} as const;
