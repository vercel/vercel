import { packageName } from '../../util/pkg-name';
import {
  environmentOption,
  formatOption,
  gitBranchOption,
  jsonOption,
  limitOption,
  nextCursorOption,
  projectOption,
} from '../../util/arg-common';

export const checkSubcommand = {
  name: 'check',
  aliases: [],
  description:
    'Run the security checks for the current team and show each check with its risk level, status, violation count, and muted findings. Pass check slugs to compute only those checks and list their findings',
  default: true,
  arguments: [
    {
      name: 'check',
      required: false,
      multiple: true,
    },
  ],
  options: [
    {
      name: 'findings',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description:
        'List individual findings under each check, including muted ones. Implied when a check slug is passed',
    },
    {
      name: 'limit',
      shorthand: 'n',
      type: Number,
      argument: 'N',
      deprecated: false,
      description:
        'Max findings listed per check (default: all). Violation counts are always exact even when findings are capped',
    },
    {
      ...projectOption,
      shorthand: 'p',
      description: 'Scope the report to one project',
    },
    formatOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'Run all security checks',
      value: `${packageName} security check`,
    },
    {
      name: 'Deep-dive one check and its findings',
      value: `${packageName} security check pats-no-expiration`,
    },
    {
      name: 'Output the raw report as JSON',
      value: `${packageName} security check --json`,
    },
  ],
} as const;

const vulnerabilityArgument = {
  name: 'vulnerability',
  required: true,
  description:
    'The vulnerability: <project>/<number>, <owner>/<repo>/<number> for a repository, or its ID',
} as const;

const assigneeOption = {
  name: 'assignee',
  shorthand: null,
  type: String,
  argument: 'USER',
  deprecated: false,
} as const;

export const vulnerabilitiesListSubcommand = {
  name: 'list',
  aliases: ['ls'],
  description:
    "List the current team's Security Review vulnerabilities, Production and most severe first",
  default: true,
  arguments: [],
  options: [
    {
      ...projectOption,
      description: 'Only list vulnerabilities in this project',
    },
    {
      name: 'repository',
      shorthand: null,
      type: String,
      argument: 'REPOSITORY',
      deprecated: false,
      description:
        'Only list vulnerabilities in this Git repository (<owner>/<repo>), including those in projects deployed from it',
    },
    {
      ...environmentOption,
      description: 'Only list vulnerabilities in this environment',
    },
    {
      ...gitBranchOption,
      description: 'Only list vulnerabilities on this Git branch',
    },
    {
      name: 'scan',
      shorthand: null,
      type: String,
      argument: 'SCAN',
      deprecated: false,
      description:
        'Only list vulnerabilities this scan found, by its scan ID, in whatever status the other filters allow',
    },
    {
      ...assigneeOption,
      description:
        'Only list vulnerabilities assigned to this team member: a username, email, or user ID, or me for yourself',
    },
    {
      name: 'unassigned',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Only list vulnerabilities with no assignee',
    },
    {
      name: 'status',
      shorthand: null,
      type: String,
      argument: 'STATUS',
      deprecated: false,
      description:
        'Only list vulnerabilities with these comma-separated statuses (open, closed, dismissed), or all (default: open)',
    },
    {
      name: 'severity',
      shorthand: null,
      type: String,
      argument: 'SEVERITY',
      deprecated: false,
      description:
        'Only list vulnerabilities with these comma-separated severities (critical, high, medium, low)',
    },
    {
      name: 'query',
      shorthand: 'q',
      type: String,
      argument: 'TEXT',
      deprecated: false,
      description: 'Search vulnerability titles, summaries, and descriptions',
    },
    {
      ...limitOption,
      description:
        'Number of vulnerabilities to return (default: 20, max: 100)',
    },
    nextCursorOption,
    jsonOption,
  ],
  examples: [
    {
      name: 'List open vulnerabilities',
      value: `${packageName} security vulnerabilities`,
    },
    {
      name: 'List critical Production vulnerabilities in one project',
      value: `${packageName} security vulnerabilities list --project my-app --environment production --severity critical`,
    },
    {
      name: 'List open vulnerabilities in one Git repository',
      value: `${packageName} security vulnerabilities list --repository acme/app`,
    },
    {
      name: 'List the vulnerabilities a scan found, in any status',
      placeholders: ['<SCAN>'],
      value: `${packageName} security vulnerabilities list --scan <SCAN> --status all`,
    },
    {
      name: 'List the open vulnerabilities assigned to you',
      value: `${packageName} security vulnerabilities list --assignee me`,
    },
    {
      name: 'List the open vulnerabilities nobody is assigned to',
      value: `${packageName} security vulnerabilities list --unassigned`,
    },
  ],
} as const;

