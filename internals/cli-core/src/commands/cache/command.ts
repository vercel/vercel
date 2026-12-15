import { packageName } from '../../util/pkg-name';
import {
  confirmNameOption,
  effectsDigestOption,
  projectOption,
  yesOption,
} from '../../util/arg-common';

export const purgeSubcommand = {
  name: 'purge',
  aliases: [],
  description: 'Purge the CDN cache and Data cache for the selected project',
  arguments: [],
  options: [
    {
      ...confirmNameOption,
      description: 'Approve the purge by naming the project',
    },
    effectsDigestOption,
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
    projectOption,
    {
      name: 'type',
      description:
        'Select the cache to purge: cdn, data, or all (default: all)',
      shorthand: null,
      type: String,
      argument: 'TYPE',
      deprecated: false,
    },
  ],
  examples: [
    {
      name: 'Purge all caches for the current project',
      value: `${packageName} cache purge`,
    },
    {
      name: 'Purge only the CDN cache',
      value: `${packageName} cache purge --type cdn`,
    },
    {
      name: 'Purge only the data cache',
      value: `${packageName} cache purge --type data`,
    },
    {
      name: 'Purge all caches without a prompt, once a person approves',
      value: `${packageName} cache purge --confirm-name my-app`,
    },
  ],
  consequence: 'destructive',
} as const;

export const invalidateSubcommand = {
  name: 'invalidate',
  aliases: [],
  description:
    'Mark cached content matching a tag or source image as stale for background revalidation',
  arguments: [],
  options: [
    {
      ...yesOption,
      description: 'Deprecated: has no effect',
    },
    projectOption,
    {
      name: 'tag',
      description: 'Tags to invalidate (comma-separated)',
      shorthand: null,
      type: String,
      argument: 'TAGS',
      deprecated: false,
    },
    {
      name: 'srcimg',
      description: 'Source Image to invalidate',
      shorthand: null,
      type: String,
      argument: 'SRCIMG',
      deprecated: false,
    },
  ],
  examples: [
    {
      name: 'Invalidate all cached content associated with a tag',
      value: `${packageName} cache invalidate --tag foo`,
    },
    {
      name: 'Invalidate all cached content associated with any one of multiple tags',
      value: `${packageName} cache invalidate --tag foo,bar,baz`,
    },
    {
      name: 'Invalidate all cached content associated with a source image',
      value: `${packageName} cache invalidate --srcimg /api/avatar/1`,
    },
  ],
} as const;

export const dangerouslyDeleteSubcommand = {
  name: 'dangerously-delete',
  aliases: [],
  description:
    'Delete cached content matching a tag or source image; cache misses block on revalidation',
  arguments: [],
  options: [
    {
      ...confirmNameOption,
      description: 'Approve the delete by naming the project',
    },
    effectsDigestOption,
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
    projectOption,
    {
      name: 'tag',
      description: 'Tags to delete (comma-separated)',
      shorthand: null,
      type: String,
      argument: 'TAGS',
      deprecated: false,
    },
    {
      name: 'srcimg',
      description: 'Source Image to delete',
      shorthand: null,
      type: String,
      argument: 'SRCIMG',
      deprecated: false,
    },
    {
      name: 'revalidation-deadline-seconds',
      description:
        'Delay deletion for this many seconds; content accessed before the deadline is revalidated',
      shorthand: null,
      type: Number,
      argument: 'REVALIDATION-DEADLINE-SECONDS',
      deprecated: false,
    },
  ],
  examples: [
    {
      name: 'Dangerously delete all cached content associated with a tag',
      value: `${packageName} cache dangerously-delete --tag foo`,
    },
    {
      name: 'Dangerously delete all cached content associated with a tag if not accessed in the next hour',
      value: `${packageName} cache dangerously-delete --tag foo --revalidation-deadline-seconds 3600`,
    },
    {
      name: 'Dangerously delete all cached content associated with a source image',
      value: `${packageName} cache dangerously-delete --srcimg /api/avatar/1`,
    },
    {
      name: 'Dangerously delete all cached content associated with a source image if not accessed in the next hour',
      value: `${packageName} cache dangerously-delete --srcimg /api/avatar/1 --revalidation-deadline-seconds 3600`,
    },
    {
      name: 'Dangerously delete content for a tag without a prompt, once a person approves',
      value: `${packageName} cache dangerously-delete --tag foo --confirm-name my-app`,
    },
  ],
  // The registry puts `dangerously-` verbs in the severe tier. People still
  // answer the same y/N question as before (`legacy.question`).
  consequence: 'severe',
} as const;

export const cacheCommand = {
  name: 'cache',
  aliases: [],
  description: 'Manage cache for a Project',
  arguments: [],
  subcommands: [
    purgeSubcommand,
    invalidateSubcommand,
    dangerouslyDeleteSubcommand,
  ],
  options: [],
  examples: [],
} as const;
