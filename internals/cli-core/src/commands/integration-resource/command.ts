import {
  confirmNameOption,
  effectsDigestOption,
  formatOption,
  jsonOption,
  projectOption,
  yesOption,
} from '../../util/arg-common';
import { packageName } from '../../util/pkg-name';

export const removeSubcommand = {
  name: 'delete',
  aliases: ['rm', 'del', 'remove'],
  description: 'Delete an integration resource',
  arguments: [
    {
      name: 'resource',
      required: true,
    },
  ],
  options: [
    {
      name: 'disconnect-all',
      description:
        'Disconnects all projects from the specified resource before deletion',
      shorthand: null,
      deprecatedShorthand: 'a',
      type: Boolean,
      deprecated: false,
    },
    {
      ...confirmNameOption,
      description: 'Approve the deletion by naming the resource',
    },
    {
      ...effectsDigestOption,
      description:
        'With --disconnect-all, the effects digest from the preview. Agents must pass it; nothing changes if the connected projects changed since',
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
      name: 'Delete a resource',
      placeholders: ['<resource>'],
      value: `${packageName} integration resource delete <resource>`,
    },
    {
      name: 'Disconnect all projects from a resource, then delete it',
      placeholders: ['<resource>'],
      value: `${packageName} integration resource delete <resource> --disconnect-all`,
    },
    {
      name: 'Delete a resource without a prompt, once a person approves',
      value: `${packageName} integration resource delete my-acme-resource --confirm-name my-acme-resource --scope my-team`,
    },
    {
      name: 'Output as JSON',
      value: `${packageName} integration resource delete my-acme-resource --json --confirm-name my-acme-resource --scope my-team`,
    },
  ],
  consequence: 'severe',
} as const;

export const disconnectSubcommand = {
  name: 'disconnect',
  aliases: [],
  description:
    'Disconnect a marketplace resource from a project without deleting the resource',
  arguments: [
    {
      name: 'resource',
      required: true,
    },
    {
      name: 'project',
      required: false,
    },
  ],
  options: [
    {
      name: 'all',
      description: 'Disconnects all projects from the specified resource',
      // Disconnecting every project takes `--all` spelled out. The old `-a`
      // still works, hidden, until the next major.
      shorthand: null,
      deprecatedShorthand: 'a',
      type: Boolean,
      deprecated: false,
    },
    {
      ...confirmNameOption,
      description: 'Approve the disconnect by naming the resource',
    },
    {
      ...effectsDigestOption,
      description:
        'With --all, the effects digest from the preview. Agents must pass it; nothing changes if the connected projects changed since',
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
      name: 'Disconnect a resource from the current project',
      placeholders: ['<resource>'],
      value: `${packageName} integration resource disconnect <resource>`,
    },
    {
      name: 'Disconnect all projects from a resource',
      placeholders: ['<resource>'],
      value: `${packageName} integration resource disconnect <resource> --all`,
    },
    {
      name: 'Disconnect a resource from a specified project',
      placeholders: ['<resource>', '<project>'],
      value: `${packageName} integration resource disconnect <resource> <project>`,
    },
    {
      name: 'Disconnect without a prompt, once a person approves',
      value: `${packageName} integration resource disconnect my-acme-resource my-app --confirm-name my-acme-resource`,
    },
    {
      name: 'Output as JSON',
      value: `${packageName} integration resource disconnect my-acme-resource my-app --json --confirm-name my-acme-resource`,
    },
  ],
  consequence: 'destructive',
} as const;

