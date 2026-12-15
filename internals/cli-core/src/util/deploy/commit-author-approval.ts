import output from '../../output-manager';
import type Client from '../client';
import { AGENT_REASON, AGENT_STATUS } from '../agent-output-constants';
import {
  shouldEmitNonInteractiveCommandError,
  writeActionRequired,
} from '../agent-output';
import { canPromptOnTerminal } from '../can-prompt';
import { isAPIError } from '../errors-ts';
import {
  getTeamMembersUrl,
  stripControlCharacters,
} from './blocked-deployment';
import { isPromptCanceledError } from '../input/prompt-cancellation';
import { jsonNextStep, writeJsonFailure } from '../json-output';

/**
 * The API refuses to redeploy a deployment that was blocked because its
 * commit author isn't a team member, unless the request opts in to adding the
 * author as a team member (`approveCommitAuthor=1`). Adding them takes a paid
 * seat, so the CLI asks first.
 */
export const COMMIT_AUTHOR_APPROVAL_REQUIRED =
  'commit_author_approval_required';

export const APPROVE_COMMIT_AUTHOR_FLAG = '--approve-commit-author';

/** Query parameter that opts a create-deployment request in to the approval. */
export const APPROVE_COMMIT_AUTHOR_QUERY = 'approveCommitAuthor=1';

type CommitAuthorApprovalAction =
  | 'approve_access_request'
  | 'add_member'
  | 'upgrade_viewer';

export interface CommitAuthorApproval {
  /** The API's own message, safe to print, or `null` when it sent none. */
  remoteMessage: string | null;
  action?: CommitAuthorApprovalAction;
  commitAuthor?: {
    username?: string;
    gitLogin?: string;
    gitProvider?: string;
  };
  role?: string;
  /** Whether the API says the change adds a paid seat, when it says. */
  billable?: boolean;
}

const GIT_PROVIDER_NAMES: Record<string, string> = {
  github: 'GitHub',
  gitlab: 'GitLab',
  bitbucket: 'Bitbucket',
};

/** Words for a team, an author, and a role, filled into each action's copy. */
interface Names {
  author: string;
  role: string;
  team: string;
}

/** The copy for one `action`, so each wording lives in one place. */
interface ActionCopy {
  /** What approving changes, before consent. */
  effect: (names: Names) => string;
  question: (names: Names) => string;
  /** After the approved redeploy was created. */
  receipt: (names: Names) => string;
  /** Recovery line for the rerun command, ending before `, run:`. */
  rerun: string;
  /** Recovery line for the dashboard, after `Or `. */
  members: string;
}

const ACTION_COPY: Record<CommitAuthorApprovalAction, ActionCopy> = {
  approve_access_request: {
    effect: ({ author, role, team }) =>
      `${author} has a pending request to join ${team}. Approving it adds them as a ${role}, which adds a paid seat.`,
    question: ({ author, role, team }) =>
      `Approve ${author}'s request to join ${team} as a ${role} and redeploy?`,
    receipt: ({ author, role, team }) =>
      `Approved ${author}'s request to join ${team} as a ${role}.`,
    rerun: "To approve the commit author's access request and redeploy",
    members: "approve the access request in the team's Members settings",
  },
  add_member: {
    effect: ({ author, role, team }) =>
      `${author} isn't a member of ${team}. Adding them as a ${role} adds a paid seat.`,
    question: ({ author, role, team }) =>
      `Add ${author} to ${team} as a ${role} and redeploy?`,
    receipt: ({ author, role, team }) =>
      `Added ${author} to ${team} as a ${role}.`,
    rerun: 'To add the commit author to the team and redeploy',
    members: "add the commit author in the team's Members settings",
  },
  upgrade_viewer: {
    effect: ({ author, role, team }) =>
      `${author} is a Viewer on ${team}. Changing their role to ${role} adds a paid seat.`,
    question: ({ author, role, team }) =>
      `Change ${author}'s role on ${team} to ${role} and redeploy?`,
    receipt: ({ author, role, team }) =>
      `Changed ${author}'s role on ${team} to ${role}.`,
    rerun: "To change the commit author's role and redeploy",
    members: "change the commit author's role in the team's Members settings",
  },
};

