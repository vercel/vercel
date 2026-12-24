import type { FlagCleanup, FlagCleanupRecommendation } from './types';

/** How many days the API's cleanup checks look back. */
export const CLEANUP_STABLE_DAYS = 3;

// Flag slugs that are safe to print in suggested commands as-is.
const FLAG_SLUG_PATTERN = /^[A-Za-z0-9_.-]+$/;

export interface CleanupCommand {
  /** CLI arguments after `vercel`, when the step has a command. */
  args?: string[];
  /** When to run the command, or how to fill in its placeholders. */
  when?: string;
}

const AFTER_PULL_REQUEST =
  'After the pull request is merged and deployed to production';

/**
 * Whether the next steps wait on a Vercel Agent pull request: the latest run
 * opened one and the API asks to review it before archiving or deleting.
 */
export function hasPendingPullRequest(cleanup: FlagCleanup): boolean {
  return Boolean(
    cleanup.run?.result?.pullRequestUrl &&
      cleanup.recommendations.some(
        recommendation =>
          recommendation.action === 'review' && !recommendation.checkId
      )
  );
}

/**
 * The CLI command for an API cleanup recommendation. The API describes each
 * step without a command, so the CLI picks one from the action and the check
 * it addresses.
 */
export function getCleanupCommand(
  recommendation: FlagCleanupRecommendation,
  {
    slug,
    state,
    checks,
    pendingPullRequest = false,
  }: {
    slug: string;
    state: string;
    checks: FlagCleanup['checks'];
    /** Archiving or deleting must wait for the agent's pull request. */
    pendingPullRequest?: boolean;
  }
): CleanupCommand {
  const flag = FLAG_SLUG_PATTERN.test(slug) ? slug : '<FLAG>';
  const evaluationsArgs = [
    'flags',
    'evaluations',
    flag,
    '--since',
    `${CLEANUP_STABLE_DAYS}d`,
    '--group-by',
    'variant',
  ];

  switch (recommendation.action) {
    case 'remove_from_code':
      return {};
    case 'start_agent_cleanup':
      return {
        args: ['flags', 'cleanup', flag, '--vercel-agent'],
        ...(recommendation.requiresConfirmation
          ? {
              when: 'Only after a human confirms cleanup despite the checks that did not pass',
            }
          : {}),
      };
    case 'archive':
      return {
        args: ['flags', 'archive', flag],
        ...(pendingPullRequest ? { when: AFTER_PULL_REQUEST } : {}),
      };
    case 'delete':
      return {
        args: ['flags', 'delete', flag],
        when: pendingPullRequest
          ? `${AFTER_PULL_REQUEST}, and only after a human approves: deletion is permanent`
          : 'Only after a human approves: deletion is permanent',
      };
    case 'wait':
      return {
        args: ['flags', 'cleanup', flag],
        ...(recommendation.after !== undefined
          ? { when: `After ${new Date(recommendation.after).toISOString()}` }
          : {}),
      };
    case 'review':
      break;
  }

  switch (recommendation.checkId) {
    case 'intent':
      return { args: ['flags', 'inspect', flag] };
    case 'configuration':
      return {
        args: [
          'flags',
          'set',
          flag,
          '--environment',
          'production',
          '--variant',
          '<VARIANT>',
        ],
        when: 'Only after a human chooses the value production keeps. Replace <VARIANT> with that variant',
      };
    case 'evaluations':
      return { args: evaluationsArgs };
    case 'deployment': {
      const deployment = checks.find(check => check.id === 'deployment');
      if (deployment?.status === 'unavailable') {
        return { args: ['flags', 'cleanup', flag] };
      }
      return {
        args:
          state === 'archived'
            ? ['flags', 'inspect', flag]
            : evaluationsArgs.concat('--group-by', 'client'),
      };
    }
    default:
      return {};
  }
}