export const connectSubcommand = {
  name: 'connect',
  aliases: [],
  description: 'Connect a marketplace resource to a project',
  arguments: [
    {
      name: 'resource',
      required: true,
    },
    {
      name: 'project',
      required: false,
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
        'Environment to connect (can be repeated; accepts production, preview, development, or a Custom Environment slug or ID) (default: all system Environments).',
    },
    {
      name: 'prefix',
      shorthand: null,
      type: String,
      argument: 'PREFIX',
      deprecated: false,
      description:
        'Prefix for environment variable names (e.g., --prefix NEON2 creates NEON2_DATABASE_URL instead of DATABASE_URL)',
    },
    {
      ...yesOption,
      description:
        'Skip the confirmation prompt when connecting a resource (required without a terminal)',
    },
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Connect a resource to the current project',
      placeholders: ['<resource>'],
      value: `${packageName} integration resource connect <resource>`,
    },
    {
      name: 'Connect a resource to a specified project',
      placeholders: ['<resource>', '<project>'],
      value: `${packageName} integration resource connect <resource> <project>`,
    },
    {
      name: 'Connect only to specific environments',
      value: [
        `${packageName} integration resource connect my-acme-resource -e production`,
        `${packageName} integration resource connect my-acme-resource -e production -e preview`,
        `${packageName} integration resource connect my-acme-resource -e qa`,
        `${packageName} integration resource connect my-acme-resource -e env_qa123`,
      ],
    },
    {
      name: 'Connect with a prefix for environment variable names',
      value: `${packageName} integration resource connect my-acme-resource --prefix NEON2`,
    },
    {
      name: 'Output as JSON',
      value: `${packageName} integration resource connect my-acme-resource --json --yes`,
    },
  ],
} as const;

export const createThresholdSubcommand = {
  name: 'create-threshold',
  aliases: [],
  description:
    'Creates a threshold for a resource (or installation, if the integration uses installation-level thresholds)',
  arguments: [
    {
      name: 'resource',
      required: true,
    },
    {
      name: 'minimum',
      required: true,
    },
    {
      name: 'spend',
      required: true,
    },
    {
      name: 'limit',
      required: true,
    },
  ],
  options: [
    {
      ...yesOption,
      description: 'Skip the confirmation prompt when creating a threshold',
    },
  ],
  examples: [
    {
      name: 'Create a resource threshold',
      placeholders: ['<resource>', '<minimum>', '<spend>', '<limit>'],
      value: `${packageName} integration resource create-threshold <resource> <minimum> <spend> <limit>`,
    },
    {
      name: 'Create a resource threshold without confirmation',
      placeholders: ['<resource>', '<minimum>', '<spend>', '<limit>'],
      value: `${packageName} integration resource create-threshold <resource> <minimum> <spend> <limit> --yes`,
    },
  ],
} as const;

export const claimSubcommand = {
  name: 'claim',
  aliases: [],
  description:
    'Claim a sandbox marketplace resource (e.g. Stripe, Shopify) by opening the provider claim URL in your browser',
  arguments: [
    {
      name: 'resource',
      required: false,
    },
  ],
  options: [
    {
      ...yesOption,
      description:
        'Skip the confirmation prompt when claiming a single sandbox resource',
    },
    {
      name: 'no-wait',
      description:
        'Print the claim URL and exit without polling for completion',
      shorthand: null,
      type: Boolean,
      deprecated: false,
    },
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Claim a sandbox resource by name',
      placeholders: ['<resource>'],
      value: `${packageName} integration resource claim <resource>`,
    },
    {
      name: 'Pick a sandbox resource interactively (current team)',
      value: `${packageName} integration resource claim`,
    },
    {
      name: 'Print the claim URL as JSON without waiting',
      value: `${packageName} integration resource claim my-stripe --json --no-wait`,
    },
  ],
} as const;

export const inspectSubcommand = {
  name: 'inspect',
  aliases: ['status'],
  description:
    'Show live details and status for a marketplace integration resource, fetched fresh from the provider',
  arguments: [
    {
      name: 'resource',
      required: true,
    },
  ],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Show live details and status for a resource',
      placeholders: ['<resource>'],
      value: `${packageName} integration resource inspect <resource>`,
    },
    {
      name: 'Output as JSON',
      value: `${packageName} integration resource inspect my-acme-resource --json`,
    },
  ],
} as const;

