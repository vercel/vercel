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
import { printNextSteps, type NextStep } from '../../util/output/next-steps';
import { relatedSearches } from '../../util/related-searches';
import {
  MAX_SEARCH_QUERY_LENGTH,
  VercelContentError,
  createFailureReporter,
  markdownForStdout,
  type Recovery,
} from '../../util/vercel-content';
import { KbTelemetryClient } from '../../util/telemetry/commands/kb';
import { getCommandAliases } from '..';
import {
  getGuideMarkdown,
  guideUrl,
  isGuideCursor,
  listGuides,
  parseGuideSelector,
  searchGuides,
  type KbGuide,
} from './api';
import {
  KB_DEFAULT_LIMIT,
  KB_MAX_LIMIT,
  inspectSubcommand,
  kbCommand,
  searchSubcommand,
} from './command';

const COMMAND_CONFIG = {
  search: getCommandAliases(searchSubcommand),
  inspect: getCommandAliases(inspectSubcommand),
};

const MAX_QUERY_LENGTH = MAX_SEARCH_QUERY_LENGTH;
const DATE_WIDTH = 12;

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

function printGuides(client: Client, guides: KbGuide[]): void {
  const indent = ' '.repeat(DATE_WIDTH + 4);
  const entries = guides.map(guide => {
    const lines = [
      `  ${formatDate(guide.publishedAt).padEnd(DATE_WIDTH)}  ${remoteText(guide.title)}`,
      `${indent}${chalk.cyan(remoteText(guide.url))}`,
    ];
    if (guide.summary) lines.push(`${indent}${remoteText(guide.summary)}`);
    return lines.join('\n');
  });
  client.stdout.write(`${entries.join('\n\n')}\n`);
}

