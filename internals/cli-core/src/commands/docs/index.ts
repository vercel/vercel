import chalk from 'chalk';
import { errorToString } from '@vercel/error-utils';
import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import getSubcommand from '../../util/get-subcommand';
import {
  startJsonOutput,
  writeJsonResult,
  type JsonWarning,
} from '../../util/json-output';
import { validateJsonOutput } from '../../util/output-format';
import { remoteText } from '../../util/output/remote-text';
import { printNextSteps } from '../../util/output/next-steps';
import { relatedSearches } from '../../util/related-searches';
import {
  MAX_SEARCH_QUERY_LENGTH,
  VercelContentError,
  createFailureReporter,
  markdownForStdout,
  type Recovery,
} from '../../util/vercel-content';
import { DocsTelemetryClient } from '../../util/telemetry/commands/docs';
import { getCommandAliases } from '..';
import { renderCommandHelp } from '../print-command-help';
import {
  docsPageUrl,
  getDocsMarkdown,
  parseDocsSelector,
  searchDocs,
  type DocsPage,
} from './api';
import {
  DOCS_DEFAULT_LIMIT,
  DOCS_MAX_LIMIT,
  docsCommand,
  inspectSubcommand,
  searchSubcommand,
} from './command';

const COMMAND_CONFIG = {
  search: getCommandAliases(searchSubcommand),
  inspect: getCommandAliases(inspectSubcommand),
};

const MAX_QUERY_LENGTH = MAX_SEARCH_QUERY_LENGTH;

function printPages(client: Client, pages: DocsPage[]): void {
  const entries = pages.map(page => {
    const lines = [`  ${remoteText(page.title)}`];
    if (page.section) {
      lines.push(`  ${remoteText(page.section.title)}`);
    }
    lines.push(`  ${chalk.cyan(remoteText(page.section?.url ?? page.url))}`);
    if (page.description) lines.push(`  ${remoteText(page.description)}`);
    return lines.join('\n');
  });
  client.stdout.write(`${entries.join('\n\n')}\n`);
}

