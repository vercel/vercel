import { relative } from 'path';
import { getPlatformEnv } from '@vercel/build-utils';
import type Client from './client';
import type { Org, Team, User } from '@vercel-internals/types';
import { parseArguments } from './get-args';
import getUser from './get-user';
import getTeamByIdOrSlug from './teams/get-team-by-id-or-slug';
import { InvalidToken, TeamDeleted, UserUnavailable } from './errors-ts';
import {
  getLinkFromDir,
  getVercelDirectory,
  isOwnerLookupUnavailableError,
} from './projects/link';
import { getRepoLink, findProjectsFromPath } from './link/repo';
import type { RepoProjectsConfig } from './link/repo';
import output from '../output-manager';
import { outputAgentError } from './agent-output';
import { AGENT_REASON } from './agent-output-constants';
import { introspectToken } from './introspect-token';
import type { TokenIntrospectionResponse } from './introspect-token';
import {
  type App,
  assertOrgIdMatchesAppTeam,
  getOrgSlug,
  resolveAppFromToken,
} from './app';
import { getCachedTeamSlug, setCachedTeamSlug } from './teams/team-name-cache';

export interface ScopeContext {
  org: Org;
  contextName: string;
  user: User | null;
  team: Team | null;
  app: App | null;
  /**
   * The team that's globally selected (via `vc switch` or as the northstar
   * default), before any local project-link overrides are applied. This will
   * differ from `team` when a linked project forces a different scope.
   */
  globalTeam: Team | null;
  linkedRepo: {
    repoConfig: RepoProjectsConfig;
    rootPath: string;
  } | null;
  isCrossTeamRepo: boolean;
  localOrgId: string | undefined;
  scopeMismatch: boolean;
  explicitScopeProvided: boolean;
}

interface BasicScopeContext {
  contextName: string;
  user: User | null;
  team: Team | null;
  app: App | null;
}

/**
 * Who the token acts as: a user, an app, or neither. A token that is neither
 * (`resourceScoped`) can't read the user or its team, such as a project-only
 * token. It acts in the team the command names, or the API infers the team
 * from the token.
 */
interface Principal {
  user: User | null;
  app: App | null;
  token: TokenIntrospectionResponse | null;
  resourceScoped?: boolean;
}

interface GetScopeOptions {
  getTeam?: boolean;
  resolveLocalScope?: boolean;
  /**
   * `false` leaves an agent run without a team instead of asking for one, for
   * commands that only report the scope (`whoami`).
   */
  chooseTeam?: boolean;
  /**
   * For an app token that may act in its team but not read it (without
   * `read:team`), uses the team token introspection reports (its ID, slug and
   * name, if allowed) instead of failing. The team has no billing or
   * membership, so only commands that report the scope should opt in.
   */
  allowOwnerLookupFallback?: boolean;
}

interface GetScopeWithLocalScopeOptions extends GetScopeOptions {
  resolveLocalScope: true;
}

interface GetScopeWithoutLocalScopeOptions extends GetScopeOptions {
  resolveLocalScope?: false;
}

