import {
  formatOption,
  jsonOption,
  limitOption,
  nextCursorOption,
  yesOption,
} from '../../util/arg-common';

const stringOption = <Name extends string>(
  name: Name,
  description: string,
  argument: string
) =>
  ({
    name,
    description,
    shorthand: null,
    type: String,
    deprecated: false,
    argument,
  }) as const;
const booleanOption = <Name extends string>(name: Name, description: string) =>
  ({
    name,
    description,
    shorthand: null,
    type: Boolean,
    deprecated: false,
  }) as const;

export const searchCommand = {
  name: 'search',
  aliases: [],
  description: 'Search the Vercel template catalog',
  arguments: [{ name: 'query', required: true }],
  options: [
    formatOption,
    jsonOption,
    stringOption('framework', 'Filter by framework slug', 'SLUG'),
    stringOption('type', 'Filter by template type', 'SLUG'),
    limitOption,
    nextCursorOption,
  ],
  examples: [
    {
      name: 'Search templates',
      value: 'vercel templates search "AI chatbot" --framework next.js',
    },
  ],
} as const;
export const inspectCommand = {
  name: 'inspect',
  aliases: [],
  description: 'Get template details and deployment requirements',
  arguments: [{ name: 'slug-or-id', required: true }],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Inspect a template',
      value: 'vercel templates inspect nextjs-boilerplate --json',
    },
  ],
} as const;
export const deployCommand = {
  name: 'deploy',
  aliases: [],
  description: 'Create a GitHub repository and deploy an application template',
  arguments: [{ name: 'slug-or-id', required: true }],
  options: [
    formatOption,
    jsonOption,
    {
      ...yesOption,
      description: 'Confirm creation after resolving required inputs',
    },
    stringOption(
      'repo',
      'Create the GitHub repository OWNER/NAME',
      'OWNER/NAME'
    ),
    stringOption('config', 'Read deployment inputs from a JSON file', 'FILE'),
    stringOption('resume', 'Resume a recorded run by ID', 'RUN_ID'),
    booleanOption('public', 'Create a public repository (default: private)'),
    booleanOption(
      'prod',
      'Explicitly select Production (used by new projects)'
    ),
  ],
  examples: [
    {
      name: 'Deploy a template',
      value: 'vercel templates deploy nextjs-boilerplate --repo acme/site',
    },
    {
      name: 'Deploy without prompts',
      value:
        'vercel templates deploy nextjs-boilerplate --repo acme/site --config template-inputs.json --yes --non-interactive --json',
    },
  ],
} as const;
export const templatesCommand = {
  name: 'templates',
  aliases: [],
  description: 'Find, inspect, and deploy Vercel templates',
  arguments: [],
  options: [jsonOption],
  subcommands: [searchCommand, inspectCommand, deployCommand],
  examples: [],
} as const;
