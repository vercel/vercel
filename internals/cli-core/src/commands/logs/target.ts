import { relative } from 'path';
import { getPlatformEnv } from '@vercel/build-utils';
import type Client from '../../util/client';
import output from '../../output-manager';
import getDeployment from '../../util/get-deployment';
import getScope, { detectExplicitScope } from '../../util/get-scope';
import { assertOrgIdMatchesAppTeam, getAppTokenTeam } from '../../util/app';
import {
  DeploymentNotFound,
  DeploymentPermissionDenied,
  InvalidDeploymentId,
  ProjectNotFound,
} from '../../util/errors-ts';
import { findProjectsFromPath, getRepoLink } from '../../util/link/repo';
import getProjectByIdOrName from '../../util/projects/get-project-by-id-or-name';
import { resolveProjectCwd } from '../../util/projects/find-project-root';
import {
  getLinkFromDir,
  getProjectLink,
  getVercelDirectory,
} from '../../util/projects/link';
import getTeamByIdOrSlug from '../../util/teams/get-team-by-id-or-slug';
import { getCommandName } from '../../util/pkg-name';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { remoteText } from '../../util/output/remote-text';

export interface LogsTargetNames {
  /** Team slug for display; the team ID when the slug is unavailable. */
  readonly teamLabel: string;
  /** Omitted for team-wide (`--all`) queries. */
  readonly projectName?: string;
}

export interface LogsTarget {
  readonly teamId: string;
  /** Omitted for team-wide (`--all`) queries. */
  readonly projectId?: string;
  readonly deploymentId?: string;
  /**
   * Looks up the team and project names for display. When the query was
   * planned without a project lookup, this is that lookup: a missing project
   * comes back as the same error an up-front lookup reports. Throws on other
   * API errors. Calls share one lookup.
   */
  readonly names: () => Promise<LogsTargetNames | LogsTargetError>;
  /** The project wasn't looked up yet: `names()` checks it. */
  readonly deferredLookup: boolean;
}

export interface LogsTargetError {
  readonly error: string;
  readonly exitCode: number;
  /** Stable reason code for the JSON error document. */
  readonly reason: string;
}

export type LogsTargetResult =
  | { readonly target: LogsTarget }
  | LogsTargetError;

interface LinkIds {
  readonly orgId: string;
  readonly projectId: string;
}

type LinkResult = { readonly link: LinkIds | null } | LogsTargetError;

const NOT_LINKED_MESSAGE = `Your codebase isn't linked to a project on Vercel. Run ${getCommandName(
  'link'
)}, select a project with --scope <team> --project <name>, or pass --scope <team> --all for team-wide logs.`;

function fail(reason: string, error: string, exitCode = 1): LogsTargetError {
  return { error, exitCode, reason };
}

/**
 * Reads the link without fetching anything. `VERCEL_ORG_ID` and
 * `VERCEL_PROJECT_ID` take precedence over local link files, matching
 * `getLinkedProject()`.
 *
 * An explicit `--project` first selects its own entry in the link, so a
 * repository link with several projects resolves to that project's team.
 * Without a match, the directory's link still supplies the team.
 */
async function readLink(client: Client, project?: string): Promise<LinkResult> {
  const orgId = getPlatformEnv('ORG_ID');
  const projectId = getPlatformEnv('PROJECT_ID');
  if (orgId && projectId) {
    return { link: { orgId, projectId } };
  }
  if (orgId || projectId) {
    const present = orgId ? '`VERCEL_ORG_ID`' : '`VERCEL_PROJECT_ID`';
    const missing = orgId ? '`VERCEL_PROJECT_ID`' : '`VERCEL_ORG_ID`';
    return fail(
      AGENT_REASON.INVALID_CONFIGURATION,
      `You specified ${present} but you forgot to specify ${missing}. You need to specify both to select a custom project.`
    );
  }

  const path = await resolveProjectCwd(client.cwd);
  if (project) {
    const selected = await getProjectLink(client, path, project, true);
    if (selected) {
      return {
        link: { orgId: selected.orgId, projectId: selected.projectId },
      };
    }
  }
  const link = await getProjectLink(client, path);
  return {
    link: link ? { orgId: link.orgId, projectId: link.projectId } : null,
  };
}

export async function teamLabel(
  client: Client,
  teamId: string
): Promise<string> {
  try {
    const team = await getTeamByIdOrSlug(client, teamId, {
      useCurrentTeam: false,
    });
    return remoteText(team.slug || teamId);
  } catch (err) {
    output.debug(`Could not fetch team ${remoteText(teamId)}: ${err}`);
    return remoteText(teamId);
  }
}

function isTeamId(ownerId: string): boolean {
  return ownerId.startsWith('team_');
}

const PERSONAL_ACCOUNT_MESSAGE =
  'Logs are available for team-owned projects only. Select a team with --scope <team>.';

const TEAM_REQUIRED_MESSAGE =
  'Team-wide logs require a team. Select a team with --scope <team>.';

/**
 * Reads the team ID from an app token, `VERCEL_ORG_ID`, or a local
 * project/repository link without prompting. Returns an error when a
 * repository link spans multiple teams.
 */