export default function getScope(
  client: Client,
  opts: GetScopeWithLocalScopeOptions
): Promise<ScopeContext>;
export default function getScope(
  client: Client,
  opts?: GetScopeWithoutLocalScopeOptions
): Promise<BasicScopeContext>;
export default async function getScope(
  client: Client,
  opts: GetScopeOptions = {}
): Promise<BasicScopeContext | ScopeContext> {
  const { user, app, token, resourceScoped } = await getPrincipal(client);

  // Runs that ignore the saved team never fall back to the default team
  // either; see `Client.chooseTeam`.
  const defaultTeamId =
    user?.version === 'northstar' && !client.ignoresSavedTeam
      ? user.defaultTeamId
      : undefined;
  const appTeamId = !user && app ? token?.team?.id : undefined;

  if (!user && app && opts.getTeam === false) {
    throw new Error(`App principal scope resolution requires a team lookup.`);
  }

  // App tokens are bound to their introspected team. Make that team the
  // effective request scope so subsequent API calls include the correct
  // `teamId`, and so a stale team from the user's global config cannot win.
  // Runs that ignore the saved team fail on a `VERCEL_ORG_ID` naming another
  // team, as `Client.chooseTeam` does.
  if (!user && app) {
    if (client.ignoresSavedTeam && appTeamId) {
      assertOrgIdMatchesAppTeam(client, appTeamId);
    }
    if (appTeamId) {
      assertScopeMatchesAppTeam(client, appTeamId);
    }
    client.config.currentTeam = appTeamId;
  }

  // A Northstar user has no usable personal scope, so their default team is the
  // effective scope. The default is only persisted to `currentTeam` at login
  // (see `updateCurrentTeamAfterLogin`), which means on any invocation where
  // `currentTeam` isn't set we would otherwise resolve the default team for
  // *display* but send requests with no `teamId` — silently scoping API calls
  // to the (resource-less) personal account while the UI claims the team. Apply
  // the default here so the effective request scope matches what we report.
  if (!client.config.currentTeam && defaultTeamId) {
    client.config.currentTeam = defaultTeamId;
  }

  // A run with no team chooses one now, so the scope reported matches the
  // requests that follow.
  if (client.isTeamUnchosen()) {
    await client.chooseTeam({ ask: opts.chooseTeam !== false });
  }

  // A token that can't read the user may not read its team either, so its
  // team is only named: by `--scope`, `VERCEL_ORG_ID` or the link.
  if (resourceScoped && !client.config.currentTeam) {
    client.config.currentTeam = await getLocalTeamId(client);
  }

  const teamId = client.config.currentTeam || defaultTeamId;
  const team = resourceScoped
    ? getUnreadableTeam(teamId)
    : teamId && opts.getTeam !== false
      ? await getTeam(client, teamId).catch((err: unknown) => {
          const appTeam = token?.team;
          if (
            opts.allowOwnerLookupFallback &&
            !user &&
            app &&
            appTeam?.id === teamId &&
            isOwnerLookupUnavailableError(err)
          ) {
            output.debug(`Can't read team ${teamId}; using its token's team`);
            return {
              id: appTeam.id,
              slug: appTeam.slug || appTeam.id,
              name: appTeam.name,
            } as Team;
          }
          throw err;
        })
      : null;

  // A link to a personal account can still name the scope.
  if (opts.resolveLocalScope && resourceScoped && !team) {
    return resolveLocalScopeContext(client, {
      user,
      app,
      team,
      resourceScoped,
    });
  }

  // With no team named, a token that can't read the user acts where the API
  // puts it, which for a project-only token is its project's team.
  const contextName =
    team?.slug ||
    user?.username ||
    user?.email ||
    (resourceScoped ? "the token's team" : undefined);
  if (!contextName) {
    throw new Error(`Unable to determine context name`);
  }

  if (!opts.resolveLocalScope) {
    return { contextName, team, user, app };
  }

  return resolveLocalScopeContext(client, { user, app, team, resourceScoped });
}

/**
 * Fails when `--scope` or `vercel.json` names a team other than the app
 * token's own, as startup does for a slug, instead of quietly using the
 * token's team. Startup applies a team ID without looking it up.
 */
function assertScopeMatchesAppTeam(client: Client, appTeamId: string): void {
  const scopeTeamId = client.config.currentTeam;
  if (
    !scopeTeamId ||
    scopeTeamId === appTeamId ||
    !hasExplicitScopeValue(client)
  ) {
    return;
  }

  const message = `This token only works with team ${appTeamId}, but --scope or vercel.json names a different team.`;
  outputAgentError(client, {
    status: 'error',
    reason: AGENT_REASON.SCOPE_NOT_ACCESSIBLE,
    message,
  });
  throw new Error(message);
}

/**
 * A team the token may act in but not read, named by its ID, or by a
 * `--scope` slug startup couldn't resolve, which requests send as it is.
 */
function getUnreadableTeam(teamId: string | undefined): Team | null {
  return teamId ? ({ id: teamId, slug: teamId } as Team) : null;
}

/** The team `VERCEL_ORG_ID` or the directory's link names, if it's a team. */
async function getLocalTeamId(client: Client): Promise<string | undefined> {
  const orgId = getPlatformEnv('ORG_ID') ?? (await getLocalOrgId(client));
  return orgId?.startsWith('team_') ? orgId : undefined;
}

