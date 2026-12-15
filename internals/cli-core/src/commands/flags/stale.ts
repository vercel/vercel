import chalk from 'chalk';
import plural from 'pluralize';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { getCommandName, getCommandNamePlain } from '../../util/pkg-name';
import { printNextPageCommand } from '../../util/pagination';
import getCommandFlags from '../../util/get-command-flags';
import formatTable from '../../util/format-table';
import stamp from '../../util/output/stamp';
import output from '../../output-manager';
import {
  DEFAULT_STALE_AFTER,
  DEFAULT_STALE_FLAGS_LIMIT,
  getStaleFlags,
  MAX_STALE_AFTER_DAYS,
  MAX_STALE_FLAGS_LIMIT,
} from '../../util/flags/get-stale-flags';
import { quoteArg } from '../../util/flags/quote-arg';
import { CLEANUP_STABLE_DAYS } from '../../util/flags/cleanup-commands';
import { isGuidanceEnabled } from '../../util/guidance/is-enabled';
import type {
  KnownStaleFlagReason,
  StaleFlag,
  StaleFlagReason,
} from '../../util/flags/types';
import { formatProject } from '../../util/projects/format-project';
import { FlagsStaleTelemetryClient } from '../../util/telemetry/commands/flags/stale';
import { staleSubcommand } from './command';
import { getLinkedFlagsProject, getProjectNameFromFlags } from './project';

export default async function stale(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetryClient = new FlagsStaleTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(staleSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const { flags } = parsedArgs;
  const staleAfter =
    (flags['--stale-after'] as string | undefined) ?? DEFAULT_STALE_AFTER;
  const limit =
    (flags['--limit'] as number | undefined) ?? DEFAULT_STALE_FLAGS_LIMIT;
  const next = flags['--next'] as string | undefined;
  const reasons = flags['--reason'] as string[] | undefined;
  const json = flags['--json'] as boolean | undefined;
  const hasNoCleanup = flags['--has-no-cleanup'] as boolean | undefined;
  const projectName = getProjectNameFromFlags(flags);

  telemetryClient.trackCliOptionProject(projectName);
  telemetryClient.trackCliOptionStaleAfter(staleAfter);
  telemetryClient.trackCliOptionLimit(limit);
  telemetryClient.trackCliOptionNext(next);
  telemetryClient.trackCliOptionReason(reasons);
  telemetryClient.trackCliFlagHasNoCleanup(hasNoCleanup);
  telemetryClient.trackCliFlagJson(json);

  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_STALE_FLAGS_LIMIT) {
    output.error(
      `The --limit option must be an integer between 1 and ${MAX_STALE_FLAGS_LIMIT}.`
    );
    return 2;
  }

  const staleAfterValidationError = getStaleAfterValidationError(staleAfter);
  if (staleAfterValidationError) {
    output.error(staleAfterValidationError);
    return 1;
  }

  const link = await getLinkedFlagsProject(client, projectName);
  if (link.status === 'error') {
    return link.exitCode;
  } else if (link.status === 'not_linked') {
    output.error(
      `Your codebase isn't linked to a project on Vercel. Pass --project <name>, or run ${getCommandName('link')} to link it.`
    );
    return 1;
  }

  client.config.currentTeam =
    link.org.type === 'team' ? link.org.id : undefined;

  const { project, org } = link;
  const projectSlugLink = formatProject(org.slug, project.name);
  const staleStamp = stamp();

  output.spinner(`Fetching stale feature flags for ${projectSlugLink}`);

  try {
    const { flags: staleFlags, next: nextCursor } = await getStaleFlags(
      client,
      project.id,
      {
        staleAfter,
        limit,
        cursor: next,
        reasons,
        hasCleanup: hasNoCleanup ? false : undefined,
      }
    );
    output.stopSpinner();

    const stalePeriod = `(past ${formatStaleAfter(staleAfter)})`;
    if (json) {
      outputJson(client, staleFlags, nextCursor, staleAfter);
    } else if (staleFlags.length === 0) {
      const filter = reasons?.length
        ? ` with reason ${reasons.join(' or ')}`
        : '';
      output.log(
        `No stale feature flags${filter} found for ${projectSlugLink} ${stalePeriod} ${chalk.gray(staleStamp())}`
      );
    } else {
      output.log(
        `${plural('stale feature flag', staleFlags.length, true)} found for ${projectSlugLink} ${stalePeriod} ${chalk.gray(staleStamp())}`
      );
      printStaleFlagsTable(staleFlags);
      if (nextCursor) {
        const nextCmd = buildNextPageCommand(flags, reasons, nextCursor);
        output.print('\n');
        printNextPageCommand(getCommandNamePlain(nextCmd));
      }
      if (isGuidanceEnabled(client, undefined, true)) {
        output.print('\n');
        printNextPageCommand(
          getCommandNamePlain(buildCleanupCommand(projectName)),
          'Check one flag and get the steps to remove it'
        );
      }
    }
  } catch (err) {
    output.stopSpinner();
    printError(err);
    return 1;
  }

  return 0;
}

