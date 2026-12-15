import { packageName } from '../../util/pkg-name';
import { jsonOption } from '../../util/arg-common';
import { HELP_COMMAND_DESCRIPTION } from '../root-help';

// Not `--usage`: people also say usage for cost and spend, so that name made
// this command a result for those tasks.
const withHelpOption = {
  name: 'with-help',
  shorthand: null,
  type: Boolean,
  deprecated: false,
  description: 'Also show the help page of the first result',
} as const;

export const searchSubcommand = {
  name: 'search',
  aliases: [],
  description: 'Find commands by task',
  arguments: [
    {
      name: 'query',
      required: true,
      multiple: true,
      description:
        'The task in plain words, such as add a domain. Quotes are optional',
    },
  ],
  options: [jsonOption, withHelpOption],
  // No example has `--with-help`. The search reads the words of examples, so
  // one more example changes which command is first for other tasks. Root
  // help has the example.
  examples: [
    {
      name: 'Find the command for a task',
      value: `${packageName} help search "add a domain"`,
    },
    {
      name: 'Find commands and read the result as JSON',
      value: `${packageName} help search "environment variable" --json`,
    },
  ],
} as const;

export const helpCommand = {
  name: 'help',
  aliases: [],
  description: HELP_COMMAND_DESCRIPTION,
  // `vercel help <command>` is the same as `vercel <command> --help`. The
  // entry point answers it, so it is not an argument of this command.
  arguments: [],
  options: [jsonOption],
  subcommands: [searchSubcommand],
  examples: [
    {
      name: 'Show help for a command',
      value: `${packageName} help deploy`,
    },
    {
      name: 'Find the command for a task',
      value: `${packageName} help search "add a domain"`,
    },
  ],
} as const;