/**
 * Resolves only the display name of the current scope. When the directory is
 * not linked and the current team's slug was saved by an earlier run, this
 * makes no API requests: the team id is already known, the slug is only shown
 * to the user, and the command's own request is still authorized by the API.
 * Every other case falls back to `getScope` and saves the slug it finds.
 *
 * With `allowOwnerLookupFallback`, a token that may act in the current team
 * but not read it (an app token without `read:team`) gets the slug token
 * introspection reports for that team, or else the team ID.
 */
export async function getContextName(
  client: Client,
  opts: { resolveLocalScope?: boolean; allowOwnerLookupFallback?: boolean } = {}
): Promise<string> {
  const teamId = client.config.currentTeam;
  const cachedSlug =
    teamId && !client.authConfig.tokenSource
      ? getCachedTeamSlug(client.config, teamId)
      : undefined;

  if (
    cachedSlug &&
    !(opts.resolveLocalScope && (await hasLocalScope(client)))
  ) {
    output.debug(`Using saved name "${cachedSlug}" for team ${teamId}`);
    return cachedSlug;
  }

  let scope: BasicScopeContext;
  try {
    scope = opts.resolveLocalScope
      ? await getScope(client, { resolveLocalScope: true })
      : await getScope(client);
  } catch (err: unknown) {
    // `getScope` has applied the token's team by the time the team lookup is
    // refused, so `currentTeam` is the team the command's requests go to.
    const currentTeam = client.config.currentTeam;
    if (
      opts.allowOwnerLookupFallback &&
      currentTeam &&
      isOwnerLookupUnavailableError(err)
    ) {
      // Introspection may still report the token's team slug.
      output.debug(`Can't read team ${currentTeam}; using its token's name`);
      return getOrgSlug(client, { id: currentTeam });
    }
    throw err;
  }

  const { contextName, team } = scope;

  if (team && !client.authConfig.tokenSource) {
    setCachedTeamSlug(client, team.id, team.slug);
  }

  return contextName;
}

/**
 * True when a project or repository link in the current directory could
 * change the scope, or needs `getScope` to warn about it.
 */
async function hasLocalScope(client: Client): Promise<boolean> {
  if (detectExplicitScope(client)) {
    return false;
  }

  const { localOrgId, isCrossTeamRepo } = await findLocalLink(client);
  return Boolean(localOrgId) || isCrossTeamRepo;
}

/**
 * Resolves the authenticated principal: the user for a personal token, the
 * app (from token introspection) for an app token, or neither for a valid
 * token that may not read the user (`UserUnavailable`), such as a
 * project-only token. An introspection failure is never fatal for a valid
 * user token, and rejected credentials or any other `getUser` failure
 * surface.
 */
async function getPrincipal(client: Client): Promise<Principal> {
  try {
    return { user: await getUser(client), app: null, token: null };
  } catch (err: unknown) {
    if (!(err instanceof InvalidToken)) {
      throw err;
    }

    const token = await introspectToken(client).catch(() => null);
    const app = token ? resolveAppFromToken(token) : null;
    if (app) {
      return { user: null, app, token };
    }
    if (err instanceof UserUnavailable) {
      output.debug("The token can't read the user; using the team it names");
      return { user: null, app: null, token: null, resourceScoped: true };
    }
    throw err;
  }
}