export const tokenSubcommand = {
  name: 'token',
  aliases: [],
  summary:
    'Get a short-lived access token for a marketplace resource, as yourself or as a project',
  description:
    'Get a short-lived access token for a marketplace resource, as yourself or as a project.\nThis command is currently in beta.',
  arguments: [
    {
      name: 'resource',
      required: true,
    },
  ],
  options: [
    {
      name: 'role',
      shorthand: null,
      type: String,
      argument: 'ROLE',
      deprecated: false,
      description:
        "One of the roles the resource defines (default: the resource's default role)",
    },
    {
      ...projectOption,
      description:
        "Mint as this project's Development environment instead of as yourself. The resource must be connected to it (default: mint as yourself)",
    },
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Get a token for a resource as yourself',
      placeholders: ['<resource>'],
      value: `${packageName} integration resource token <resource>`,
    },
    {
      name: 'Get a token with a specific role',
      placeholders: ['<resource>'],
      value: `${packageName} integration resource token <resource> --role readonly`,
    },
    {
      name: "Get the token a project's Development environment receives",
      placeholders: ['<resource>', '<project>'],
      value: `${packageName} integration resource token <resource> --project <project>`,
    },
    {
      name: 'Output the token and its expiry as JSON',
      value: `${packageName} integration resource token my-neon-db --json`,
    },
  ],
} as const;

export const secretsRotateSubcommand = {
  name: 'rotate',
  aliases: [],
  description:
    "Rotate a marketplace resource's secrets, and optionally change the credential types it accepts",
  arguments: [
    {
      name: 'resource',
      required: true,
    },
  ],
  options: [
    {
      name: 'credential-types',
      shorthand: null,
      type: [String],
      argument: 'TYPE',
      deprecated: false,
      description:
        'Change the credential types the resource accepts: static (long-lived secrets), oidc (OIDC tokens), or both. Repeatable, or separate with a comma. Only changes its integration offers',
    },
    {
      name: 'delay-old-secrets-expiration',
      shorthand: null,
      type: String,
      argument: 'DURATION',
      deprecated: false,
      description:
        'How long the old secrets keep working after the new ones are issued, in whole hours such as 0 or 24h (default: 1h, or less when the integration allows less)',
    },
    {
      name: 'message',
      shorthand: null,
      type: String,
      argument: 'TEXT',
      deprecated: false,
      description: 'Why the secrets are rotated, sent to the provider',
    },
    {
      ...confirmNameOption,
      description: 'Approve the rotation by naming the resource',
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
      name: "Rotate a resource's secrets",
      placeholders: ['<resource>'],
      value: `${packageName} integration resource secrets rotate <resource>`,
    },
    {
      name: 'Change a resource to accept only OIDC tokens',
      value: `${packageName} integration resource secrets rotate my-acme-resource --credential-types oidc`,
    },
    {
      name: 'Keep the old secrets working for a day',
      value: `${packageName} integration resource secrets rotate my-acme-resource --delay-old-secrets-expiration 24h`,
    },
    {
      name: 'Rotate without a prompt, once a person approves',
      value: `${packageName} integration resource secrets rotate my-acme-resource --confirm-name my-acme-resource`,
    },
  ],
  consequence: 'destructive',
} as const;

export const secretsSubcommand = {
  name: 'secrets',
  aliases: [],
  description: "Manage a marketplace resource's secrets",
  arguments: [],
  subcommands: [secretsRotateSubcommand],
  options: [],
  examples: [],
} as const;

export const integrationResourceCommand = {
  name: 'integration-resource',
  aliases: ['ir'],
  summary: 'Manage integration resources',
  description:
    'Manage marketplace integration resources (alias for `vercel integration resource`)',
  options: [],
  arguments: [],
  subcommands: [
    connectSubcommand,
    createThresholdSubcommand,
    disconnectSubcommand,
    removeSubcommand,
    claimSubcommand,
    inspectSubcommand,
    tokenSubcommand,
    secretsSubcommand,
  ],
  examples: [],
} as const;
