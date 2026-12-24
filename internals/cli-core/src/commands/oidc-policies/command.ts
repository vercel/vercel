import {
  confirmNameOption,
  jsonOption,
  yesOption,
} from '../../util/arg-common';
import { packageName } from '../../util/pkg-name';

const oidcPolicyArgument = { name: 'oidc-policy', required: true } as const;

const appOption = {
  name: 'app',
  shorthand: null,
  type: String,
  argument: 'APP',
  deprecated: false,
  description:
    'App whose access tokens the policy issues: vercel-cli, turborepo-cli, or vercel-container-registry',
} as const;

const nameOption = {
  name: 'name',
  shorthand: null,
  type: String,
  argument: 'NAME',
  deprecated: false,
  description: 'Name of the OIDC policy',
} as const;

const issuerOption = {
  name: 'issuer',
  shorthand: null,
  type: String,
  argument: 'URL',
  deprecated: false,
  description:
    'Issuer URL of the OIDC tokens to trust, such as https://token.actions.githubusercontent.com',
} as const;

const claimOption = {
  name: 'claim',
  shorthand: null,
  type: [String],
  argument: 'NAME=VALUE',
  deprecated: false,
  description:
    'Claim a token must present (repeatable; repeat a name to allow more values). Must include aud',
} as const;

const commandOption = {
  name: 'command',
  shorthand: null,
  type: [String],
  argument: 'COMMAND',
  deprecated: false,
  description:
    'Vercel CLI command the policy allows, such as "deploy" or "env pull (production)" (repeatable; vercel-cli only)',
} as const;

const accessOption = {
  name: 'access',
  shorthand: null,
  type: String,
  argument: 'ACCESS',
  deprecated: false,
  description:
    'Access to Vercel Container Registry: read or read-write (vercel-container-registry only)',
} as const;

const projectsOption = {
  name: 'project',
  shorthand: 'p',
  type: String,
  argument: 'NAME_OR_ID',
  deprecated: false,
  description:
    'Projects the policy applies to, comma-separated; not for turborepo-cli (default: all projects)',
} as const;

const allProjectsOption = {
  name: 'all-projects',
  shorthand: null,
  type: Boolean,
  deprecated: false,
  description: 'Apply the policy to all projects, current and future',
} as const;

export const listSubcommand = {
  name: 'list',
  aliases: ['ls'],
  default: true,
  description: "List the team's OIDC policies",
  arguments: [],
  options: [
    {
      ...appOption,
      description:
        'Only list policies for one app: vercel-cli, turborepo-cli, or vercel-container-registry',
    },
    jsonOption,
  ],
  examples: [
    {
      name: 'List OIDC policies',
      value: `${packageName} oidc-policies list`,
    },
    {
      name: 'List Vercel CLI policies as JSON',
      value: `${packageName} oidc-policies list --app vercel-cli --json`,
    },
  ],
} as const;

export const inspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description: 'Show an OIDC policy',
  arguments: [oidcPolicyArgument],
  options: [jsonOption],
  examples: [
    {
      name: 'Show an OIDC policy',
      placeholders: ['<OIDC_POLICY>'],
      value: `${packageName} oidc-policies inspect <OIDC_POLICY>`,
    },
  ],
} as const;

export const createSubcommand = {
  name: 'create',
  aliases: [],
  description:
    'Create an OIDC policy that lets matching workloads exchange their OIDC tokens for short-lived access tokens',
  arguments: [],
  options: [
    {
      ...appOption,
      description: `${appOption.description} (default: vercel-cli)`,
    },
    nameOption,
    issuerOption,
    claimOption,
    commandOption,
    accessOption,
    projectsOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Let a GitHub Actions workflow in acme/web deploy with Vercel CLI',
      value: [
        `${packageName} oidc-policies create --name deploy-from-ci`,
        '--issuer https://token.actions.githubusercontent.com',
        '--claim aud=https://github.com/acme --claim repository=acme/web',
        '--command deploy --project web',
      ],
    },
    {
      name: 'Let a GitHub Actions workflow push to Vercel Container Registry',
      value: [
        `${packageName} oidc-policies create --app vercel-container-registry`,
        '--issuer https://token.actions.githubusercontent.com',
        '--claim aud=https://github.com/acme --claim repository=acme/images',
        '--access read-write',
      ],
    },
  ],
} as const;

export const updateSubcommand = {
  name: 'update',
  aliases: [],
  description:
    'Change an OIDC policy. Each option replaces that part of the policy; omitted parts stay unchanged',
  arguments: [oidcPolicyArgument],
  options: [
    nameOption,
    {
      ...claimOption,
      description: `Replace the claims. ${claimOption.description}`,
    },
    {
      ...commandOption,
      description: `Replace the commands. ${commandOption.description}`,
    },
    accessOption,
    {
      ...projectsOption,
      description:
        'Replace the projects the policy applies to, comma-separated; not for turborepo-cli',
    },
    allProjectsOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Allow only deploys from the main branch',
      placeholders: ['<OIDC_POLICY>'],
      value: `${packageName} oidc-policies update <OIDC_POLICY> --claim aud=https://github.com/acme --claim repository=acme/web --claim ref=refs/heads/main`,
    },
  ],
} as const;

export const deleteSubcommand = {
  name: 'delete',
  aliases: ['rm', 'del'],
  description:
    'Delete an OIDC policy. Matching workloads can no longer exchange their OIDC tokens',
  arguments: [oidcPolicyArgument],
  options: [
    {
      ...confirmNameOption,
      description: 'Approve the deletion by naming the OIDC policy ID',
    },
    jsonOption,
    {
      ...yesOption,
      description:
        "Deprecated: use --confirm-name. Agents can't approve with --yes",
    },
  ],
  examples: [
    {
      name: 'Delete an OIDC policy',
      placeholders: ['<OIDC_POLICY>'],
      value: `${packageName} oidc-policies delete <OIDC_POLICY>`,
    },
    {
      name: 'Delete an OIDC policy without a prompt, once a person approves',
      placeholders: ['<OIDC_POLICY>'],
      value: `${packageName} oidc-policies delete <OIDC_POLICY> --confirm-name <OIDC_POLICY>`,
    },
  ],
  consequence: 'destructive',
} as const;

export const oidcPoliciesCommand = {
  name: 'oidc-policies',
  aliases: ['oidc-policy'],
  description:
    'Manage OIDC policies, which let workloads such as CI/CD jobs exchange OIDC tokens for short-lived Vercel access tokens',
  hidden: true,
  arguments: [],
  subcommands: [
    listSubcommand,
    inspectSubcommand,
    createSubcommand,
    updateSubcommand,
    deleteSubcommand,
  ],
  options: [],
  examples: [],
} as const;