async function resolveLocalScopeContext(
  client: Client,
  {
    user,
    app,
    team,
    resourceScoped,
  }: {
    user: User | null;
    app: App | null;
    team: Team | null;
    resourceScoped?: boolean;
  }
): Promise<ScopeContext> {
  // `VERCEL_ORG_ID` outranks the link for runs that ignore the saved team, as
  // `Client.chooseTeam` resolves it.
  const explicitScopeProvided =
    detectExplicitScope(client) ||
    (client.ignoresSavedTeam && Boolean(getPlatformEnv('ORG_ID')));
  const globalTeamId = client.config.currentTeam;

  const { localOrgId, linkedRepo, isCrossTeamRepo } =
    await findLocalLink(client);

  // An app principal is authorized for the team bound to its token. Local
  // project metadata must not move requests into a different team.
  const isAppPrincipal = !user && Boolean(app);
  const effectiveLocalOrgId = isAppPrincipal ? undefined : localOrgId;

  const scopeMismatch = Boolean(
    effectiveLocalOrgId && globalTeamId && globalTeamId !== effectiveLocalOrgId
  );

  if (
    !isAppPrincipal &&
    !explicitScopeProvided &&
    !effectiveLocalOrgId &&
    isCrossTeamRepo
  ) {
    output.warn(
      `This repository has projects across multiple teams. ` +
        `Use \`--scope\` to specify which team, or \`cd\` into a project directory.`
    );
  }

  const resolvedTeam =
    !explicitScopeProvided && effectiveLocalOrgId
      ? await applyLocalOrg(client, effectiveLocalOrgId, resourceScoped)
      : team;

  const { org, contextName } = resourceScoped
    ? resolveUnreadableOrg(resolvedTeam, effectiveLocalOrgId)
    : resolveOrg(resolvedTeam, user);

  return {
    org,
    contextName,
    user,
    team: resolvedTeam,
    app,
    globalTeam: team,
    linkedRepo,
    isCrossTeamRepo,
    localOrgId: effectiveLocalOrgId,
    scopeMismatch,
    explicitScopeProvided,
  };
}

/**
 * Applies a locally-linked org as the effective scope and returns its team,
 * or null when the local org is a personal account.
 */
async function applyLocalOrg(
  client: Client,
  localOrgId: string,
  resourceScoped?: boolean
): Promise<Team | null> {
  client.config.currentTeam = localOrgId.startsWith('team_')
    ? localOrgId
    : undefined;

  if (resourceScoped) {
    return getUnreadableTeam(client.config.currentTeam);
  }
  return client.config.currentTeam
    ? await getTeamByIdOrSlug(client, client.config.currentTeam)
    : null;
}

async function getTeam(client: Client, teamId: string): Promise<Team> {
  const team = await getTeamByIdOrSlug(client, teamId);

  if (!team) {
    throw new TeamDeleted();
  }

  return team;
}

export function resolveOrg(
  team: Team | null,
  user: User | null
): { org: Org; contextName: string } {
  if (team) {
    return {
      org: { type: 'team', id: team.id, slug: team.slug },
      contextName: team.slug,
    };
  }

  if (user) {
    return {
      org: { type: 'user', id: user.id, slug: user.username },
      contextName: user.username || user.email,
    };
  }

  throw new Error(
    `Unable to determine scope: no team or personal account is available for this token. ` +
      `Use \`--scope\` to specify a team.`
  );
}

/**
 * The scope of a token that can't read the user: its team, or a personal
 * account a link names by ID.
 */
function resolveUnreadableOrg(
  team: Team | null,
  localOrgId: string | undefined
): { org: Org; contextName: string } {
  if (team) {
    return resolveOrg(team, null);
  }
  if (localOrgId) {
    return {
      org: { type: 'user', id: localOrgId, slug: localOrgId },
      contextName: localOrgId,
    };
  }
  throw new UserUnavailable();
}

interface LocalLink {
  localOrgId: string | undefined;
  linkedRepo: ScopeContext['linkedRepo'];
  isCrossTeamRepo: boolean;
}

type ProjectLink = { orgId: string; projectId: string };
type RepoLink = Awaited<ReturnType<typeof getRepoLink>>;

/** The team or account the directory's project or repository link uses. */
export async function getLocalOrgId(
  client: Client
): Promise<string | undefined> {
  return (await findLocalLink(client)).localOrgId;
}

async function findLocalLink(client: Client): Promise<LocalLink> {
  const [projectLink, repoLink] = await Promise.all([
    findProjectLink(client),
    findRepoLink(client),
  ]);

  return {
    localOrgId: findLocalOrgId(client.cwd, projectLink, repoLink),
    linkedRepo: repoLink?.repoConfig
      ? { repoConfig: repoLink.repoConfig, rootPath: repoLink.rootPath }
      : null,
    isCrossTeamRepo: detectCrossTeamRepo(repoLink?.repoConfig),
  };
}

