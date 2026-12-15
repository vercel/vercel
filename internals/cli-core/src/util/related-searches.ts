/**
 * Shared by the commands that search Vercel's public content (`vercel docs`,
 * `vercel kb`, and `vercel templates`): after one prints its results, it
 * offers the same search in the other two.
 */
import type Client from './client';
import { isGuidanceEnabled } from './guidance/is-enabled';
import { jsonNextStep } from './json-output';
import type { NextStep } from './output/next-steps';
import { MAX_SEARCH_QUERY_LENGTH } from './vercel-content';

export type ContentCommand = 'docs' | 'kb' | 'templates';

const SEARCH_LABELS: Record<ContentCommand, string> = {
  docs: 'Search the docs',
  kb: 'Search Knowledge Base guides',
  templates: 'Search templates',
};

/** Spelled as the docs and kb recoveries spell it. */
const QUERY_PLACEHOLDER = '<query>';

/**
 * The search commands for the content `from` doesn't cover, with the query
 * carried over as one argument. Without a query that every command accepts,
 * the commands take a `<query>` placeholder. Empty when guidance is off,
 * since these steps are optional.
 */
export function relatedSearches(
  client: Client,
  from: ContentCommand,
  query?: string
): NextStep[] {
  if (!isGuidanceEnabled(client, undefined, true)) return [];
  const carried = query?.trim();
  const usable =
    carried &&
    carried.length <= MAX_SEARCH_QUERY_LENGTH &&
    !carried.startsWith('-')
      ? carried
      : undefined;
  return (Object.keys(SEARCH_LABELS) as ContentCommand[])
    .filter(command => command !== from)
    .map(command => {
      const step = jsonNextStep(client, [
        command,
        'search',
        usable ?? QUERY_PLACEHOLDER,
      ]);
      return {
        label: SEARCH_LABELS[command],
        argv: step.argv,
        template: !usable,
        // Keeps the placeholder readable instead of shell-quoting it.
        command: usable
          ? step.command
          : step.command.replace(`'${QUERY_PLACEHOLDER}'`, QUERY_PLACEHOLDER),
      };
    });
}