/** For an error without the author, role, or a known action. */
const GENERIC_COPY: ActionCopy = {
  effect: ({ team }) =>
    `Redeploying adds this deployment's commit author to ${team}, which may add a paid seat.`,
  question: ({ team }) =>
    `Approve the commit author and redeploy? This may add a paid seat to ${team}.`,
  receipt: ({ team }) => `Approved the commit author on ${team}.`,
  rerun: 'To approve the commit author and redeploy',
  members: "approve the commit author in the team's Members settings",
};

/** A login, username, or slug safe to print, or `undefined`. */
function remoteName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = stripControlCharacters(value).trim();
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) ? name : undefined;
}

/**
 * Reads a `commit_author_approval_required` API error. Returns `null` for any
 * other error. Fields the API leaves out or sends malformed are `undefined`.
 */
export function getCommitAuthorApproval(
  err: unknown
): CommitAuthorApproval | null {
  if (!isAPIError(err) || err.code !== COMMIT_AUTHOR_APPROVAL_REQUIRED) {
    return null;
  }
  const author =
    typeof err.commitAuthor === 'object' && err.commitAuthor !== null
      ? (err.commitAuthor as Record<string, unknown>)
      : {};
  const username = remoteName(author.username);
  const gitLogin = remoteName(author.gitLogin);
  const gitProvider =
    typeof author.gitProvider === 'string' &&
    author.gitProvider in GIT_PROVIDER_NAMES
      ? author.gitProvider
      : undefined;
  const remoteMessage =
    typeof err.serverMessage === 'string'
      ? stripControlCharacters(err.serverMessage).trim()
      : '';
  return {
    remoteMessage: remoteMessage || null,
    action:
      typeof err.action === 'string' && err.action in ACTION_COPY
        ? (err.action as CommitAuthorApprovalAction)
        : undefined,
    commitAuthor:
      username || gitLogin ? { username, gitLogin, gitProvider } : undefined,
    role:
      typeof err.role === 'string' && /^[A-Z][A-Z_]*$/.test(err.role)
        ? err.role
        : undefined,
    billable: typeof err.billable === 'boolean' ? err.billable : undefined,
  };
}

/**
 * `GitHub user octocat (Vercel user octo)`, or `undefined` when unknown.
 *
 * Only a person at a terminal sees which Vercel account a Git login belongs
 * to. Output that can land in CI or agent logs (`linkAccounts: false`) names
 * the Git login alone, which the commit already shows.
 */
function describeCommitAuthor(
  { commitAuthor }: CommitAuthorApproval,
  linkAccounts: boolean
): string | undefined {
  const { gitLogin, username, gitProvider } = commitAuthor ?? {};
  if (gitLogin) {
    const provider = gitProvider
      ? `${GIT_PROVIDER_NAMES[gitProvider]} user `
      : '';
    const vercelUser =
      linkAccounts && username && username !== gitLogin
        ? ` (Vercel user ${username})`
        : '';
    return `${provider}${gitLogin}${vercelUser}`;
  }
  return linkAccounts && username ? `Vercel user ${username}` : undefined;
}

