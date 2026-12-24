import {
  DEPRECATED_BUDGET_ACTIONS,
  budgetCommand,
} from '../commands/budget/command';
import type { Command } from '../commands/help';
import { takeCommand } from './get-args';
import { getFlagsSpecification } from './get-flags-specification';

interface Move {
  /** The path the command runs at now. */
  to: readonly string[];
  /**
   * Old action names under the command, mapped to the action they run now,
   * and the command whose options can come before them, as in
   * `vercel budgets --json update`.
   */
  actions?: { of: Command; renamed: Readonly<Record<string, string>> };
}

const budgets: Move = {
  to: ['billing', 'budgets'],
  actions: { of: budgetCommand, renamed: DEPRECATED_BUDGET_ACTIONS },
};

/**
 * Root commands that moved under a group, mapped to where they run now.
 * The old name keeps working: the entry point rewrites it to the new path and
 * prints one deprecation warning, and help answers with the new command's page.
 * A renamed action moves too, so `vercel budgets update` warns once, about
 * `vercel billing budgets set`.
 */
export const MOVED_COMMANDS: Readonly<Record<string, Move>> = {
  usage: { to: ['billing', 'usage'] },
  budgets,
  budget: budgets,
};

/** The new path of a moved command, ignoring `Object.prototype` names. */
export function getMovedCommand(name: string): readonly string[] | undefined {
  return Object.hasOwn(MOVED_COMMANDS, name)
    ? MOVED_COMMANDS[name].to
    : undefined;
}

export interface MovedCommand {
  /** What the user typed after `vercel`, e.g. `budgets update`. */
  from: string;
  /** The command that runs instead, e.g. `billing budgets set`. */
  to: string;
}

function allOptions(command: Command): Command['options'] {
  return [
    ...command.options,
    ...(command.subcommands ?? []).flatMap(allOptions),
  ];
}

/**
 * Replaces a moved root command in `argv` (a full `process.argv`) with its new
 * path, in place, so everything after this point sees the new command.
 */
export function rewriteMovedCommand(argv: string[]): MovedCommand | undefined {
  const tokens = argv.slice(2);
  let root;
  try {
    root = takeCommand(tokens, {});
  } catch {
    return undefined;
  }
  const move =
    root.command && Object.hasOwn(MOVED_COMMANDS, root.command)
      ? MOVED_COMMANDS[root.command]
      : undefined;
  if (!root.command || !move) {
    return undefined;
  }
  if (move.actions) {
    const { of, renamed } = move.actions;
    try {
      const action = takeCommand(
        tokens.slice(root.index + 1),
        getFlagsSpecification(allOptions(of))
      );
      const actionTo =
        action.command && Object.hasOwn(renamed, action.command)
          ? renamed[action.command]
          : undefined;
      if (actionTo) {
        const to = [...move.to, actionTo];
        argv.splice(
          2,
          tokens.length,
          ...tokens.slice(0, root.index),
          ...to,
          ...action.args
        );
        return { from: `${root.command} ${action.command}`, to: to.join(' ') };
      }
    } catch {
      // Not a renamed action; move the command alone.
    }
  }
  argv.splice(2 + root.index, 1, ...move.to);
  return { from: root.command, to: move.to.join(' ') };
}
