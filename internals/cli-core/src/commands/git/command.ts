import { packageName } from '../../util/pkg-name';
import {
  confirmNameOption,
  confirmOption,
  projectOption,
  yesOption,
} from '../../util/arg-common';

export const connectSubcommand = {
  name: 'connect',
  aliases: [],
  description:
    'Connect your Vercel Project to your Git repository or provide the remote URL to your Git repository',
  arguments: [
    {
      name: 'git-url',
      required: false,
    },
  ],
  options: [projectOption, yesOption, confirmOption],
  examples: [
    {
      name: 'Connect your Vercel Project to your Git repository defined in your local `.git` config',
      value: `${packageName} git connect`,
    },
    {
      name: 'Connect your Vercel Project to a Git repository using the remote URL',
      value: `${packageName} git connect https://github.com/user/repo.git`,
    },
  ],
} as const;

export const disconnectSubcommand = {
  name: 'disconnect',
  aliases: [],
  description: 'Disconnect the Git repository from your Vercel Project',
  arguments: [],
  options: [
    projectOption,
    {
      ...confirmNameOption,
      description: 'Approve the disconnect by naming the project',
    },
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
    confirmOption,
  ],
  examples: [
    {
      name: 'Disconnect the Git repository',
      value: `${packageName} git disconnect`,
    },
    {
      name: 'Disconnect the Git repository without a prompt, once a person approves',
      value: `${packageName} git disconnect --project my-app --confirm-name my-app`,
    },
  ],
  consequence: 'destructive',
} as const;

export const gitCommand = {
  name: 'git',
  aliases: [],
  description: 'Manage your Git repository connection to the current Project',
  arguments: [],
  subcommands: [connectSubcommand, disconnectSubcommand],
  options: [],
  examples: [],
} as const;
