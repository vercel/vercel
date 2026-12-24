import { packageName } from '../../util/pkg-name';
import {
  formatOption,
  jsonOption,
  limitOption,
  nextCursorOption,
} from '../../util/arg-common';

export const KB_DEFAULT_LIMIT = 5;
export const KB_MAX_LIMIT = 20;

const kbLimitOption = {
  ...limitOption,
  description: `Number of guides to show (default: ${KB_DEFAULT_LIMIT}, max: ${KB_MAX_LIMIT})`,
} as const;

export const searchSubcommand = {
  name: 'search',
  aliases: [],
  description: 'Search Knowledge Base guides by keyword, best match first',
  arguments: [
    {
      name: 'query',
      required: true,
      multiple: true,
    },
  ],
  options: [kbLimitOption, formatOption, jsonOption],
  examples: [
    {
      name: 'Search Knowledge Base guides',
      value: `${packageName} kb search "rewrites"`,
    },
    {
      name: 'Search and output JSON, including each guide as Markdown',
      value: `${packageName} kb search "AI SDK" --limit 3 --json`,
    },
  ],
} as const;

export const inspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description: 'Show a Knowledge Base guide as Markdown',
  arguments: [
    {
      name: 'guide',
      required: true,
    },
  ],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Show a guide by its slug',
      value: `${packageName} kb inspect ai-sdk-and-evlog`,
    },
    {
      name: 'Show a guide by its URL',
      value: `${packageName} kb inspect https://vercel.com/kb/guide/ai-sdk-and-evlog`,
    },
  ],
} as const;

export const kbCommand = {
  name: 'kb',
  aliases: [],
  description: 'Show the latest Vercel Knowledge Base guides, newest first',
  runsWithoutSubcommand: true,
  arguments: [],
  subcommands: [searchSubcommand, inspectSubcommand],
  options: [kbLimitOption, nextCursorOption, formatOption, jsonOption],
  examples: [
    {
      name: `Show the ${KB_DEFAULT_LIMIT} latest Knowledge Base guides`,
      value: `${packageName} kb`,
    },
    {
      name: 'Show more guides',
      value: `${packageName} kb --limit 10`,
    },
    {
      name: 'Show the next page, using the cursor from the previous output',
      placeholders: ['<CURSOR>'],
      value: `${packageName} kb --next <CURSOR>`,
    },
    {
      name: 'Search Knowledge Base guides',
      value: `${packageName} kb search "rewrites"`,
    },
    {
      name: 'Show a guide as Markdown',
      value: `${packageName} kb inspect ai-sdk-and-evlog`,
    },
  ],
} as const;
