import { help as renderRootHelp } from '../../help';
import { createHelpTheme } from '../../util/output/help-theme';
import { commandsStructs } from '..';
import type { Command } from '../help';
import { renderCommandHelp } from '../print-command-help';
import { getRootHelpCommands } from '../root-help';
import { helpCommand } from './command';
import type { HelpDocument } from './result';
import { getCommandDocuments } from './search';

/** The width of the help page in a JSON result, which has no terminal. */
export const JSON_HELP_COLUMNS = 80;

/**
 * The help page of the command at `path`: the page that `vercel <path>
 * --help` prints from the command metadata. A command that another program
 * runs, such as `vercel sandbox`, prints its own help, so it has no page here.
 */
export function getHelpPage(
  path: ReadonlyArray<string>,
  options: {
    columns?: number;
    /** The width when `columns` is not known. Root help does not use it. */
    fallbackColumns?: number;
    stream: { isTTY?: boolean };
  }
): string | undefined {
  // `vercel help --help` prints root help, at the width of stdout only.
  if (path.length === 1 && path[0] === helpCommand.name) {
    return renderRootHelp(
      getRootHelpCommands(commandsStructs),
      options.columns,
      createHelpTheme(options.stream)
    );
  }
  return renderCommandHelp(path[0], path.slice(1), {
    columns: options.columns ?? options.fallbackColumns,
    stream: options.stream,
  });
}

/**
 * `vercel/help.json`, which the build writes to the vercel package: every
 * command that help lists, and each of its subcommands that is not hidden,
 * with the help page that `vercel <path> --help` prints, as plain text at 80
 * columns. The commands are the ones that `vercel help search` finds when the
 * build runs, in the same order: a snapshot of the build's configuration, so
 * search can find others at runtime, such as `guidance status` with
 * `FF_GUIDANCE_MODE=1`.
 */
export function getHelpDocument(
  roots: ReadonlyArray<Pick<Command, 'name'> | Command>
): HelpDocument {
  return {
    commands: getCommandDocuments(roots).map(({ path, summary }) => ({
      path,
      summary,
      help:
        getHelpPage(path, {
          columns: JSON_HELP_COLUMNS,
          stream: { isTTY: false },
        }) ?? null,
    })),
  };
}