export default async function docs(client: Client): Promise<number> {
  const telemetry = new DocsTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  let json = Boolean(client.jsonMode);
  const warnings: JsonWarning[] = [];
  let helpArgs = ['docs', '--help'];

  const searchRecovery: Recovery = {
    label: 'Search the docs',
    args: ['docs', 'search', '<query>'],
    when: 'Replace <query> with words from the page you want',
  };
  const { fail, usageError, failWithError } = createFailureReporter(client, {
    json: () => json,
    helpArgs: () => helpArgs,
    warnings,
  });

  try {
    // Every option a docs command takes, so the first positional is the
    // subcommand or the first word of a query. Unknown options stay
    // positional here and fail the strict parse below.
    let parent;
    try {
      parent = parseArguments(
        client.argv.slice(2),
        getFlagsSpecification([
          ...docsCommand.options,
          ...searchSubcommand.options,
        ]),
        { permissive: true }
      );
    } catch (err) {
      return usageError(errorToString(err));
    }
    const parentFormat = validateJsonOutput(parent.flags);
    json =
      json ||
      Boolean(parent.flags['--json']) ||
      (parentFormat.valid && parentFormat.jsonOutput);
    if (json && !client.jsonMode) startJsonOutput(client);

    const { subcommand, subcommandOriginal } = getSubcommand(
      parent.args.slice(1),
      COMMAND_CONFIG
    );
    // Search is the default: words that don't start with a command are a
    // query, so `vercel docs rewrites` searches for "rewrites".
    const explicit =
      subcommand === 'search' || subcommand === 'inspect'
        ? subcommand
        : undefined;
    const action = explicit ?? 'search';
    if (explicit) helpArgs = ['docs', explicit, '--help'];

    const command = action === 'search' ? searchSubcommand : inspectSubcommand;
    let parsed;
    try {
      parsed = parseArguments(
        client.argv.slice(2),
        getFlagsSpecification(command.options)
      );
    } catch (err) {
      return usageError(errorToString(err));
    }
    const flags = parsed.flags as Record<string, unknown>;
    const format = validateJsonOutput(flags);
    if (!format.valid) return usageError(format.error);
    json = json || format.jsonOutput;
    if (json && !client.jsonMode) startJsonOutput(client);
    const positional = parsed.args.slice(explicit ? 2 : 1);
    const requestedLimit =
      typeof flags['--limit'] === 'number' ? flags['--limit'] : undefined;
    // Before the help below, so `vercel docs --limit 0` fails as
    // `vercel docs search --limit 0` does.
    if (
      requestedLimit !== undefined &&
      (!Number.isInteger(requestedLimit) || requestedLimit < 1)
    ) {
      return usageError('--limit must be a whole number of 1 or more.');
    }

    // With nothing to search for, the group shows its help, as any group
    // run without a command does. `--json` has no help page to stand in for
    // a result, so it reports the missing query below.
    if (!explicit && positional.length === 0 && !json) {
      const page = renderCommandHelp('docs', [], {
        columns: client.stdout.columns ?? client.stderr.columns,
        stream: client.stdout,
      });
      if (page !== undefined) {
        client.stdout.write(page);
        return 0;
      }
    }

    telemetry.trackCliOptionLimit(requestedLimit);
    telemetry.trackCliOptionFormat(
      typeof flags['--format'] === 'string' ? flags['--format'] : undefined
    );
    telemetry.trackCliFlagJson(Boolean(flags['--json']));

    if (action === 'inspect') {
      telemetry.trackCliSubcommandInspect(subcommandOriginal);
      telemetry.trackCliArgumentPage(positional[0]);
      const showPage: Recovery = {
        label: 'Show a docs page by its path or URL',
        args: ['docs', 'inspect', '<page>'],
        when: 'Replace <page> with a path like functions, or a https://vercel.com/docs/ URL',
      };
      if (positional.length === 0) {
        return fail(
          AGENT_REASON.MISSING_ARGUMENTS,
          "Can't show a docs page without its path or URL.",
          { recovery: showPage }
        );
      }
      if (positional.length > 1) {
        return fail(
          AGENT_REASON.INVALID_ARGUMENTS,
          "Can't show more than one docs page at a time.",
          { recovery: showPage }
        );
      }
      const path = parseDocsSelector(positional[0]);
      if (path === null) {
        return fail(
          AGENT_REASON.INVALID_ARGUMENTS,
          `Can't show docs page ${remoteText(positional[0])}. It isn't a docs path or a Vercel docs URL.`,
          { recovery: showPage }
        );
      }

      if (!json) output.spinner('Fetching the docs page…');
      const content = await getDocsMarkdown(path);
      output.stopSpinner();
      if (json) {
        return writeJsonResult(client, {
          page: { path, url: docsPageUrl(path), content },
        });
      }
      client.stdout.write(markdownForStdout(client, content));
      return 0;
    }

    telemetry.trackCliSubcommandSearch(
      explicit ? subcommandOriginal : 'default'
    );
    telemetry.trackCliArgumentQuery(positional);

    let limit = DOCS_DEFAULT_LIMIT;
    if (requestedLimit !== undefined) {
      if (requestedLimit > DOCS_MAX_LIMIT) {
        warnings.push({
          reason: AGENT_REASON.LIMIT_CLAMPED,
          message: `--limit ${requestedLimit} is above the maximum of ${DOCS_MAX_LIMIT}. Using ${DOCS_MAX_LIMIT}.`,
        });
        limit = DOCS_MAX_LIMIT;
      } else {
        limit = requestedLimit;
      }
    }

    const query = positional.join(' ').trim();
    if (!query) {
      return fail(
        AGENT_REASON.MISSING_ARGUMENTS,
        "Can't search the docs without a query.",
        { recovery: searchRecovery }
      );
    }
    if (query.length > MAX_QUERY_LENGTH) {
      return fail(
        AGENT_REASON.INVALID_ARGUMENTS,
        `Can't search with a query longer than ${MAX_QUERY_LENGTH} characters.`,
        { recovery: searchRecovery }
      );
    }

    if (!json) {
      for (const warning of warnings) output.warning(warning.message);
      output.spinner('Searching the docs…');
    }
    const pages = await searchDocs(query, limit);
    output.stopSpinner();

    if (json) {
      return writeJsonResult(client, {
        docs: pages,
        ...(warnings.length ? { warnings } : {}),
      });
    }
    if (pages.length === 0) {
      output.print('  No docs pages match this search.\n');
    } else {
      printPages(client, pages);
    }
    printNextSteps(relatedSearches(client, 'docs', query));
    return 0;
  } catch (err) {
    if (err instanceof VercelContentError) {
      return failWithError(err, searchRecovery);
    }
    output.debug(`docs: ${errorToString(err)}`);
    return fail(
      AGENT_REASON.INTERNAL_ERROR,
      'Unexpected error in vercel docs. This is a bug in Vercel CLI.'
    );
  }
}
