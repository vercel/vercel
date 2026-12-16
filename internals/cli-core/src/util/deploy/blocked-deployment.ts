import chalk from 'chalk';
import type { Deployment } from '@vercel-internals/types';
import type Client from '../client';
import output from '../../output-manager';
import { withGlobalFlags } from '../agent-output';
import { sanitizeForTerminal } from '../connex/sanitize';
import { quoteArg } from '../flags/quote-arg';

type BlockedDeploymentFields = Pick<Deployment, 'id'> &
  Partial<
    Pick<
      Deployment,
      'readyState' | 'readyStateReason' | 'errorLink' | 'seatBlock'
    >
  >;

/** JSON `reason` for a deployment the API created as `BLOCKED`. */
export const BLOCKED_DEPLOYMENT_REASON = 'deployment_blocked';

export function isBlockedDeployment(
  deployment: Partial<Pick<Deployment, 'readyState'>> | null | undefined
): boolean {
  return deployment?.readyState === 'BLOCKED';
}

/**
 * Why the API blocked a deployment, as far as the public response says.
 * Only commit author (seat) blocks carry `seatBlock`. Every other block, such
 * as a Deployment Policy rule, a paused project, or a storage limit, only has
 * `readyStateReason` and sometimes `errorLink`, so it gets no specific fix.
 */
export type BlockKind = 'team_access' | 'commit_author' | 'other';

export function getBlockKind(deployment: BlockedDeploymentFields): BlockKind {
  switch (deployment.seatBlock?.blockCode) {
    case 'TEAM_ACCESS_REQUIRED':
      return 'team_access';
    case 'COMMIT_AUTHOR_REQUIRED':
      return 'commit_author';
    default:
      return 'other';
  }
}

/** Dashboard page where team members and their access are managed. */
export function getTeamMembersUrl(teamSlug: string | undefined) {
  return teamSlug
    ? `https://vercel.com/${encodeURIComponent(teamSlug)}/~/settings/members`
    : null;
}

function getBlockedDeploymentInviteCommand(client: Client): string {
  const teamId = client.config.currentTeam;
  return withGlobalFlags(
    client,
    `teams invite <EMAIL>${teamId ? ` --scope ${quoteArg(teamId)}` : ''}`
  );
}

/**
 * CLI copy for a blocked deployment. The API's `readyStateReason` is remote
 * text, so it never goes into this message (see `getBlockedDeploymentDetails`).
 */
export function getBlockedDeploymentMessage(
  deployment: BlockedDeploymentFields
): string {
  const causes: Record<BlockKind, string> = {
    team_access: "The commit author doesn't have access to this team.",
    commit_author:
      "Vercel couldn't match the commit author to a Vercel account.",
    other: 'Deployment was blocked.',
  };
  return `Can't build deployment ${deployment.id}. ${causes[getBlockKind(deployment)]}`;
}

/**
 * The `blocked` data of a `--json` result. Values come from the API, so they
 * stay out of `message` and `next`.
 */
export function getBlockedDeploymentDetails(
  deployment: BlockedDeploymentFields,
  teamSlug?: string
) {
  return {
    readyStateReason: deployment.readyStateReason ?? null,
    errorLink: deployment.errorLink ?? null,
    blockCode: deployment.seatBlock?.blockCode ?? null,
    teamMembersUrl:
      getBlockKind(deployment) === 'team_access'
        ? getTeamMembersUrl(teamSlug)
        : null,
  };
}

/**
 * Next steps for a blocked deployment. A blocked deployment never builds, and
 * a CLI deployment has no Git source, so `vercel redeploy` fails with
 * `deployment_can_never_deploy`; never suggest it. Only a team access block
 * suggests an invite: inviting someone can add a paid seat, and it doesn't
 * fix any other block. Without `retryCommand` (for example, in `redeploy`),
 * no deploy step is added.
 */
export function getBlockedDeploymentNext(
  client: Client,
  deployment: BlockedDeploymentFields,
  retryCommand?: string
): Array<{ command: string; when: string }> {
  const next: Array<{ command: string; when: string }> = [];
  const kind = getBlockKind(deployment);
  if (kind === 'team_access') {
    next.push({
      command: getBlockedDeploymentInviteCommand(client),
      when: 'Only after the user approves: invite the commit author to the team',
    });
  } else if (kind === 'other') {
    next.push({
      command: withGlobalFlags(client, `inspect ${deployment.id}`),
      when: 'See why the deployment was blocked',
    });
  }
  if (retryCommand) {
    const when: Record<BlockKind, string> = {
      team_access:
        'Deploy again once the commit author has team access, or from a commit by a team member',
      commit_author:
        "Deploy again once the commit author's Git account is connected to a Vercel account with access to this team, or from a commit by a team member",
      other: 'Deploy again once the cause of the block is resolved',
    };
    next.push({ command: retryCommand, when: when[kind] });
  }
  return next;
}

/** Remote text made safe to print on one terminal line. */
export function stripControlCharacters(text: string): string {
  return sanitizeForTerminal(text).replace(/[\u0000-\u001f\u007f]+/g, ' ');
}

/** Human output for a blocked deployment, on stderr. */
export function printBlockedDeployment(
  client: Client,
  deployment: BlockedDeploymentFields,
  teamSlug?: string
) {
  const { readyStateReason, errorLink, blockCode, teamMembersUrl } =
    getBlockedDeploymentDetails(deployment, teamSlug);

  output.print('\n');
  output.error(getBlockedDeploymentMessage(deployment));
  const rows: Array<[string, string]> = [];
  if (readyStateReason) {
    rows.push(['Vercel', stripControlCharacters(readyStateReason).trim()]);
  }
  if (blockCode) rows.push(['Block Code', stripControlCharacters(blockCode)]);
  if (errorLink) rows.push(['Docs', stripControlCharacters(errorLink)]);
  rows.push(['Deployment ID', deployment.id]);
  const width = Math.max(...rows.map(([label]) => label.length)) + 2;
  for (const [label, value] of rows) {
    output.print(`  ${chalk.dim(label.padEnd(width))}${value}\n`);
  }

  const kind = getBlockKind(deployment);
  if (kind === 'team_access') {
    output.print(
      `\n  A blocked deployment can't be redeployed. Give the commit author access, then deploy again:\n`
    );
    if (teamMembersUrl) output.print(`    ${teamMembersUrl}\n`);
    output.print(`    ${getBlockedDeploymentInviteCommand(client)}\n`);
  } else if (kind === 'commit_author') {
    output.print(
      `\n  A blocked deployment can't be redeployed. Connect the commit author's Git account to a Vercel account with access to this team, then deploy again, or deploy from a commit by a team member.\n`
    );
  } else {
    output.print(
      `\n  A blocked deployment can't be redeployed. Resolve the cause above${errorLink ? ' (see Docs)' : ''}, then deploy again.\n`
    );
  }
}