function getStaleAfterValidationError(value: string): string | null {
  const match = /^([1-9][0-9]*)d$/.exec(value);
  if (!match) {
    return 'The --stale-after option must be a relative day duration like 14d.';
  }

  const days = Number(match[1]);
  if (days > MAX_STALE_AFTER_DAYS) {
    return `The --stale-after option cannot exceed ${MAX_STALE_AFTER_DAYS}d.`;
  }

  return null;
}

function buildNextPageCommand(
  flags: { [key: string]: unknown },
  reasons: string[] | undefined,
  nextCursor: string
): string {
  const baseFlags = getCommandFlags(flags, [
    '_',
    '--reason',
    '--next',
    '--json',
  ]);
  const reasonFlags = (reasons ?? [])
    .map(reason => ` --reason ${quoteArg(reason)}`)
    .join('');
  return `flags stale${baseFlags}${reasonFlags} --next ${quoteArg(nextCursor)}`;
}

// The cleanup command takes only --project from the stale options.
function buildCleanupCommand(projectName: string | undefined): string {
  const project = projectName ? ` --project ${quoteArg(projectName)}` : '';
  return `flags cleanup <FLAG>${project}`;
}

function outputJson(
  client: Client,
  flags: StaleFlag[],
  next: string | null,
  staleAfter: string
) {
  const jsonOutput = {
    staleAfter,
    flags: flags.map(flag => ({
      slug: flag.slug,
      reason: flag.reason,
    })),
    pagination: { next },
  };
  client.stdout.write(`${JSON.stringify(jsonOutput, null, 2)}\n`);
}

function printStaleFlagsTable(flags: StaleFlag[]) {
  const headers = ['Flag', 'Reason'];
  const rows = flags.map(flag => [
    chalk.bold(flag.slug),
    formatStaleReason(flag.reason),
  ]);

  const table = formatTable(headers, ['l', 'l'], [{ name: '', rows }]);
  const types = formatStaleReasonTypesTable(flags);
  output.print(`\n${table}\n${types ? `${types}\n` : ''}`);
}

function getStaleReasonDescriptions(): Record<KnownStaleFlagReason, string> {
  const stableDays = plural('day', CLEANUP_STABLE_DAYS, true);
  return {
    unused:
      'The latest production deployment does not include it, and no environment evaluated it in the selected period.',
    redundant: `It passes the flag cleanup checks: production serves one value, and every production evaluation in the last ${stableDays} returned that value.`,
    orphaned: `The latest production deployment does not include it, but production evaluated it in the last ${stableDays}. Another project or backend may still use it.`,
    quiet: `The latest production deployment includes it and production serves one value, but production has no evaluations in the last ${stableDays}.`,
    referenced:
      'The flag is archived, but it is still evaluated in production and passes the cleanup checks. Remove it from code.',
    deletable:
      'The flag is archived, is not in the latest production deployment, and no environment evaluated it. It is safe to delete.',
  };
}

function formatStaleReasonTypesTable(flags: StaleFlag[]): string {
  const descriptions = getStaleReasonDescriptions();
  // Only describe the reasons in this listing, and skip ones this CLI does not know.
  const rows = (Object.keys(descriptions) as KnownStaleFlagReason[])
    .filter(reason => flags.some(flag => flag.reason === reason))
    .map(reason => [formatStaleReason(reason), descriptions[reason]]);
  if (rows.length === 0) {
    return '';
  }

  return formatTable(
    ['Type', 'Description'],
    ['l', 'l'],
    [{ name: 'Types', rows }]
  );
}

function formatStaleAfter(value: string): string {
  const match = /^([1-9][0-9]*)d$/.exec(value);
  if (!match) {
    return value;
  }

  return plural('day', Number(match[1]), true);
}

function formatStaleReason(reason: StaleFlagReason): string {
  return reason.charAt(0).toUpperCase() + reason.slice(1);
}