export const vulnerabilitiesInspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description: 'Show a vulnerability in full',
  arguments: [vulnerabilityArgument],
  options: [jsonOption],
  examples: [
    {
      name: 'Show vulnerability 12 in project my-app',
      value: `${packageName} security vulnerabilities inspect my-app/12`,
    },
  ],
} as const;

export const vulnerabilitiesDismissSubcommand = {
  name: 'dismiss',
  aliases: [],
  description:
    'Dismiss a vulnerability as a false positive or an accepted risk',
  arguments: [vulnerabilityArgument],
  options: [
    {
      name: 'reason',
      shorthand: null,
      type: String,
      argument: 'REASON',
      deprecated: false,
      description: 'Why it is dismissed: false-positive or accepted-risk',
    },
    {
      name: 'message',
      shorthand: null,
      type: String,
      argument: 'TEXT',
      deprecated: false,
      description: 'A note recorded with the dismissal, up to 500 characters',
    },
    jsonOption,
  ],
  examples: [
    {
      name: 'Dismiss a false positive',
      value: `${packageName} security vulnerabilities dismiss my-app/12 --reason false-positive`,
    },
  ],
} as const;

export const vulnerabilitiesReopenSubcommand = {
  name: 'reopen',
  aliases: [],
  description: 'Reopen a dismissed vulnerability',
  arguments: [vulnerabilityArgument],
  options: [jsonOption],
  examples: [
    {
      name: 'Reopen a dismissed vulnerability',
      value: `${packageName} security vulnerabilities reopen my-app/12`,
    },
  ],
} as const;

export const vulnerabilitiesAssignSubcommand = {
  name: 'assign',
  aliases: [],
  description:
    'Assign a vulnerability to a team member, replacing its current assignee',
  arguments: [vulnerabilityArgument],
  options: [
    {
      ...assigneeOption,
      description:
        'The team member to assign it to: a username, email, or user ID, or me for yourself',
    },
    jsonOption,
  ],
  examples: [
    {
      name: 'Assign a vulnerability to yourself',
      value: `${packageName} security vulnerabilities assign my-app/12 --assignee me`,
    },
    {
      name: 'Assign a vulnerability to a team member',
      placeholders: ['<USER>'],
      value: `${packageName} security vulnerabilities assign my-app/12 --assignee <USER>`,
    },
  ],
} as const;

export const vulnerabilitiesUnassignSubcommand = {
  name: 'unassign',
  aliases: [],
  description: "Remove a vulnerability's assignee",
  arguments: [vulnerabilityArgument],
  options: [jsonOption],
  examples: [
    {
      name: "Remove a vulnerability's assignee",
      value: `${packageName} security vulnerabilities unassign my-app/12`,
    },
  ],
} as const;

export const vulnerabilitiesSubcommand = {
  name: 'vulnerabilities',
  aliases: ['vulnerability'],
  description:
    "Read and triage the current team's Security Review vulnerabilities",
  arguments: [],
  options: vulnerabilitiesListSubcommand.options,
  subcommands: [
    vulnerabilitiesListSubcommand,
    vulnerabilitiesInspectSubcommand,
    vulnerabilitiesDismissSubcommand,
    vulnerabilitiesReopenSubcommand,
    vulnerabilitiesAssignSubcommand,
    vulnerabilitiesUnassignSubcommand,
  ],
  examples: [],
} as const;

const scanArgument = {
  name: 'scan',
  required: true,
  description: `The scan ID, as \`${packageName} security scans prepare\` prints it`,
} as const;

