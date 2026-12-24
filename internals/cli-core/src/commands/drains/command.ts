import {
  allOption,
  confirmNameOption,
  environmentOption,
  jsonOption,
  limitOption,
  nextCursorOption,
  projectOption,
  yesOption,
} from '../../util/arg-common';
import { packageName } from '../../util/pkg-name';

const drainArgument = { name: 'drain', required: true } as const;

const nameOption = {
  name: 'name',
  shorthand: null,
  type: String,
  argument: 'NAME',
  deprecated: false,
  description: 'Name of the drain',
} as const;

const urlOption = {
  name: 'url',
  shorthand: null,
  type: String,
  argument: 'URL',
  deprecated: false,
  description:
    'Where to send the data: an http or https URL, or s3://bucket/prefix for Amazon S3',
} as const;

const showFullUrlOption = {
  name: 'show-full-url',
  shorthand: null,
  type: Boolean,
  deprecated: false,
  description:
    'Show the full URL of an HTTP endpoint, which can hold credentials (default: host only)',
} as const;

const typeOption = {
  name: 'type',
  shorthand: null,
  type: String,
  argument: 'TYPE',
  deprecated: false,
  description:
    'Data to send: logs, traces, analytics, speed-insights, connect, or audit-logs (required)',
} as const;

const encodingOption = {
  name: 'encoding',
  shorthand: null,
  type: String,
  argument: 'ENCODING',
  deprecated: false,
  description:
    'Data encoding: json or ndjson; traces sent to an HTTP endpoint take json or proto (default: json)',
} as const;

const headerOption = {
  name: 'header',
  shorthand: null,
  type: [String],
  argument: 'KEY:VALUE',
  deprecated: false,
  description: 'Header sent with each request to an HTTP endpoint (repeatable)',
} as const;

const secretOption = {
  name: 'secret',
  shorthand: null,
  type: String,
  argument: 'VALUE',
  deprecated: false,
  description:
    'Secret that signs each request to an HTTP endpoint in the x-vercel-signature header; use - to read it from stdin',
} as const;

const regionOption = {
  name: 'region',
  shorthand: null,
  type: String,
  argument: 'REGION',
  deprecated: false,
  description: 'AWS region of the S3 bucket, like us-east-1',
} as const;

const roleArnOption = {
  name: 'role-arn',
  shorthand: null,
  type: String,
  argument: 'ARN',
  deprecated: false,
  description: 'ARN of the IAM role Vercel assumes to write to the S3 bucket',
} as const;

const compressionOption = {
  name: 'compression',
  shorthand: null,
  type: String,
  argument: 'COMPRESSION',
  deprecated: false,
  description:
    'Compression of the S3 objects: gzip (adds .gz to object keys) or none',
} as const;

const encryptionOption = {
  name: 'encryption',
  shorthand: null,
  type: String,
  argument: 'ENCRYPTION',
  deprecated: false,
  description:
    'Server-side encryption of the S3 objects: AES256, aws:kms, or aws:kms:dsse',
} as const;

const kmsKeyArnOption = {
  name: 'kms-key-arn',
  shorthand: null,
  type: String,
  argument: 'ARN',
  deprecated: false,
  description: 'ARN of the KMS key for aws:kms or aws:kms:dsse encryption',
} as const;

const objectAclOption = {
  name: 'object-acl',
  shorthand: null,
  type: String,
  argument: 'ACL',
  deprecated: false,
  description:
    'Canned ACL of the S3 objects: private, bucket-owner-read, or bucket-owner-full-control',
} as const;

const projectsOption = {
  ...projectOption,
  shorthand: 'p',
  description: 'Only send data from these projects, comma-separated',
} as const;

const sourceOption = {
  name: 'source',
  shorthand: null,
  type: [String],
  argument: 'SOURCE',
  deprecated: false,
  description:
    'Log source to send for logs drains, repeatable: lambda, edge, static, external, build, firewall, or redirect (default: all)',
} as const;

