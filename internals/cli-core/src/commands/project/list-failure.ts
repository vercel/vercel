import plural from 'pluralize';
import output from '../../output-manager';
import { shouldEmitNonInteractiveCommandError } from '../../util/agent-output';
import {
  AGENT_REASON,
  AGENT_STATUS,
  getExitCodeForReason,
} from '../../util/agent-output-constants';
import { isAPIError } from '../../util/errors-ts';
import type { JsonNextStep } from '../../util/json-output';
import { writeJsonError } from '../../util/observability/jsonl';
import {
  getCommandFromArgv,
  printNextPageCommand,
} from '../../util/pagination';
import {
  type IncompleteProjectListError,
  PROJECTS_MAX_PAGES,
  PROJECTS_PAGE_LIMIT,
} from '../../util/projects/list-all-projects';
import type Client from '../../util/client';

/** The command to run after a failure. `label` is the line above it. */
type Recovery = JsonNextStep & { when: string; label?: string };

/**
 * Reports a failure of `vercel project list` and returns its exit code. A
 * `--json` or non-interactive run gets one JSON error document on stderr.
 * Other runs get the headline, the details, and the command to run next.
 */
export function reportListFailure(
  client: Client,
  json: boolean,
  failure: {
    reason: string;
    message: string;
    details?: string[];
    next: Recovery;
    data?: Record<string, unknown>;
  }
): number {
  const { reason, message, details = [], data } = failure;
  const { label, ...next } = failure.next;
  const exitCode = getExitCodeForReason(reason);
  output.stopSpinner();
  if (json || shouldEmitNonInteractiveCommandError(client)) {
    return writeJsonError(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason,
        message,
        ...(details.length > 0 && { hint: details.join(' ') }),
        next: [next],
        ...(data && { data }),
      },
      exitCode
    );
  }
  output.fatal(message);
  for (const detail of details) {
    output.print(`  ${detail}\n`);
  }
  output.print('\n');
  if (next.command.includes('<')) {
    // A command with a placeholder is a template, so it has no command color.
    output.print(`  ${label ?? next.when}:\n    ${next.command}\n`);
  } else {
    printNextPageCommand(next.command, label ?? next.when);
  }
  return exitCode;
}

/**
 * Reports a `--all` list that stopped before the last page. stdout stays
 * empty, so a partial list can't look complete. `argv` is the invocation:
 * the commands to run next keep its filters and global options. `noun`
 * names one row of the list. The count is of the projects that the command
 * read, which `--paused` filters after.
 */
export function reportIncompleteList(
  client: Client,
  json: boolean,
  argv: string[],
  { kind, failure, rowsFetched }: IncompleteProjectListError,
  noun = 'project'
): number {
  const causes = {
    request: isAPIError(failure)
      ? `The Vercel API returned HTTP status ${failure.status}.`
      : 'A request for more projects failed.',
    'same-update-time': `More projects than one page (${PROJECTS_PAGE_LIMIT}) have the same update time. The Vercel API can't list all of them.`,
    'no-update-time':
      "The Vercel API returned a project with no update time, so the command can't find the next page.",
    'no-next-page': 'The Vercel API did not return the next page of the list.',
    'page-cap': `The list has more than ${PROJECTS_MAX_PAGES.toLocaleString('en-US')} pages.`,
  };
  // Only a failed request can pass on the next run. For the other causes the
  // same command stops at the same page, so the recovery is a shorter list.
  const next: Recovery =
    kind === 'request'
      ? { ...getCommandFromArgv(argv), when: 'Run the command again' }
      : {
          ...getCommandFromArgv(argv, ['--query', '<TEXT>'], ['--query', '-q']),
          when: 'Replace <TEXT> with a search that matches fewer projects',
          label: 'List fewer projects with a search',
        };
  const count = `${rowsFetched.toLocaleString('en-US')} ${plural('project', rowsFetched)}`;
  return reportListFailure(client, json, {
    reason: AGENT_REASON.API_ERROR,
    message: `Failed to list every ${noun}. The list stopped after ${count}.`,
    details: [causes[kind], 'The command printed no projects.'],
    next,
    data: {
      rowsFetched,
      // The command printed no projects, so the same query starts again.
      pagination: { next: null },
      ...(isAPIError(failure) && { httpStatus: failure.status }),
    },
  });
}
