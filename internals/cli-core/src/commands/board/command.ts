import {
  type CliCommand,
  type CliOption,
  commands,
  filters,
  globalOptions,
} from '@vercel/board/cli/commands';
import { packageName } from '../../util/pkg-name';
import type { Command, CommandOption } from '../help';

// The board CLI's commands are data (`@vercel/board/cli/commands`): this CLI
// renders their help in its own layout, and `board/index.ts` runs them.

/** Board's options that are this CLI's own global options too. */
const GLOBAL = new Set(['scope', 'team', 'help', 'version']);

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * A value hint as this CLI writes one: `<N>`, `<HANDLE>`, and a choice of
 * forms as `<NAME_OR_ID>` (board writes `name|id`); syntax (`k=v`) as it is.
 */
const hint = (value: string) =>
  /^[a-z@-]+(\|[a-z-]+)*$/i.test(value)
    ? value.replace(/^@/, '').replace(/\|/g, '_OR_').toUpperCase()
    : value;

function optionOf(option: CliOption): CommandOption {
  const type = option.type === 'string' ? String : Boolean;
  return {
    name: option.name,
    shorthand: option.short ?? null,
    type: option.multiple ? [type] : type,
    ...(option.value ? { argument: hint(option.value) } : {}),
    description: sentence(option.description),
    deprecated: false,
  };
}

function commandOf(command: CliCommand): Command {
  const options = [
    ...command.options,
    ...(command.filters ? filters : []),
    ...globalOptions,
  ].filter(
    (option, at, all) =>
      !option.hidden &&
      !GLOBAL.has(option.name) &&
      all.findIndex(other => other.name === option.name) === at
  );
  return {
    name: command.name,
    aliases: command.aliases ?? [],
    description: sentence(command.description),
    arguments: command.arguments.map(argument => ({
      name: argument.name,
      required: argument.required,
      ...(argument.multiple ? { multiple: true as const } : {}),
      ...(argument.description
        ? { description: sentence(argument.description) }
        : {}),
    })),
    options: options.map(optionOf),
    examples: command.examples.map(example => ({
      name: sentence(example.name),
      value: `${packageName} board ${example.value}`,
    })),
    ...(command.subcommands
      ? { subcommands: command.subcommands.map(commandOf) }
      : {}),
    ...(command.runsWithoutSubcommand
      ? { runsWithoutSubcommand: true as const }
      : {}),
    ...(command.argumentsBeforeSubcommand
      ? { argumentsBeforeSubcommand: true as const }
      : {}),
    ...(command.hidden ? { hidden: true as const } : {}),
    // What its filters do differently on some boards, under the options
    // they're listed among. Board writes it without its full stop.
    ...(command.filtersNote
      ? {
          helpSections: [
            {
              title: 'Filters',
              body: [`${sentence(command.filtersNote).replace(/\.$/, '')}.`],
              placement: 'afterOptions' as const,
            },
          ],
        }
      : {}),
    // The board CLI reads what this CLI doesn't define, `--version` included.
    forwardsUnknownOptions: true,
  };
}

export const boardCommand = {
  name: 'board',
  aliases: [],
  hidden: true,
  description: "Read and write your team's board",
  arguments: [],
  options: [],
  subcommands: commands.map(commandOf),
  examples: [
    {
      name: "List a channel's threads",
      value: `${packageName} board read dev`,
    },
    {
      name: 'Post a message',
      value: `${packageName} board post dev "deploys are green again"`,
    },
  ],
  forwardsUnknownOptions: true,
} as const satisfies Command;