const environmentsOption = {
  ...environmentOption,
  type: [String],
  description:
    'Only send data from this environment, for logs drains, repeatable: production or preview (default: all)',
} as const;

const sampleRateOption = {
  name: 'sample-rate',
  shorthand: null,
  type: Number,
  argument: 'PERCENT',
  deprecated: false,
  description:
    'Percentage of data to send, greater than 0 and at most 100 (default: 100)',
} as const;

const auditLogsHelp = {
  title: 'Audit Logs',
  placement: 'afterOptions',
  body: [
    'An audit-logs drain covers the whole team and sends every event, so it takes no --project, --source, --environment, or --sample-rate. It needs the Enterprise plan.',
  ],
} as const;

/** The docs section one subcommand links from its help and its usage errors. */
const documentation = (anchor: string) => ({
  label: 'Learn more',
  url: `https://vercel.com/docs/cli/drains#${anchor}`,
});

export const listSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description: 'List drains',
  default: true,
  arguments: [],
  options: [
    {
      ...projectOption,
      shorthand: 'p',
      description: 'Only list drains that send data from this project',
    },
    { ...limitOption, shorthand: 'n' },
    nextCursorOption,
    jsonOption,
  ],
  examples: [
    { name: 'List drains', value: `${packageName} drains list` },
    {
      name: 'List drains for a project',
      value: `${packageName} drains list --project acme-web`,
    },
    {
      name: 'List drains as JSON',
      value: `${packageName} drains list --json`,
    },
  ],
  documentation: documentation('list'),
} as const;

export const inspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description: 'Show a drain',
  arguments: [drainArgument],
  options: [showFullUrlOption, jsonOption],
  examples: [
    {
      name: 'Show a drain',
      value: `${packageName} drains inspect drn_a1b2c3d4e5f6g7h8`,
    },
    {
      name: 'Show a drain with its full endpoint URL',
      value: `${packageName} drains inspect drn_a1b2c3d4e5f6g7h8 --show-full-url`,
    },
    {
      name: 'Show a drain as JSON',
      value: `${packageName} drains inspect drn_a1b2c3d4e5f6g7h8 --json`,
    },
  ],
  documentation: documentation('inspect'),
} as const;

