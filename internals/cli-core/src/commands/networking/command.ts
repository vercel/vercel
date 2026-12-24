import {
  confirmNameOption,
  jsonOption,
  projectOption,
  limitOption,
  nextCursorOption,
  yesOption,
} from '../../util/arg-common';
import { packageName } from '../../util/pkg-name';

const networkOption = {
  name: 'network',
  shorthand: null,
  type: String,
  argument: 'NETWORK',
  deprecated: false,
  description:
    'Complete dedicated Secure Compute network ID; mutually exclusive with --project',
} as const;

const targets = [projectOption, networkOption, jsonOption] as const;

const timeoutOption = {
  name: 'timeout',
  shorthand: null,
  type: String,
  argument: 'DURATION',
  deprecated: false,
  description: 'Maximum time to wait, such as 30s or 5m (default: 5m)',
} as const;

const mutationWaitOptions = [
  {
    name: 'no-wait',
    shorthand: null,
    type: Boolean,
    deprecated: false,
    description: 'Return once the API accepts the change',
  },
  timeoutOption,
] as const;

const inspectWaitOptions = [
  {
    name: 'wait',
    shorthand: null,
    type: Boolean,
    deprecated: false,
    description: 'Wait until the endpoint is available',
  },
  {
    ...timeoutOption,
    description: `${timeoutOption.description}; requires --wait`,
  },
] as const;

const approvalOptions = [
  {
    ...confirmNameOption,
    description: 'Approve the change by naming the full endpoint ID',
  },
  {
    ...yesOption,
    description:
      "Deprecated: use --confirm-name. Agents can't approve with --yes",
  },
] as const;

const noPrivateDnsOption = {
  name: 'no-private-dns',
  shorthand: null,
  type: Boolean,
  deprecated: false,
  description: 'Disable private DNS explicitly',
} as const;

const privateDnsOption = {
  name: 'private-dns',
  shorthand: null,
  type: Boolean,
  deprecated: false,
  description:
    'Enable private DNS; use --no-private-dns to disable it on update',
} as const;

const endpointArgument = [
  { name: 'endpoint', required: true, description: 'Full, exact endpoint ID' },
] as const;

export const contextSubcommand = {
  name: 'context',
  aliases: [],
  summary: 'Show PrivateLink prerequisites',
  description:
    'Show PrivateLink prerequisites and the receiving AWS account for one project or network',
  arguments: [],
  options: targets,
  examples: [
    {
      name: 'Show the receiving AWS account for a project',
      value: `${packageName} networking privatelink context --project acme-web`,
    },
  ],
} as const;

export const listSubcommand = {
  name: 'list',
  aliases: ['ls'],
  summary: 'List PrivateLink endpoints',
  description:
    'List PrivateLink endpoints, newest first (CLI pages over the complete API response)',
  arguments: [],
  options: [...targets, limitOption, nextCursorOption],
  examples: [
    {
      name: 'List project endpoints as JSON',
      value: `${packageName} networking privatelink list --project acme-web --json`,
    },
  ],
} as const;

export const inspectSubcommand = {
  name: 'inspect',
  aliases: [],
  summary: 'Inspect an endpoint',
  description: 'Inspect an endpoint or wait for its actual availability',
  arguments: endpointArgument,
  options: [...targets, ...inspectWaitOptions],
  examples: [
    {
      name: 'Wait until an endpoint is available',
      value: `${packageName} networking privatelink inspect ple_123 --project acme-web --wait`,
    },
  ],
} as const;