async function readLocalTeam(
  client: Client
): Promise<
  { readonly orgId: string | null; readonly slug?: string } | LogsTargetError
> {
  // An app token is bound to its team, which nothing local may override.
  // A conflicting `VERCEL_ORG_ID` fails, as `--scope` does.
  const appTeam = await getAppTokenTeam(client);
  if (appTeam?.id) {
    assertOrgIdMatchesAppTeam(client, appTeam.id);
    return { orgId: appTeam.id, slug: appTeam.slug };
  }

  const envOrgId = getPlatformEnv('ORG_ID');
  if (envOrgId) {
    return { orgId: envOrgId };
  }

  const path = client.cwd;
  try {
    const projectLink = await getLinkFromDir<{ orgId?: string }>(
      getVercelDirectory(path)
    );
    if (projectLink?.orgId) {
      return { orgId: projectLink.orgId };
    }
  } catch {
    // Missing or unreadable project.json; fall through to repo link.
  }

  try {
    const repoLink = await getRepoLink(client, path);
    const repoConfig = repoLink?.repoConfig;
    if (repoLink && repoConfig) {
      const pathFromRoot = relative(repoLink.rootPath, path);
      const matchedProjects = findProjectsFromPath(
        repoConfig.projects,
        pathFromRoot
      );
      const projects =
        matchedProjects.length > 0 ? matchedProjects : repoConfig.projects;
      const orgIds = new Set(
        projects.map(p => p.orgId ?? repoConfig.orgId ?? '').filter(Boolean)
      );
      if (orgIds.size === 1) {
        return { orgId: [...orgIds][0] };
      }
      if (orgIds.size > 1) {
        return fail(
          AGENT_REASON.MISSING_SCOPE,
          'This repository has projects across multiple teams. Select a team with --scope <team>.'
        );
      }
    }
  } catch {
    // Missing or unreadable repo.json; fall through to run team.
  }

  return { orgId: null };
}

/**
 * Resolves the team and project to query.
 *
 * An explicit team (`--scope`, `--team`, or local config scope) takes
 * precedence over the linked owner; otherwise the link supplies the team.
 * With `all`, no project is selected and unlinked directories fall back to
 * the run's team (app token team, current team, default team, or an agent's
 * sole team). Otherwise an explicit deployment or project replaces the linked
 * project.
 */