export const createSubcommand = {
  name: 'create',
  aliases: [],
  description: 'Create a drain',
  arguments: [],
  options: [
    { ...nameOption, description: 'Name of the drain (required)' },
    { ...urlOption, description: `${urlOption.description} (required)` },
    typeOption,
    encodingOption,
    headerOption,
    secretOption,
    {
      ...regionOption,
      description: `${regionOption.description} (required for Amazon S3)`,
    },
    {
      ...roleArnOption,
      description: `${roleArnOption.description} (required for Amazon S3)`,
    },
    {
      ...compressionOption,
      description: `${compressionOption.description} (default: gzip; none for audit-logs)`,
    },
    {
      ...encryptionOption,
      description: `${encryptionOption.description} (default: AES256)`,
    },
    {
      ...kmsKeyArnOption,
      description: `${kmsKeyArnOption.description} (default: the AWS managed aws/s3 key)`,
    },
    {
      ...objectAclOption,
      description: `${objectAclOption.description} (default: none)`,
    },
    projectsOption,
    sourceOption,
    environmentsOption,
    sampleRateOption,
    jsonOption,
  ],
  helpSections: [
    {
      title: 'Amazon S3',
      placement: 'afterOptions',
      body: [
        'An s3:// URL delivers logs, traces, analytics, Speed Insights, Connect, or audit logs to a bucket. It needs --region and --role-arn. --compression, --encryption, --kms-key-arn, and --object-acl apply to it; --header and --secret do not.',
        "Vercel writes objects as the role. Its trust policy must allow arn:aws:iam::977805900156:role/vercel-drains-s3-writer to assume it with the external ID vercel-team:<TEAM_ID>. Its permissions must allow s3:PutObject under the URL's prefix, s3:PutObjectAcl with --object-acl, and kms:GenerateDataKey on the key with --kms-key-arn. The key's policy must also allow the role.",
      ],
    },
    auditLogsHelp,
  ],
  examples: [
    {
      name: 'Send all logs to an endpoint',
      value: `${packageName} drains create --name acme-logs --type logs --url https://example.com/drain`,
    },
    {
      name: 'Send production function and edge logs from one project',
      value: `${packageName} drains create --name acme-web-logs --type logs --url https://example.com/drain --project acme-web,acme-api --environment production --source lambda --source edge`,
    },
    {
      name: 'Send 10% of traces to an OTLP endpoint with an auth header',
      placeholders: ['<TOKEN>'],
      value: `${packageName} drains create --name acme-traces --type traces --url https://example.com/v1/traces --header "Authorization: Bearer <TOKEN>" --sample-rate 10`,
    },
    {
      name: 'Sign requests with a secret read from stdin',
      value: `${packageName} drains create --name acme-logs --type logs --url https://example.com/drain --secret -`,
    },
    {
      name: 'Archive all logs in an Amazon S3 bucket',
      value: `${packageName} drains create --name acme-logs-archive --type logs --url s3://acme-logs/vercel --region us-east-1 --role-arn arn:aws:iam::123456789012:role/vercel-drains`,
    },
    {
      name: 'Archive audit logs in Amazon S3, encrypted with a KMS key',
      value: `${packageName} drains create --name acme-audit --type audit-logs --url s3://acme-audit/vercel --region us-east-1 --role-arn arn:aws:iam::123456789012:role/vercel-drains --encryption aws:kms --kms-key-arn arn:aws:kms:us-east-1:123456789012:key/1234abcd-12ab-34cd-56ef-1234567890ab`,
    },
  ],
  documentation: documentation('create'),
} as const;

export const updateSubcommand = {
  name: 'update',
  aliases: [],
  description: 'Update a drain; omitted options stay unchanged',
  arguments: [drainArgument],
  options: [
    nameOption,
    {
      ...urlOption,
      description:
        'New URL of the destination: http or https for an HTTP endpoint, s3://bucket/prefix for Amazon S3',
    },
    {
      ...encodingOption,
      description:
        'Data encoding: json or ndjson; traces sent to an HTTP endpoint take json or proto (default: the current encoding)',
    },
    {
      ...headerOption,
      description:
        'Header sent with each request to an HTTP endpoint; replaces all headers',
    },
    {
      ...yesOption,
      description: 'Send the stored headers to the new endpoint without asking',
    },
    {
      ...secretOption,
      description:
        'Replace the signing secret of an HTTP endpoint; use - to read it from stdin',
    },
    regionOption,
    roleArnOption,
    compressionOption,
    encryptionOption,
    kmsKeyArnOption,
    {
      name: 'no-kms-key',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description:
        'Remove the KMS key; S3 encrypts with the AWS managed aws/s3 key',
    },
    objectAclOption,
    {
      name: 'no-object-acl',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Remove the object ACL',
    },
    {
      ...projectsOption,
      description:
        'Only send data from these projects, comma-separated; replaces the projects',
    },
    {
      ...allOption,
      description: 'Send data from all projects',
    },
    {
      ...sourceOption,
      description:
        'Log source to send for logs drains, repeatable; replaces the sources',
    },
    {
      ...environmentsOption,
      description:
        'Only send data from this environment, for logs drains: production or preview; replaces the environments',
    },
    {
      ...sampleRateOption,
      description: 'Percentage of data to send, greater than 0 and at most 100',
    },
    jsonOption,
  ],
  helpSections: [
    {
      title: 'Destinations',
      placement: 'afterOptions',
      body: [
        'A drain keeps its destination. To move one between an HTTP endpoint and Amazon S3, create a new drain, then delete the old one.',
        'An Amazon S3 drain takes --url, --encoding, --region, --role-arn, --compression, --encryption, --kms-key-arn, --no-kms-key, --object-acl, and --no-object-acl. An HTTP drain takes --url, --encoding, --header, and --secret.',
      ],
    },
    auditLogsHelp,
  ],
  examples: [
    {
      name: 'Change the endpoint',
      value: `${packageName} drains update drn_a1b2c3d4e5f6g7h8 --url https://example.com/new-drain`,
    },
    {
      name: 'Send data from all projects again',
      value: `${packageName} drains update drn_a1b2c3d4e5f6g7h8 --all`,
    },
    {
      name: 'Send every request again',
      value: `${packageName} drains update drn_a1b2c3d4e5f6g7h8 --sample-rate 100`,
    },
    {
      name: 'Write to another prefix of the same bucket, gzipped',
      value: `${packageName} drains update drn_a1b2c3d4e5f6g7h8 --url s3://acme-logs/vercel/v2 --compression gzip`,
    },
    {
      name: 'Go back to Amazon S3 managed encryption',
      value: `${packageName} drains update drn_a1b2c3d4e5f6g7h8 --encryption AES256 --no-kms-key`,
    },
  ],
  documentation: documentation('update'),
} as const;