export default async function kb(client: Client): Promise<number> {
  const telemetry = new KbTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  let json = Boolean(client.jsonMode);
  const warnings: JsonWarning[] = [];
  let helpArgs = ['kb', '--help'];

  const searchRecovery: Recovery = {
    label: 'Search for a guide',
    args: ['kb', 'search', '<query>'],
    when: 'Replace <query> with words from the guide title',
  };
  const { fail, usageError, nextStep, failWithError } = createFailureReporter(
    client,
    { json: () => json, helpArgs: () => helpArgs, warnings }
  );

  try {
    let parent;
    try {
      // Every kb option, so the first positional is the subcommand or the
      // first word of a query. Unknown options stay positional here and fail
      // the strict parse below.
      parent = parseArguments(
        client.argv.slice(2),
        getFlagsSpecification(kbCommand.options),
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

    const { subcommand, subcommandOriginal, args } = getSubcommand(
      parent.args.slice(1),
      COMMAND_CONFIG
    );
    // Words that don't start with a command are a query, so
    // `vercel kb slack bot` searches. With no words, kb lists the latest
    // guides.
    const explicit =
      subcommand === 'search' || subcommand === 'inspect'
        ? subcommand
        : undefined;
    const action =
      explicit ??
      (args.length > 0 && !args[0].startsWith('-') ? 'search' : undefined);
    if (explicit) helpArgs = ['kb', explicit, '--help'];

    const command =
      action === 'search'
        ? searchSubcommand
        : action === 'inspect'
          ? inspectSubcommand
          : kbCommand;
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
    if (action === 'search') {
      telemetry.trackCliSubcommandSearch(
        explicit ? subcommandOriginal : 'default'
      );
    } else if (action === 'inspect') {
      telemetry.trackCliSubcommandInspect(subcommandOriginal);
    }
    telemetry.trackCliOptionLimit(requestedLimit);
    telemetry.trackCliOptionFormat(
      typeof flags['--format'] === 'string' ? flags['--format'] : undefined
    );
    telemetry.trackCliFlagJson(Boolean(flags['--json']));
    const cursor =
      typeof flags['--next'] === 'string' ? flags['--next'] : undefined;
    telemetry.trackCliOptionNext(cursor);

    if (action === 'inspect') {
      telemetry.trackCliArgumentGuide(positional[0]);
      const showGuide: Recovery = {
        label: 'Show a guide by its slug or URL',
        args: ['kb', 'inspect', '<guide>'],
        when: 'Replace <guide> with a slug like ai-sdk-and-evlog, or a https://vercel.com/kb/guide/ URL',
      };
      if (positional.length === 0) {
        return fail(
          AGENT_REASON.MISSING_ARGUMENTS,
          "Can't show a guide without its slug or URL.",
          { recovery: showGuide }
        );
      }
      if (positional.length > 1) {
        return fail(
          AGENT_REASON.INVALID_ARGUMENTS,
          "Can't show more than one guide at a time.",
          { recovery: showGuide }
        );
      }
      const slug = parseGuideSelector(positional[0]);
      if (!slug) {
        return fail(
          AGENT_REASON.INVALID_ARGUMENTS,
          `Can't show guide ${remoteText(positional[0])}. It isn't a guide slug or a Knowledge Base guide URL.`,
          { recovery: showGuide }
        );
      }

      if (!json) output.spinner('Fetching the guide…');
      const content = await getGuideMarkdown(slug);
      output.stopSpinner();
      if (json) {
        return writeJsonResult(client, {
          guide: { slug, url: guideUrl(slug), content },
        });
      }
      client.stdout.write(markdownForStdout(client, content));
      return 0;
    }

    let limit = KB_DEFAULT_LIMIT;
    if (requestedLimit !== undefined) {
      if (!Number.isInteger(requestedLimit) || requestedLimit < 1) {
        return usageError('--limit must be a whole number of 1 or more.');
      }
      if (requestedLimit > KB_MAX_LIMIT) {
        warnings.push({
          reason: AGENT_REASON.LIMIT_CLAMPED,
          message: `--limit ${requestedLimit} is above the maximum of ${KB_MAX_LIMIT}. Using ${KB_MAX_LIMIT}.`,
        });
        limit = KB_MAX_LIMIT;
      } else {
        limit = requestedLimit;
      }
    }

    if (cursor !== undefined && !isGuideCursor(cursor)) {
      return usageError(
        `Can't use --next ${remoteText(cursor)}. Use the cursor from the previous output.`
      );
    }

    let query: string | undefined;
    if (action === 'search') {
      telemetry.trackCliArgumentQuery(positional);
      query = positional.join(' ').trim();
      if (!query) {
        return fail(
          AGENT_REASON.MISSING_ARGUMENTS,
          "Can't search guides without a query.",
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
    }

    if (!json) {
      for (const warning of warnings) output.warning(warning.message);
      output.spinner(query ? 'Searching guides…' : 'Fetching guides…');
    }
    // Search returns the best matches only, so it never has a next page.
    const { guides, next } = query
      ? { guides: await searchGuides(query, limit), next: undefined }
      : await listGuides(limit, cursor);
    output.stopSpinner();

    if (json) {
      return writeJsonResult(client, {
        guides,
        ...(next !== undefined ? { pagination: { next } } : {}),
        ...(warnings.length ? { warnings } : {}),
      });
    }
    const steps: NextStep[] = [];
    if (guides.length === 0) {
      output.log(
        query
          ? 'No guides match this search.'
          : cursor
            ? 'No more guides.'
            : 'No guides found.'
      );
    } else {
      printGuides(client, guides);
    }
    if (next) {
      const nextPage = nextStep({
        label: 'Next page',
        args: [
          'kb',
          '--next',
          next,
          ...(limit === KB_DEFAULT_LIMIT ? [] : ['--limit', String(limit)]),
        ],
      });
      steps.push({ label: 'Next page', command: nextPage.command });
    }
    printNextSteps([...steps, ...relatedSearches(client, 'kb', query)]);
    return 0;
  } catch (err) {
    if (err instanceof VercelContentError) {
      return failWithError(err, searchRecovery);
    }
    output.debug(`kb: ${errorToString(err)}`);
    return fail(
      AGENT_REASON.INTERNAL_ERROR,
      'Unexpected error in vercel kb. This is a bug in Vercel CLI.'
    );
  }
}
