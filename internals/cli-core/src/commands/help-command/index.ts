import chalk from 'chalk';
import { errorToString } from '@vercel/error-utils';
import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import getSubcommand from '../../util/get-subcommand';
import {
  jsonNextStep,
  startJsonOutput,
  writeJsonResult,
} from '../../util/json-output';
import { helpColumns, helpRows } from '../../util/output/help-format';
import { createHelpTheme } from '../../util/output/help-theme';
import { remoteText } from '../../util/output/remote-text';
import { BETA_COMMANDS } from '../../util/beta-commands';
import { getCommandNamePlain } from '../../util/pkg-name';
import { HelpTelemetryClient } from '../../util/telemetry/commands/help';
import {
  createFailureReporter,
  type Recovery,
} from '../../util/vercel-content';
import { commandsStructs, getCommandAliases } from '..';
import { searchSubcommand } from './command';
import { getHelpPage, JSON_HELP_COLUMNS } from './help-pages';
import type { HelpSearchResult } from './result';
import {
  getCommandDocuments,
  getEndpointDocuments,
  searchCommandsAndEndpoints,
  type CommandMatch,
} from './search';

/** The query in a message shows at most this many characters. */
const MAX_QUERY_IN_MESSAGE = 80;

/**
 * The results for stdout.
 *
 * A terminal gets the layout of a command list in help: aligned columns, and
 * a long summary wraps under its column. On a narrow terminal the summary
 * goes below its command. A summary is never cut, and a command is never
 * wrapped.
 *
 * A non-TTY stdout gets tab-separated rows with a header, so `grep` and
 * `cut` read it reliably.
 */
function formatCommandsTable(
  client: Client,
  commands: CommandMatch[],
  title = 'Command'
): string {
  const headers = [title, 'Summary'];
  const rows = commands.map(command => [
    getCommandNamePlain(command.path.map(commandWord).join(' ')),
    // Each row is alone in this list: it has no row above it for its group,
    // which is where help shows the mark.
    isBeta(command.path) ? `${command.summary} [beta]` : command.summary,
  ]);
  if (!client.stdout.isTTY) {
    return [headers, ...rows].map(row => row.join('\t')).join('\n');
  }
  // The header is a row too, so it takes the same columns as the commands.
  const lines = helpRows(
    [headers, ...rows].map(([syntax, description]) => ({
      syntax,
      description,
    })),
    helpColumns(client.stdout.columns),
    createHelpTheme(client.stdout)
  ).split('\n');
  // The header is one line, or two when the summary goes below the command.
  const headerLines = lines[0].includes(headers[1]) ? 1 : 2;
  return lines
    .map((line, index) =>
      index < headerLines
        ? line.replace(/\S+/g, word => chalk.bold(word))
        : line
    )
    .join('\n');
}

/**
 * One word of a command, as a person types it. The path of an API endpoint
 * can have `?` and `&`, which a shell reads, so the word gets quotes. A
 * placeholder such as `<ID>` stays as it is: the caller replaces it.
 */
function commandWord(word: string): string {
  return /^[\w./@:=<>-]+$/.test(word) ? word : `"${word}"`;
}

/** Whether `path` is a beta command, or is in a beta group. */
function isBeta(path: ReadonlyArray<string>): boolean {
  return path.some((_, index) =>
    BETA_COMMANDS.has(path.slice(0, index + 1).join(' '))
  );
}

const COMMAND_CONFIG = {
  search: getCommandAliases(searchSubcommand),
};

/**
 * `vercel help search <query>`: finds commands by task, from the command
 * metadata, and the API endpoints that `vercel api` calls, from a list in
 * the build. It makes no request, needs no login, and never records the query.
 * With `--with-help` it also prints the help page of the first result.
 *
 * The entry point answers `vercel help` and `vercel help <command>` itself,
 * with a help page, so this function runs only for `search`.
 */