export const createSubcommand = {
  name: 'create',
  aliases: [],
  summary: 'Create an interface endpoint',
  description:
    'Create an interface PrivateLink endpoint; AWS approval and DNS verification remain customer-managed',
  descriptionTone: 'normal',
  arguments: [
    {
      name: 'name',
      required: false,
      description:
        'Endpoint name (1–255 characters); prompted interactively when omitted',
    },
  ],
  options: [
    ...targets,
    ...mutationWaitOptions,
    privateDnsOption,
    {
      name: 'aws-service-name',
      shorthand: null,
      type: String,
      argument: 'AWS_SERVICE_NAME',
      deprecated: false,
      description:
        'AWS endpoint service name, including AWS-owned Interface services',
    },
    {
      name: 'region',
      shorthand: null,
      type: String,
      argument: 'REGION',
      deprecated: false,
      description:
        'Required Vercel region for project endpoints; forbidden with --network',
    },
  ],
  examples: [
    {
      name: 'Create a project endpoint and wait until it is available',
      value: `${packageName} networking privatelink create payments --project acme-web --region iad1 --aws-service-name com.amazonaws.us-east-1.s3`,
    },
  ],
} as const;

export const updateSubcommand = {
  name: 'update',
  aliases: [],
  summary: 'Rename an endpoint or change private DNS',
  description:
    'Update an interface endpoint name or private DNS; all other fields are immutable',
  arguments: endpointArgument,
  options: [
    ...targets,
    ...approvalOptions,
    privateDnsOption,
    noPrivateDnsOption,
    {
      name: 'name',
      shorthand: null,
      type: String,
      argument: 'NAME',
      deprecated: false,
      description: 'New endpoint name (1–255 characters)',
    },
  ],
  examples: [
    {
      name: 'Rename an endpoint',
      value: `${packageName} networking privatelink update ple_123 --project acme-web --name payments-api`,
    },
    {
      name: 'Turn on private DNS, once a person approves',
      value: `${packageName} networking privatelink update ple_123 --project acme-web --private-dns --confirm-name ple_123`,
    },
  ],
  consequence: 'destructive',
} as const;

export const deleteSubcommand = {
  name: 'delete',
  aliases: ['rm', 'del'],
  summary: 'Delete an endpoint',
  description:
    'Delete an interface endpoint and its connectivity; AWS service data is preserved',
  descriptionTone: 'normal',
  arguments: endpointArgument,
  options: [...targets, ...mutationWaitOptions, ...approvalOptions],
  examples: [
    {
      name: 'Delete an endpoint, once a person approves',
      value: `${packageName} networking privatelink delete ple_123 --project acme-web --confirm-name ple_123`,
    },
  ],
  consequence: 'destructive',
} as const;

export const privateLinkCommand = {
  name: 'privatelink',
  aliases: [],
  summary: 'Manage AWS PrivateLink endpoints',
  description:
    'Manage interface endpoints for project Advanced Networking or dedicated Secure Compute networks',
  arguments: [],
  options: [jsonOption],
  subcommands: [
    contextSubcommand,
    listSubcommand,
    inspectSubcommand,
    createSubcommand,
    updateSubcommand,
    deleteSubcommand,
  ],
  examples: [],
  helpSections: [
    {
      title: 'Notes',
      body: [
        'Use --project to select a project directly, --network for a dedicated network, or omit both to use linked project context. Existing networking configuration and permissions are required.',
        'Create waits until the endpoint is available or awaits AWS service-owner acceptance, and delete waits until its Vercel record is removed. Both poll every 5 seconds for up to --timeout (default: 5m), and --no-wait returns once the API accepts the change. Removing the Vercel record does not confirm AWS cleanup.',
        'Private DNS changes and deletion are approved with --confirm-name <ENDPOINT>. Renames need no approval.',
        'The API returns a complete unpaginated collection. --limit and --next select CLI presentation pages.',
      ],
    },
  ],
  documentation: {
    label: 'Learn more',
    url: 'https://vercel.com/docs/cli/networking#privatelink',
  },
} as const;

export const networkingCommand = {
  name: 'networking',
  aliases: [],
  description: 'Manage networking',
  arguments: [],
  options: [jsonOption],
  subcommands: [privateLinkCommand],
  examples: [],
  documentation: {
    label: 'Learn more',
    url: 'https://vercel.com/docs/cli/networking',
  },
} as const;
