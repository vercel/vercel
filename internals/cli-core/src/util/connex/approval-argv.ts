import { globalCommandOptions } from '../arg-common';

/** An option as `command.ts` declares it. */
interface OptionSpec {
  readonly name: string;
  readonly shorthand: string | null;
  readonly type: unknown;
}

/**
 * The command line an approval's next step repeats, with the connector named
 * by its ID. A UID is free-form text anyone on the team can set, and the
 * suggested command is quoted for POSIX shells only, so a connector chosen by
 * its UID is repeated by its ID. `command` is the subcommand from
 * `command.ts`: its name and aliases find the subcommand, and its options say
 * which ones take a value, so an option's value that matches the UID, like
 * `--confirm-name`'s, isn't taken for the argument. `undefined` when it was
 * already chosen by ID or the argument can't be found.
 */
export function connectorApprovalArgv(
  argv: string[],
  command: {
    readonly name: string;
    readonly aliases: readonly string[];
    readonly options: readonly OptionSpec[];
  },
  typed: string,
  id: string
): string[] | undefined {
  if (typed === id) {
    return undefined;
  }
  const verbs = [command.name, ...command.aliases];
  const takesValue = new Set<string>();
  for (const option of [...globalCommandOptions, ...command.options]) {
    if (option.type !== Boolean) {
      takesValue.add(`--${option.name}`);
      if (option.shorthand) {
        takesValue.add(`-${option.shorthand}`);
      }
    }
  }
  // Skip the node binary and the script.
  const verb = argv.findIndex((arg, i) => i >= 2 && verbs.includes(arg));
  if (verb === -1) {
    return undefined;
  }
  let index = -1;
  for (let i = verb + 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      index = argv.indexOf(typed, i + 1);
      break;
    }
    if (arg.startsWith('-') && arg !== '-') {
      // `--option value` skips its value; `--option=value` is one argument.
      if (!arg.includes('=') && takesValue.has(arg)) {
        i++;
      }
      continue;
    }
    if (arg === typed) {
      index = i;
      break;
    }
  }
  if (index === -1) {
    return undefined;
  }
  const replaced = [...argv];
  replaced[index] = id;
  return replaced;
}