async function findProjectLink(client: Client): Promise<ProjectLink | null> {
  try {
    return await getLinkFromDir<ProjectLink>(getVercelDirectory(client.cwd));
  } catch (_error) {
    return null;
  }
}

async function findRepoLink(client: Client): Promise<RepoLink | null> {
  try {
    return await getRepoLink(client, client.cwd);
  } catch (_error) {
    return null;
  }
}

function findLocalOrgId(
  cwd: string,
  projectLink: ProjectLink | null,
  repoLink: RepoLink | null
): string | undefined {
  if (projectLink) {
    return projectLink.orgId;
  }

  if (repoLink?.repoConfig) {
    return findRepoOrgId(repoLink.repoConfig, relative(repoLink.rootPath, cwd));
  }

  return undefined;
}

function findRepoOrgId(
  repoConfig: RepoProjectsConfig,
  pathFromRepoRoot: string
): string | undefined {
  const matchedProjects = findProjectsFromPath(
    repoConfig.projects,
    pathFromRepoRoot
  );
  const projects =
    matchedProjects.length === 0 && pathFromRepoRoot === ''
      ? repoConfig.projects
      : matchedProjects;
  const orgIds = new Set(projects.map(p => p.orgId ?? repoConfig.orgId ?? ''));

  if (orgIds.size !== 1) {
    return undefined;
  }

  const [orgId] = orgIds;
  return orgId || undefined;
}

export function applyScopeFromLink(client: Client, link: { org: Org }): void {
  const localOrgId = link.org.id;
  const globalTeamId = client.config.currentTeam;

  const scopeMismatch = Boolean(globalTeamId && globalTeamId !== localOrgId);

  if (scopeMismatch) {
    output.warn(
      `This directory is linked to a project under a different team than your current scope. ` +
        `Using the linked project's team. To change, run \`vc link\`.`
    );
  }

  client.config.currentTeam = localOrgId.startsWith('team_')
    ? localOrgId
    : undefined;
}

/** Whether the command line itself passes `--scope` or `--team`. */
export function scopeFlagPassed(argv: string[]): boolean {
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--') {
      break;
    }
    if (
      arg === '--scope' ||
      arg === '--team' ||
      arg.startsWith('--scope=') ||
      arg.startsWith('--team=') ||
      arg === '-S' ||
      arg === '-T' ||
      isGroupedScopeFlag(argv, index)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * A group of short options such as `-yS acme` selects a scope when `-S` or
 * `-T` ends the group and a value follows it. An empty or missing value
 * selects nothing.
 */
export function isGroupedScopeFlag(argv: string[], index: number): boolean {
  const value = argv[index + 1];
  return (
    /^-[A-Za-z]+[ST]$/.test(argv[index]) &&
    argv[index].length > 2 &&
    value !== undefined &&
    value !== '' &&
    !value.startsWith('-')
  );
}

export function detectExplicitScope(client: Client): boolean {
  return scopeFlagPassed(client.argv) || Boolean(client.localConfig?.scope);
}

/**
 * Whether `--scope`, `--team`, or a `scope` in `vercel.json` selects a team
 * or an account. An empty `--scope` selects nothing, because the entry point
 * ignores it.
 */
export function hasExplicitScopeValue(client: Client): boolean {
  if (client.localConfig?.scope) {
    return true;
  }
  if (!scopeFlagPassed(client.argv)) {
    return false;
  }
  const { flags } = parseArguments(
    client.argv.slice(2),
    {},
    { permissive: true }
  );
  return Boolean(flags['--scope'] || flags['--team']);
}

function detectCrossTeamRepo(
  repoConfig: RepoProjectsConfig | undefined
): boolean {
  if (!repoConfig?.projects || repoConfig.projects.length < 2) {
    return false;
  }

  const orgIds = new Set<string>();
  for (const project of repoConfig.projects) {
    const orgId = project.orgId ?? repoConfig.orgId;
    if (orgId) {
      orgIds.add(orgId);
    }
  }
  return orgIds.size > 1;
}
