import { packageName } from '../../util/pkg-name';
import { formatOption, jsonOption, limitOption } from '../../util/arg-common';

export const DOCS_DEFAULT_LIMIT = 5;
export const DOCS_MAX_LIMIT = 20;

const docsLimitOption = {
  ...limitOption,
  description: `Number of pages to show (default: ${DOCS_DEFAULT_LIMIT}, max: ${DOCS_MAX_LIMIT})`,
} as const;

export const searchSubcommand = {
  name: 'search',
  aliases: [],
  default: true,
  description: 'Search the Vercel docs by keyword, best match first',
  arguments: [
    {
      name: 'query',
      required: true,
      multiple: true,
    },
  ],
  options: [docsLimitOption, formatOption, jsonOption],
  examples: [
    {
      name: 'Search the Vercel docs',
      value: `${packageName} docs search "rewrites"`,
    },
    {
      name: 'Search and output JSON',
      value: `${packageName} docs search "function timeout" --limit 3 --json`,
    },
  ],
} as const;

export const inspectSubcommand = {
  name: 'inspect',
  aliases: [],
  description: 'Show a Vercel docs page as Markdown',
  arguments: [
    {
      name: 'page',
      required: true,
    },
  ],
  options: [formatOption, jsonOption],
  examples: [
    {
      name: 'Show a docs page by its path',
      value: `${packageName} docs inspect functions`,
    },
    {
      name: 'Show a docs page by its URL',
      value: `${packageName} docs inspect https://vercel.com/docs/routing/rewrites`,
    },
  ],
} as const;

export const docsCommand = {
  name: 'docs',
  aliases: [],
  description: 'Search and read the Vercel docs',
  arguments: [],
  options: [jsonOption],
  subcommands: [searchSubcommand, inspectSubcommand],
  examples: [
    {
      name: 'Search the Vercel docs',
      value: `${packageName} docs search "rewrites"`,
    },
    {
      name: 'Show a docs page as Markdown',
      value: `${packageName} docs inspect functions`,
    },
  ],
} as const;
