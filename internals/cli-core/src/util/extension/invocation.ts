import { existsSync } from 'fs';
import { resolve } from 'path';
import getCommonArgs from '../arg-common';
import {
  flagConsumesValue,
  type FlagsSpecification,
} from '../raw-command-args';

// Global options the entry point reads before the command, on top of the
// shared global options (see `parseInitialArgs` in `src/index.ts`).
const ENTRY_POINT_FLAGS: FlagsSpecification = {
  '--version': Boolean,
  '-v': '--version',
  '--changelog': Boolean,
  '--non-interactive': Boolean,
};

export interface CommandToken {
  /** Index of the command token in `argv`. */
  index: number;
  name: string;
  /** The tokens after the command token, as typed. */
  rest: string[];
}

/** A global option, or the `--no-x` that turns a Boolean `--x` off. */
function isGlobalOption(
  name: string,
  flagsSpecification: FlagsSpecification
): boolean {
  if (name in flagsSpecification) {
    return true;
  }
  return (
    name.startsWith('--no-') &&
    flagsSpecification[`--${name.slice('--no-'.length)}`] === Boolean
  );
}

/**
 * How many of the following tokens the global option `arg` consumes as its
 * value (0 or 1), or `undefined` when `arg` is not a global option.
 *
 * A cluster of short options, as `-dt TOKEN`, is read the way the argument
 * parser reads it: every letter must be a global option, and only the last
 * one may take a value, from the next token.
 */
function getGlobalOptionArity(
  arg: string,
  flagsSpecification: FlagsSpecification
): 0 | 1 | undefined {
  const name = arg.split('=')[0];
  if (isGlobalOption(name, flagsSpecification)) {
    return flagConsumesValue(arg, flagsSpecification) ? 1 : 0;
  }
  if (arg.startsWith('--') || arg.includes('=') || arg.length < 3) {
    return undefined;
  }
  const letters = arg.slice(1).split('');
  for (const [i, letter] of letters.entries()) {
    const option = `-${letter}`;
    if (!isGlobalOption(option, flagsSpecification)) {
      return undefined;
    }
    if (flagConsumesValue(option, flagsSpecification)) {
      return i === letters.length - 1 ? 1 : undefined;
    }
  }
  return 0;
}

/**
 * Finds the first positional token of `vercel ...`, which names the command,
 * skipping the global options typed before it and their values, as in
 * `vercel --scope my-team --cwd ./app my-command --help`.
 */
export function findCommandToken(
  argv: ReadonlyArray<string>
): CommandToken | undefined {
  const flagsSpecification = { ...getCommonArgs(), ...ENTRY_POINT_FLAGS };
  for (let index = 2; index < argv.length; index++) {
    const arg = argv[index];
    // What follows a `--` before any command is not a command name.
    if (arg === '--') {
      return undefined;
    }
    if (arg.startsWith('-')) {
      // The entry point reads an unknown option before any command as the
      // target, as `vercel --prod` deploys, so there is no command name here.
      const arity = getGlobalOptionArity(arg, flagsSpecification);
      if (arity === undefined) {
        return undefined;
      }
      index += arity;
      continue;
    }
    return { index, name: arg, rest: argv.slice(index + 1) };
  }
  return undefined;
}

/** The `--cwd` given before the command, as `vercel --cwd ./app my-command`. */
function getCwdOption(globalArgs: ReadonlyArray<string>): string | undefined {
  let cwd: string | undefined;
  for (let i = 0; i < globalArgs.length; i++) {
    const arg = globalArgs[i];
    if (arg === '--cwd') {
      cwd = globalArgs[i + 1];
      i++;
    } else if (arg.startsWith('--cwd=')) {
      cwd = arg.slice('--cwd='.length);
    }
  }
  return cwd;
}

export interface ExtensionInvocation {
  /** The extension name, run as the `vercel-<name>` executable. */
  name: string;
  path: string;
  /** Index of the extension name in `argv`. */
  index: number;
  /** Every token after the extension name, as typed, including `--help`. */
  args: string[];
}

/**
 * Resolves `vercel <name> ...` to the installed `vercel-<name>` extension.
 *
 * Built-in commands, the `help` command, and an existing path to deploy take
 * precedence, the same order the entry point routes them in. When the
 * extension is found, every token after its name belongs to the extension:
 * the CLI passes them on unchanged and reads none of them as its own global
 * options, so `vercel my-ext cancel --help` shows the extension's help instead
 * of running `cancel`, and `--team`, `--token` or `-v` there reach the
 * extension. Global options typed before the name keep their meaning.
 */
export async function findExtensionInvocation(
  argv: ReadonlyArray<string>,
  {
    isBuiltin,
    cwd,
    find,
  }: {
    /**
     * `globalArgs` are the tokens before the name, the only ones that are the
     * CLI's own options when the name turns out to be an extension.
     */
    isBuiltin: (
      name: string,
      globalArgs: string[]
    ) => boolean | Promise<boolean>;
    cwd: string;
    find: (name: string, cwd: string) => Promise<string | null>;
  }
): Promise<ExtensionInvocation | undefined> {
  const command = findCommandToken(argv);
  const globalArgs = argv.slice(2, command?.index);
  if (!command || (await isBuiltin(command.name, globalArgs))) {
    return undefined;
  }
  const cwdOption = getCwdOption(globalArgs);
  const resolvedCwd = cwdOption ? resolve(cwd, cwdOption) : cwd;
  if (existsSync(resolve(resolvedCwd, command.name))) {
    return undefined;
  }
  const path = await find(command.name, resolvedCwd);
  if (!path) {
    return undefined;
  }
  return {
    name: command.name,
    path,
    index: command.index,
    args: command.rest,
  };
}