/** `DEVELOPER` → `Developer`. */
function formatRole(role: string): string {
  return role
    .toLowerCase()
    .split('_')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * The copy for this error, with its names filled in. `linkAccounts` is for a
 * person at a terminal; see {@link describeCommitAuthor}.
 */
function getCopy(
  approval: CommitAuthorApproval,
  teamSlug: string | undefined,
  linkAccounts: boolean
) {
  const author = describeCommitAuthor(approval, linkAccounts);
  const team = remoteName(teamSlug) ?? 'the team';
  const { action, role } = approval;
  const structured = Boolean(author && action && role);
  const copy = structured && action ? ACTION_COPY[action] : GENERIC_COPY;
  const names: Names = {
    author: author ?? 'the commit author',
    role: role ? formatRole(role) : 'Developer',
    team,
  };
  return {
    effect: copy.effect(names),
    question: copy.question(names),
    receipt: copy.receipt(names),
    rerun: copy.rerun,
    members: copy.members,
    // The API's message explains what the structured fields would have.
    remoteMessage: structured ? null : approval.remoteMessage,
  };
}

/**
 * The API refused the redeploy because adding the commit author to the team
 * needs consent (it adds a paid seat). Asks on a terminal, defaulting to No.
 * Non-interactive runs, agents, and `--json` never approve: they fail with
 * the command that approves and the dashboard alternative.
 *
 * Returns `'approved'` to send the request again with the approval, or the
 * exit code to return.
 */
export async function askToApproveCommitAuthor(
  client: Client,
  {
    approval,
    deploymentId,
    teamSlug,
    rerunArgs,
    json,
  }: {
    approval: CommitAuthorApproval;
    deploymentId: string;
    teamSlug: string | undefined;
    /** The redeploy as typed, without global options or the approval. */
    rerunArgs: string[];
    json: boolean;
  }
): Promise<'approved' | number> {
  // Everything but the terminal prompt can end up in CI or agent logs.
  const copy = getCopy(approval, teamSlug, false);
  const rerun = jsonNextStep(client, [
    ...rerunArgs,
    APPROVE_COMMIT_AUTHOR_FLAG,
  ]);
  const membersUrl = getTeamMembersUrl(teamSlug);
  const headline = `Can't redeploy ${deploymentId} without ${APPROVE_COMMIT_AUTHOR_FLAG} in non-interactive mode.`;
  const details = [
    `  ${copy.effect}`,
    ...(copy.remoteMessage ? [`  Vercel: ${copy.remoteMessage}`] : []),
  ].join('\n');

  const actionRequired = {
    status: AGENT_STATUS.ACTION_REQUIRED,
    reason: AGENT_REASON.CONFIRMATION_REQUIRED,
    message: headline,
    userActionRequired: true,
    hint: 'Show the user what this does (data.effects) and run next[] only after they approve.',
    next: [
      {
        ...rerun,
        when: 'Only after a human approves: add the commit author to the team, which adds a paid seat',
      },
    ],
    data: {
      effects: [copy.effect],
      action: approval.action ?? null,
      commitAuthor: approval.commitAuthor?.gitLogin
        ? {
            gitLogin: approval.commitAuthor.gitLogin,
            gitProvider: approval.commitAuthor.gitProvider ?? null,
          }
        : null,
      role: approval.role ?? null,
      // The API's message names the Vercel account. Only send it when the
      // structured fields can't explain the error on their own.
      remoteMessage: copy.remoteMessage,
      teamMembersUrl: membersUrl,
    },
  };

  if (json) {
    return writeJsonFailure(client, actionRequired, 2);
  }

  // Agents, CI, and `--non-interactive` get the same document as other
  // non-interactive stops (for example `missing_scope`), not only prose.
  if (shouldEmitNonInteractiveCommandError(client)) {
    writeActionRequired(client, actionRequired);
    return 2;
  }

  const recoveryFor = ({ rerun: rerunLine, members }: typeof copy) =>
    [
      `  ${rerunLine}, run:`,
      `    ${rerun.command}`,
      membersUrl
        ? `  Or ${members}, then redeploy:\n    ${membersUrl}`
        : `  Or ${members}, then redeploy.`,
    ].join('\n');

  if (!canPromptOnTerminal(client)) {
    output.error(`${headline}\n${details}\n\n${recoveryFor(copy)}`);
    return 2;
  }

  // The person deciding sees which Vercel account takes the seat.
  const terminalCopy = getCopy(approval, teamSlug, true);
  const recovery = recoveryFor(terminalCopy);
  output.print(
    `${terminalCopy.effect}\n${
      terminalCopy.remoteMessage
        ? `Vercel: ${terminalCopy.remoteMessage}\n`
        : ''
    }`
  );
  let confirmed = false;
  try {
    confirmed = await client.withEscapePromptCancellation(() =>
      client.input.confirm(terminalCopy.question, false)
    );
  } catch (err: unknown) {
    if (!isPromptCanceledError(err)) {
      throw err;
    }
  }
  if (!confirmed) {
    output.print(`Canceled. No deployment was created.\n\n${recovery}\n`);
    return 130;
  }
  return 'approved';
}

/**
 * Says who was added once the approved redeploy was created. Names the
 * Vercel account only for a person at a terminal, not in CI or agent logs.
 */
export function printCommitAuthorApprovalReceipt(
  client: Client,
  approval: CommitAuthorApproval,
  teamSlug: string | undefined
): void {
  const { receipt } = getCopy(approval, teamSlug, canPromptOnTerminal(client));
  output.print(`${receipt}\n`);
}