export default async function help(client: Client): Promise<number> {
  const telemetry = new HelpTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  let json = Boolean(client.jsonMode);
  const findCommand: Recovery = {
    label: 'Find a command',
    args: ['help', 'search', '<query>'],
    when: 'Replace <query> with the task, such as "add a domain"',
  };
  const { fail, usageError } = createFailureReporter(client, {
    json: () => json,
    helpArgs: () => ['help', 'search', '--help'],
    warnings: [],
  });

  try {
    const specification = getFlagsSpecification(searchSubcommand.options);
    let parsed;
    try {
      // The permissive pass finds `--json`, so input that the strict pass
      // rejects still fails with an error document.
      const { flags } = parseArguments(client.argv.slice(2), specification, {
        permissive: true,
      });
      json = json || Boolean(flags['--json']);
      if (json && !client.jsonMode) startJsonOutput(client);
      parsed = parseArguments(client.argv.slice(2), specification);
    } catch (err) {
      return usageError(errorToString(err));
    }

    // The entry point runs this command only for `vercel help search`.
    const { subcommand, subcommandOriginal } = getSubcommand(
      parsed.args.slice(1),
      COMMAND_CONFIG
    );
    if (subcommand !== 'search') {
      return fail(
        AGENT_REASON.MISSING_COMMAND,
        "Can't find commands without the search command.",
        { recovery: findCommand }
      );
    }
    telemetry.trackCliSubcommandSearch(subcommandOriginal);

    // `parsed.args` starts with `help search`.
    const words = parsed.args.slice(2);
    const withHelp = Boolean(parsed.flags['--with-help']);
    telemetry.trackCliFlagJson(Boolean(parsed.flags['--json']));
    telemetry.trackCliFlagWithHelp(withHelp);
    telemetry.trackCliArgumentQuery(words);

    const query = words.join(' ').trim();
    if (!query) {
      return fail(
        AGENT_REASON.MISSING_ARGUMENTS,
        "Can't search commands without a query.",
        { recovery: findCommand }
      );
    }
    // The list of API endpoints is a file of its own in the build, so only
    // this command loads it.
    const { default: api } = await import('./api-endpoints.json');
    const results = searchCommandsAndEndpoints(
      getCommandDocuments(commandsStructs),
      getEndpointDocuments(api.endpoints),
      query
    );
    // Each endpoint is a result as the `vercel api` command that calls it.
    const commands = [...results.commands, ...results.endpoints];
    // `--with-help` adds the help page of the first result, so that the
    // caller does not make a second call for it.
    const firstResult = withHelp ? commands[0] : undefined;
    // Another program prints the help of a command that has no page here.
    const ownHelp = (path: ReadonlyArray<string>) =>
      jsonNextStep(
        client,
        [...path, '--help'],
        'Read the help of the first command'
      );
    if (json) {
      const page =
        firstResult &&
        getHelpPage(firstResult.path, {
          columns: JSON_HELP_COLUMNS,
          stream: { isTTY: false },
        });
      const result: HelpSearchResult = {
        commands: commands.map((command, index) =>
          index === 0 && firstResult
            ? { ...command, help: page ?? null }
            : command
        ),
        ...(firstResult && !page ? { next: [ownHelp(firstResult.path)] } : {}),
      };
      return writeJsonResult(client, result);
    }
    if (!client.stdout.isTTY) {
      // One table, so that each row has the same two fields.
      client.stdout.write(`${formatCommandsTable(client, commands)}\n`);
    } else if (commands.length) {
      // The command of an endpoint is long. In a table of its own, it does
      // not change the columns of the commands.
      const tables = [
        results.commands.length
          ? formatCommandsTable(client, results.commands)
          : undefined,
        results.endpoints.length
          ? formatCommandsTable(client, results.endpoints, 'API endpoint')
          : undefined,
      ].filter(table => table !== undefined);
      client.stdout.write(`${tables.join('\n\n')}\n`);
    }
    if (commands.length === 0) {
      // A query can be a long description of a task. The search reads its
      // first words, and the message shows only its start.
      const shown =
        query.length > MAX_QUERY_IN_MESSAGE
          ? `${[...query].slice(0, MAX_QUERY_IN_MESSAGE).join('')}…`
          : query;
      output.print(`  No commands match "${remoteText(shown)}".\n`);
    }
    if (firstResult) {
      const page = getHelpPage(firstResult.path, {
        columns: client.stdout.columns,
        fallbackColumns: client.stderr.columns,
        stream: client.stdout,
      });
      if (page) {
        client.stdout.write(`\n${page}`);
      } else {
        const step = ownHelp(firstResult.path);
        output.print(`\n  ${step.when}:\n    ${step.command}\n`);
      }
    }
    return 0;
  } catch (err) {
    output.debug(`help search: ${errorToString(err)}`);
    return fail(
      AGENT_REASON.INTERNAL_ERROR,
      'Unexpected error in vercel help search. This is a bug in Vercel CLI.'
    );
  }
}