export async function resolveLogsTarget(
  client: Client,
  {
    all = false,
    project: projectOption,
    deployment: deploymentOption,
    deploymentFromArgument = false,
    quiet = false,
  }: {
    all?: boolean;
    project?: string;
    deployment?: string;
    /** The deployment came from the deprecated positional argument. */
    deploymentFromArgument?: boolean;
    quiet?: boolean;
  }
): Promise<LogsTargetResult> {
  const spinner = (message: string) => {
    if (!quiet) output.spinner(message, 1000);
  };
  const explicitScope = detectExplicitScope(client);
  const explicitTeamId = explicitScope ? client.config.currentTeam : undefined;
  if (explicitScope && !explicitTeamId) {
    return fail(
      AGENT_REASON.MISSING_SCOPE,
      all ? TEAM_REQUIRED_MESSAGE : PERSONAL_ACCOUNT_MESSAGE
    );
  }

  if (all) {
    client.filesystemOnlyRepoDiscovery = true;
    let teamId = explicitTeamId;
    let resolvedTeamSlug: string | undefined;
    if (!teamId) {
      const localTeam = await readLocalTeam(client);
      if ('error' in localTeam) {
        return localTeam;
      }
      teamId = localTeam.orgId ?? undefined;
      resolvedTeamSlug = localTeam.slug;
    }
    if (!teamId) {
      const scope = await getScope(client, {
        chooseTeam: false,
        allowOwnerLookupFallback: true,
      });
      teamId = scope.team?.id ?? (client.config.currentTeam || undefined);
      resolvedTeamSlug = scope.team?.slug || undefined;
    }
    if (!teamId || !isTeamId(teamId)) {
      return fail(AGENT_REASON.MISSING_SCOPE, TEAM_REQUIRED_MESSAGE);
    }

    client.config.currentTeam = teamId;
    let labelPromise: Promise<string> | undefined;
    const getLabel = () =>
      (labelPromise ??= resolvedTeamSlug
        ? Promise.resolve(remoteText(resolvedTeamSlug))
        : teamLabel(client, teamId));
    if (!quiet) getLabel();

    return {
      target: {
        teamId,
        names: async () => ({
          teamLabel: remoteText(await getLabel()),
        }),
        deferredLookup: false,
      },
    };
  }

  const replacesLinkedProject = Boolean(projectOption || deploymentOption);
  let link: LinkIds | null = null;
  if (!(explicitTeamId && replacesLinkedProject)) {
    const linkResult = await readLink(client, projectOption);
    if ('error' in linkResult) {
      return linkResult;
    }
    link = linkResult.link;
  }

  const teamId = explicitTeamId ?? link?.orgId;
  if (!teamId) {
    return fail(AGENT_REASON.NOT_LINKED, NOT_LINKED_MESSAGE);
  }
  if (!isTeamId(teamId)) {
    return fail(AGENT_REASON.MISSING_SCOPE, PERSONAL_ACCOUNT_MESSAGE);
  }

  if (!replacesLinkedProject) {
    if (!link) {
      return fail(AGENT_REASON.NOT_LINKED, NOT_LINKED_MESSAGE);
    }
    if (link.orgId !== teamId) {
      const [requested, linked] = await Promise.all([
        teamLabel(client, teamId),
        teamLabel(client, link.orgId),
      ]);
      return fail(
        AGENT_REASON.TARGET_CONFLICT,
        `This directory is linked to a project in team ${linked}, but ${requested} was selected.\n` +
          `Select a project in ${requested} with --project <name>, use --all for team-wide logs, select the linked team with --scope ${linked}, or run ${getCommandName(
            'link'
          )} to relink.`
      );
    }
  }

  // Lookups below (deployment, project) run in the selected team.
  client.config.currentTeam = teamId;
  // The team slug is only displayed, so nothing waits for it before the
  // query. Human output prints it, so it starts right away there.
  let labelPromise: Promise<string> | undefined;
  const getLabel = () => (labelPromise ??= teamLabel(client, teamId));
  if (!quiet) getLabel();

  let deploymentId: string | undefined;
  let deploymentProjectId: string | undefined;
  if (deploymentOption) {
    spinner(`Resolving deployment "${deploymentOption}"`);
    try {
      // The context name only labels errors, and those are reported below.
      const deployment = await getDeployment(client, teamId, deploymentOption);
      deploymentId = deployment.id;
      deploymentProjectId = deployment.projectId;
    } catch (err) {
      if (
        err instanceof DeploymentNotFound ||
        err instanceof DeploymentPermissionDenied
      ) {
        return fail(
          AGENT_REASON.NOT_FOUND,
          `Deployment not found: ${deploymentOption} under ${await getLabel()}`
        );
      }
      if (err instanceof InvalidDeploymentId) {
        return fail(
          AGENT_REASON.NOT_FOUND,
          `Invalid deployment ID or URL: ${deploymentOption}`
        );
      }
      throw err;
    } finally {
      output.stopSpinner();
    }
    if (!deploymentProjectId) {
      return fail(
        AGENT_REASON.NOT_FOUND,
        `Deployment ${deploymentOption} is not associated with a project.`
      );
    }
  }

  const projectIdOrName =
    projectOption ?? deploymentProjectId ?? link?.projectId;
  if (!projectIdOrName) {
    return fail(AGENT_REASON.NOT_LINKED, NOT_LINKED_MESSAGE);
  }

  const lookupProject = async (): Promise<
    { readonly project: { id: string; name: string } } | LogsTargetError
  > => {
    const project = await getProjectByIdOrName(client, projectIdOrName, teamId);
    if (project instanceof ProjectNotFound) {
      const label = await getLabel();
      if (!projectOption && !deploymentProjectId) {
        return fail(
          AGENT_REASON.PROJECT_NOT_FOUND,
          `The linked project ${projectIdOrName} was not found under ${label}. Run ${getCommandName(
            'link'
          )} to relink, or select a project with --project <name>.`
        );
      }
      return fail(
        AGENT_REASON.PROJECT_NOT_FOUND,
        `Project not found: ${projectIdOrName} under ${label}`
      );
    }
    if (deploymentProjectId && project.id !== deploymentProjectId) {
      const deploymentInput = deploymentFromArgument
        ? 'the deployment argument'
        : '--deployment';
      return fail(
        AGENT_REASON.TARGET_CONFLICT,
        `Deployment ${deploymentOption} does not belong to project ${project.name}. Remove ${deploymentInput} or --project.`
      );
    }
    return { project };
  };

  // A project ID goes straight to the query: the API rejects one the team
  // can't read, and the caller then looks the project up for the error. A
  // name must be resolved first, and `--project` with `--deployment` must be
  // checked against the deployment.
  if (
    projectIdOrName.startsWith('prj_') &&
    !(projectOption && deploymentProjectId)
  ) {
    let namesPromise: Promise<LogsTargetNames | LogsTargetError> | undefined;
    const names = () =>
      (namesPromise ??= Promise.all([lookupProject(), getLabel()]).then(
        ([lookup, teamLabel]) =>
          'error' in lookup
            ? lookup
            : { teamLabel, projectName: lookup.project.name }
      ));
    return {
      target: {
        teamId,
        projectId: projectIdOrName,
        deploymentId,
        names,
        deferredLookup: true,
      },
    };
  }

  spinner('Retrieving project…');
  let lookup: Awaited<ReturnType<typeof lookupProject>>;
  try {
    lookup = await lookupProject();
  } finally {
    output.stopSpinner();
  }
  if ('error' in lookup) {
    return lookup;
  }
  const { project } = lookup;
  return {
    target: {
      teamId,
      projectId: project.id,
      deploymentId,
      names: async () => ({
        teamLabel: await getLabel(),
        projectName: project.name,
      }),
      deferredLookup: false,
    },
  };
}