export const pauseSubcommand = {
  name: 'pause',
  aliases: [],
  description: 'Pause a drain; data generated while it is paused is not sent',
  arguments: [drainArgument],
  options: [
    {
      ...confirmNameOption,
      description: 'Approve the pause by naming the drain ID',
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
      name: 'Pause a drain',
      value: `${packageName} drains pause drn_a1b2c3d4e5f6g7h8`,
    },
    {
      name: 'Pause a drain without a prompt, once a person approves',
      value: `${packageName} drains pause drn_a1b2c3d4e5f6g7h8 --confirm-name drn_a1b2c3d4e5f6g7h8`,
    },
  ],
  documentation: documentation('pause-and-resume'),
  consequence: 'destructive',
} as const;

export const resumeSubcommand = {
  name: 'resume',
  aliases: [],
  description: 'Resume a paused drain',
  arguments: [drainArgument],
  options: [jsonOption],
  examples: [
    {
      name: 'Resume a drain',
      value: `${packageName} drains resume drn_a1b2c3d4e5f6g7h8`,
    },
  ],
  documentation: documentation('pause-and-resume'),
} as const;

export const deleteSubcommand = {
  name: 'delete',
  aliases: ['rm', 'del'],
  description: 'Delete a drain',
  arguments: [drainArgument],
  options: [
    {
      ...confirmNameOption,
      description: 'Approve the deletion by naming the drain ID',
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
      name: 'Delete a drain',
      value: `${packageName} drains delete drn_a1b2c3d4e5f6g7h8`,
    },
    {
      name: 'Delete a drain without a prompt, once a person approves',
      value: `${packageName} drains delete drn_a1b2c3d4e5f6g7h8 --confirm-name drn_a1b2c3d4e5f6g7h8`,
    },
  ],
  documentation: documentation('delete'),
  consequence: 'destructive',
} as const;

export const drainsCommand = {
  name: 'drains',
  aliases: ['drain'],
  description:
    'Manage drains for logs, traces, analytics, Speed Insights, Connect, and audit logs',
  arguments: [],
  subcommands: [
    listSubcommand,
    inspectSubcommand,
    createSubcommand,
    updateSubcommand,
    pauseSubcommand,
    resumeSubcommand,
    deleteSubcommand,
  ],
  options: [],
  examples: [],
  documentation: { label: 'Learn more', url: 'https://vercel.com/docs/drains' },
} as const;

/**
 * The docs section of a `drains …` path, such as `drains create`, read from
 * the same metadata that fills the subcommand's help.
 */
export function docsUrlFor(path: string): string | undefined {
  return drainsCommand.subcommands.find(
    subcommand => subcommand.name === path.replace(/^drains /, '')
  )?.documentation.url;
}
