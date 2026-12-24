import { getPlatformEnv } from '@vercel/build-utils';
import type Client from '../../util/client';
import getScope, { detectExplicitScope } from '../../util/get-scope';
import { resolveProjectContext } from '../../util/projects/resolve-project-context';
import { getAppTokenTeamId, resolveAppTokenScope } from '../../util/app';
import getTeamByIdOrSlug from '../../util/teams/get-team-by-id-or-slug';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { jsonNextStep } from '../../util/json-output';
import { safeSelector } from './next-steps';
import { PrivateLinkError, type Flags } from './shared';

export interface ProjectNetworking {
  id: string;
  name: string;
  accountId: string;
  staticIps?: { enabled: boolean };
  connectConfigurations?: Array<{
    connectConfigurationId: string;
    dc?: string;
  }> | null;
}

export interface Target {
  teamId: string;
  scope: 'project' | 'network';
  id: string;
  project?: ProjectNetworking;
  /** The project came from the linked directory, not argv or the environment. */
  inferred?: boolean;
}

/**
 * Resolves the team and the PrivateLink parent for a command.
 *
 * The CLI entry point has already applied `--scope` (or `vercel.json`'s
 * `scope`) to `client.config.currentTeam`, and `getScope` applies the app
 * token's team, the default team, and, when no team was given explicitly,
 * the linked directory's team, as `vercel whoami` does. This adds only what
 * PrivateLink needs on top: `VERCEL_ORG_ID` as an explicit team, a team rather
 * than a personal account, and the project or network parent.
 */
export async function resolveTarget(
  client: Client,
  flags: Flags
): Promise<Target> {
  const envTeam = getPlatformEnv('ORG_ID');
  const envProject = getPlatformEnv('PROJECT_ID');

  if (
    !flags['--network'] &&
    !flags['--project'] &&
    Boolean(envTeam) !== Boolean(envProject)
  ) {
    throw new PrivateLinkError(
      'Set both VERCEL_ORG_ID and VERCEL_PROJECT_ID, or select --project or --network.'
    );
  }

  const scopeFlag = detectExplicitScope(client);
  const appTeam = await getAppTokenTeamId(client);

  if (appTeam) {
    const selectedScope =
      flags['--scope'] ?? flags['--team'] ?? client.localConfig?.scope;

    if (
      (selectedScope && !(await resolveAppTokenScope(client, selectedScope))) ||
      (envTeam && envTeam !== appTeam)
    ) {
      throw new PrivateLinkError(
        'The selected team conflicts with the app token team.',
        { reason: AGENT_REASON.SCOPE_NOT_ACCESSIBLE }
      );
    }
  }

  if (envTeam) {
    if (scopeFlag) {
      if (client.config.currentTeam !== envTeam) {
        throw new PrivateLinkError(
          "Can't use --scope with VERCEL_ORG_ID. They name different teams. Drop --scope to use the team VERCEL_ORG_ID names, or unset it.",
          { reason: AGENT_REASON.CONFLICT, exitCode: 2 }
        );
      }
    } else if (!envTeam.startsWith('team_')) {
      throw new PrivateLinkError(
        'PrivateLink requires a team. VERCEL_ORG_ID names a personal account; select a team with --scope <TEAM>.',
        { reason: AGENT_REASON.MISSING_SCOPE, exitCode: 2 }
      );
    } else {
      client.config.currentTeam = envTeam;
    }
  }

  const explicitTeam = scopeFlag || Boolean(envTeam) || Boolean(appTeam);

  if (client.isTeamUnchosen()) {
    await client.resolveCurrentTeam({ ask: false });
  }

  if (client.isTeamUnchosen()) {
    throw new PrivateLinkError('Select a team with --scope <TEAM>.', {
      reason: AGENT_REASON.MISSING_SCOPE,
      exitCode: 2,
    });
  }

  // `--project` may name a project in the current team that the directory
  // isn't linked to, so the link's team only applies without it.
  const scoped =
    !explicitTeam && !flags['--project']
      ? await getScope(client, { chooseTeam: false, resolveLocalScope: true })
      : await getScope(client, { chooseTeam: false });

  if (!scoped.team) {
    throw new PrivateLinkError(
      'PrivateLink requires a team. Select one with --scope <TEAM>.',
      { reason: AGENT_REASON.MISSING_SCOPE, exitCode: 2 }
    );
  }

  if (flags['--network']) {
    return { scope: 'network', id: flags['--network'], teamId: scoped.team.id };
  }

  const link = await resolveProjectContext({
    client,
    projectNameOrId: flags['--project'],
    skipOwnerLookup: true,
    quiet: true,
    projectNotFoundHandling: 'return',
    allowConfigExecution: false,
  });

  if (link.status !== 'linked') {
    if (flags['--project'] || envProject) {
      const selector = safeSelector(
        flags['--project'] ?? envProject ?? '',
        '<PROJECT>'
      );

      throw new PrivateLinkError(
        `Couldn't find project ${selector} in ${safeSelector(scoped.team.slug, '<TEAM>')}.`,
        { reason: AGENT_REASON.PROJECT_NOT_FOUND }
      );
    }

    throw new PrivateLinkError(
      "Your codebase isn't linked to a project on Vercel. Select an existing project with --project <PROJECT>, or run vercel link.",
      {
        reason: AGENT_REASON.NOT_LINKED,
        next: [
          jsonNextStep(client, ['link'], 'Link this directory to a project'),
        ],
      }
    );
  }

  if (envProject && flags['--project'] && envProject !== link.project.id) {
    throw new PrivateLinkError(
      "Can't use --project with VERCEL_PROJECT_ID. They name different projects. Drop --project to use the project VERCEL_PROJECT_ID names, or unset it.",
      { reason: AGENT_REASON.CONFLICT, exitCode: 2 }
    );
  }

  if (
    (explicitTeam && link.org.id !== scoped.team.id) ||
    (appTeam && link.org.id !== appTeam)
  ) {
    throw new PrivateLinkError(
      'The selected project belongs to a different team.',
      { reason: AGENT_REASON.SCOPE_NOT_ACCESSIBLE }
    );
  }

  if (link.org.type !== 'team') {
    throw new PrivateLinkError(
      'PrivateLink requires a team. The selected project belongs to a personal account.',
      { reason: AGENT_REASON.MISSING_SCOPE, exitCode: 2 }
    );
  }

  client.config.currentTeam = link.org.id;

  return {
    scope: 'project',
    id: link.project.id,
    teamId: link.org.id,
    project: link.project,
    inferred: !flags['--project'] && !envProject,
  };
}

/** The team's slug for human copy, or its ID when the lookup fails. */
export async function teamSlug(
  client: Client,
  teamId: string
): Promise<string> {
  try {
    return (await getTeamByIdOrSlug(client, teamId)).slug || teamId;
  } catch {
    return teamId;
  }
}

/** The parent as people name it: `acme/acme-web`, or `network <ID> in acme`. */
export async function describeParent(
  client: Client,
  target: Target
): Promise<string> {
  const team = safeSelector(await teamSlug(client, target.teamId), '<TEAM>');

  return target.scope === 'project'
    ? `${team}/${safeSelector(target.project?.name ?? target.id, '<PROJECT>')}`
    : `network ${safeSelector(target.id, '<NETWORK>')} in ${team}`;
}
