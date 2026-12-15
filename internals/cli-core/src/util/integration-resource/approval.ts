import { globalCommandOptions } from '../arg-common';
import { isLiteralSelector } from '../integration/format-help-selector';
import type { Resource } from './types';

/**
 * What `--confirm-name` names for a resource. A resource's name is set by
 * whoever created it, so it's named only when it is one literal word, which
 * no shell reads as anything else; otherwise the approval names its ID.
 */
export function resourceApprovalTarget(resource: Resource): {
  target: string;
  identifier?: string;
} {
  return isLiteralSelector(resource.name)
    ? { target: resource.name }
    : { target: resource.id, identifier: 'ID' };
}

/** An option as `command.ts` declares it. */
interface OptionSpec {
  readonly name: string;
  readonly shorthand: string | null;
  readonly type: unknown;
}

/** The subcommand from `command.ts`, for finding its arguments in `argv`. */
interface SubcommandSpec {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly options: readonly OptionSpec[];
}

/**
 * Where `value` is passed as an argument after the subcommand in `argv`, or
 * -1. The subcommand's name and aliases find it, and its options say which
 * ones take a value, so an option's value that matches, like
 * `--confirm-name`'s, isn't taken for the argument.
 */
function findArgument(
  argv: string[],
  command: SubcommandSpec,
  value: string
): number {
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
  const verb = argv.findIndex(arg => verbs.includes(arg));
  if (verb === -1) {
    return -1;
  }
  for (let i = verb + 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      return argv.indexOf(value, i + 1);
    }
    if (arg.startsWith('-') && arg !== '-') {
      // `--option value` skips its value; `--option=value` is one argument.
      if (!arg.includes('=') && takesValue.has(arg)) {
        i++;
      }
      continue;
    }
    if (arg === value) {
      return i;
    }
  }
  return -1;
}

/**
 * `argv` with the resource argument after the subcommand replaced by the
 * resource ID, for the next step of an approval. Returns `undefined` when it
 * already names the ID or can't be found.
 */
export function argvSelectingResourceId(
  argv: string[],
  command: SubcommandSpec,
  reference: string,
  resource: Resource
): string[] | undefined {
  if (reference === resource.id) {
    return undefined;
  }
  const index = findArgument(argv, command, reference);
  if (index === -1) {
    return undefined;
  }
  const replaced = [...argv];
  replaced[index] = resource.id;
  return replaced;
}

/**
 * `argv` with `project` passed right after the resource argument, for the
 * next step of an approval whose project came from the link: a rerun from
 * another folder then still acts on the project that was approved. Returns
 * `undefined` when the resource argument can't be found.
 */
export function argvNamingProject(
  argv: string[],
  command: SubcommandSpec,
  resourceArgument: string,
  project: string
): string[] | undefined {
  const index = findArgument(argv, command, resourceArgument);
  if (index === -1) {
    return undefined;
  }
  return [...argv.slice(0, index + 1), project, ...argv.slice(index + 1)];
}