export const scansPrepareSubcommand = {
  name: 'prepare',
  aliases: [],
  description:
    'Prepare a deep scan of the code a project deploys from GitHub, or of a whole GitHub repository: plan its reviews and estimate their cost. Without --project or --repository, scans the project this directory is linked to. Nothing is billed until the scan starts',
  descriptionTone: 'normal',
  summary: 'Plan a deep scan and estimate its cost',
  default: true,
  arguments: [],
  options: [
    {
      ...projectOption,
      description:
        'Scan the code this project deploys from its GitHub repository (default: linked project)',
    },
    {
      name: 'repository',
      shorthand: null,
      type: String,
      argument: 'REPOSITORY',
      deprecated: false,
      description:
        'Scan a whole GitHub repository (<owner>/<repo>), including code that no project deploys',
    },
    {
      name: 'skip-cache',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description: 'Also scan code that an earlier deep scan already covered',
    },
    {
      name: 'no-wait',
      shorthand: null,
      type: Boolean,
      deprecated: false,
      description:
        "Don't wait for the plan: exit once the scan is accepted, with its ID",
    },
    {
      name: 'timeout',
      shorthand: null,
      type: String,
      argument: 'DURATION',
      deprecated: false,
      description:
        'How long to wait for the plan, as a duration with a unit such as 30s or 2m (default: 5m). Reaching it exits 1 with the scan ID, and the scan keeps preparing',
    },
    jsonOption,
  ],
  examples: [
    {
      name: 'Prepare a deep scan of the linked project',
      value: `${packageName} security scans prepare`,
    },
    {
      name: "Prepare a deep scan of another project's code",
      value: `${packageName} security scans prepare --project my-app`,
    },
    {
      name: 'Prepare a deep scan of a whole repository',
      value: `${packageName} security scans prepare --repository acme/app`,
    },
    {
      name: 'Prepare a deep scan from a script and read its plan as JSON',
      value: `${packageName} security scans prepare --project my-app --json`,
    },
  ],
} as const;

export const scansStartSubcommand = {
  name: 'start',
  aliases: [],
  description:
    'Start a prepared deep scan. Its reviews are billed as Security Review usage once it starts. Without a scan ID, in a terminal, finds the scan prepared for the project, or prepares one, and asks before it starts it',
  descriptionTone: 'normal',
  summary: 'Start a prepared deep scan',
  arguments: [
    {
      name: 'scan',
      required: false,
      description: `The scan ID, as \`${packageName} security scans prepare\` prints it (default: the scan prepared for the project)`,
    },
  ],
  options: [
    {
      ...projectOption,
      description:
        'Without a scan ID, start the scan prepared for this project (default: linked project)',
    },
    {
      name: 'timeout',
      shorthand: null,
      type: String,
      argument: 'DURATION',
      deprecated: false,
      description:
        'Without a scan ID, how long to wait for the plan of a scan that is still preparing, as a duration with a unit such as 30s or 2m (default: 5m)',
    },
    jsonOption,
  ],
  examples: [
    {
      name: 'Start the scan prepared for the linked project',
      value: `${packageName} security scans start`,
    },
    {
      name: 'Start a prepared deep scan by its ID',
      placeholders: ['<SCAN>'],
      value: `${packageName} security scans start <SCAN>`,
    },
  ],
} as const;

export const scansInspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description:
    'Show a scan: its status, plan, estimated cost, and the vulnerabilities it found',
  summary: 'Show a scan in full',
  arguments: [scanArgument],
  options: [jsonOption],
  examples: [
    {
      name: "Read a prepared deep scan's plan and estimated cost",
      placeholders: ['<SCAN>'],
      value: `${packageName} security scans inspect <SCAN>`,
    },
  ],
} as const;

export const scansCancelSubcommand = {
  name: 'cancel',
  aliases: [],
  description:
    'Cancel a deep scan. One that has not started is deleted. A running one stops before its next review and keeps the vulnerabilities it found, and the reviews it already ran are billed',
  descriptionTone: 'normal',
  summary: 'Cancel a deep scan',
  arguments: [scanArgument],
  options: [jsonOption],
  examples: [
    {
      name: 'Cancel a deep scan by its ID',
      placeholders: ['<SCAN>'],
      value: `${packageName} security scans cancel <SCAN>`,
    },
  ],
} as const;

export const scansSubcommand = {
  name: 'scans',
  aliases: ['scan'],
  description:
    'Prepare, start, cancel, and read Security Review scans. Without a command, prepares a deep scan of the project this directory is linked to',
  summary: 'Prepare, start, cancel, and read Security Review scans',
  arguments: [],
  options: scansPrepareSubcommand.options,
  subcommands: [
    scansPrepareSubcommand,
    scansStartSubcommand,
    scansInspectSubcommand,
    scansCancelSubcommand,
  ],
  examples: [],
} as const;

export const securityCommand = {
  name: 'security',
  aliases: [],
  description: 'Inspect the security posture of the current team',
  arguments: [],
  subcommands: [checkSubcommand, vulnerabilitiesSubcommand, scansSubcommand],
  options: [],
  examples: [],
} as const;
