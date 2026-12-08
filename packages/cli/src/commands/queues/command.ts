import {
  environmentOption,
  gitBranchOption,
  jsonOption,
  limitOption,
} from '../../util/arg-common';
import { packageName } from '../../util/pkg-name';

const queueEnvironmentOption = {
  ...environmentOption,
  description:
    'Use the topics of an environment: production or a custom environment (default: production)',
} as const;

const queueGitBranchOption = {
  ...gitBranchOption,
  description:
    "Use the topics of a Git branch's deployments in the linked repository",
} as const;

const pinnedDeploymentOption = {
  name: 'pinned-deployment',
  shorthand: null,
  type: String,
  argument: 'DEPLOYMENT',
  deprecated: false,
  description:
    'Use the topics of one deployment and its pinned queues, by ID or URL',
} as const;

const queueLimitOption = {
  ...limitOption,
  description: 'Number of topics to show (default: 100, max: 1000)',
} as const;

export const listSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description: 'List the queue topics of a project',
  arguments: [],
  options: [
    queueEnvironmentOption,
    queueGitBranchOption,
    pinnedDeploymentOption,
    queueLimitOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'List the topics in production',
      value: `${packageName} queues list`,
    },
    {
      name: 'List the topics of a custom environment',
      value: `${packageName} queues list --environment staging`,
    },
    {
      name: 'List the topics of a Git branch',
      value: `${packageName} queues list --git-branch feature`,
    },
    {
      name: "List a deployment's topics and pinned queues",
      placeholders: ['<DEPLOYMENT>'],
      value: `${packageName} queues list --pinned-deployment <DEPLOYMENT>`,
    },
    {
      name: 'List topics as JSON',
      value: `${packageName} queues list --json`,
    },
  ],
} as const;

export const queuesCommand = {
  name: 'queues',
  aliases: [],
  description: 'Inspect Vercel Queues topics for the current project',
  arguments: [],
  subcommands: [listSubcommand],
  options: [],
  examples: [],
} as const;
