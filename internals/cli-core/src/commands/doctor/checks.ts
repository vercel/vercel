import { join, relative, resolve } from 'path';
import { realpath } from 'fs-extra';
import semver from 'semver';
import { getPlatformEnv } from '@vercel/build-utils';
import type { ProjectLink, Team, User } from '@vercel-internals/types';
import { fileNameSymbol } from '@vercel/client/dist/types';
import type Client from '../../util/client';
import type { VercelConfig } from '../../util/dev/types';
import getScope from '../../util/get-scope';
import getUser from '../../util/get-user';
import getTeamByIdOrSlug from '../../util/teams/get-team-by-id-or-slug';
import getTeams from '../../util/teams/get-teams';
import { resolveAppFromToken } from '../../util/app';
import { introspectToken } from '../../util/introspect-token';
import {
  CantParseJSONFile,
  InvalidToken,
  isAPIError,
  ProjectNotFound,
  TeamDeleted,
} from '../../util/errors-ts';
import { getLinkFromDir, getVercelDirectory } from '../../util/projects/link';
import { findProjectsFromPath, getRepoLink } from '../../util/link/repo';
import getProjectByIdOrName from '../../util/projects/get-project-by-id-or-name';
import readJSONFile from '../../util/read-json-file';
import { remoteText } from '../../util/output/remote-text';
import {
  getGlobalFlagsFromArgs,
  globalCliFlagTakesValue,
} from '../../util/arg-common';
import { quoteShellArg } from '../../util/pagination';
import { packageName } from '../../util/pkg-name';
import { isNativeBinaryInstall } from '../../util/native-install';
import pkg from '../../util/pkg';
import { fetchDistTags } from '../../util/get-latest-version/fetch-dist-tags.cjs';
import {
  CURL_INSTALL_COMMAND,
  getVersionContext,
  type VersionContext,
} from '../../util/version-context';
import { findPathInstalls, type PathInstall } from './installs';

export type CheckId =
  | 'cli_version'
  | 'cli_install'
  | 'installs_on_path'
  | 'login'
  | 'team'
  | 'project'
  | 'vercel_json'
  | 'vercel_status';

export type CheckStatus = 'ok' | 'warning' | 'failed' | 'skipped';

export interface NextStep {
  /** What the command does, shown above it in human output. */
  label: string;
  command: string;
  argv: string[];
}

export interface Check {
  id: CheckId;
  status: CheckStatus;
  /** One line, without a trailing period. */
  message: string;
  /**
   * More lines for people, such as a path or an error. `data` has it too.
   */
  detail?: string | string[];
  next: NextStep[];
  data: Record<string, unknown>;
}

const LATEST_VERSION_TIMEOUT_MS = 5_000;
// Detecting the package manager runs each one's CLI in turn.
const INSTALL_DETECTION_TIMEOUT_MS = 20_000;

const PACKAGE_MANAGER_NAMES = {
  npm: 'npm',
  pnpm: 'pnpm',
  yarn: 'Yarn',
  bun: 'Bun',
} as const;

function check(
  id: CheckId,
  status: CheckStatus,
  message: string,
  options: Partial<Pick<Check, 'detail' | 'next' | 'data'>> = {}
): Check {
  return {
    id,
    status,
    message,
    detail: options.detail,
    next: options.next ?? [],
    data: options.data ?? {},
  };
}

/** Context options a suggested command keeps, by their canonical names. */
const CONTEXT_OPTIONS: Record<string, string> = {
  '--cwd': '--cwd',
  '--scope': '--scope',
  '-S': '--scope',
  '--team': '--scope',
  '-T': '--scope',
  '--global-config': '--global-config',
  '-Q': '--global-config',
  '--local-config': '--local-config',
  '-A': '--local-config',
};

/** The directory, team, and config this run was given, such as `--cwd`. */
function getContextArgs(client: Client, omit: string[]): string[] {
  const args = getGlobalFlagsFromArgs(client.argv.slice(2));
  const context: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const [name, inlineValue] = args[i].split(/=(.*)/s);
    const value =
      inlineValue ??
      (globalCliFlagTakesValue(name) && !args[i + 1]?.startsWith('-')
        ? args[++i]
        : undefined);
    const canonical = CONTEXT_OPTIONS[name];
    if (canonical && !omit.includes(canonical) && value !== undefined) {
      context.push(canonical, value);
    }
  }
  return context;
}

/** A `vercel` command that keeps the context this run was given. */
function vercelStep(
  client: Client,
  label: string,
  command: string,
  { omit = [] }: { omit?: string[] } = {}
): NextStep {
  const argv = [
    packageName,
    ...command.split(' '),
    ...getContextArgs(client, omit),
  ];
  return { label, command: argv.map(quoteShellArg).join(' '), argv };
}

function errorMessage(err: unknown): string {
  return remoteText(err instanceof Error ? err.message : String(err));
}

/** The fix for an install that's broken or that `vercel upgrade` can't update. */
const CURL_INSTALL_STEP: NextStep = {
  label:
    'Install the CLI with the Vercel installer, which `vercel upgrade` can update',
  command: CURL_INSTALL_COMMAND,
  argv: ['sh', '-c', CURL_INSTALL_COMMAND],
};

/**
 * The CLI version, how it was installed, and the other installs on PATH. The
 * version needs the install, which decides where the latest version comes
 * from and whether `vercel upgrade` can update it.
 */
export async function checkCli(client: Client): Promise<Check[]> {
  const [context, npmLatest, pathInstalls] = await Promise.all([
    getVersionContext({
      signal: AbortSignal.timeout(INSTALL_DETECTION_TIMEOUT_MS),
    }).catch(() => null),
    fetchDistTags(pkg.name, { timeout: LATEST_VERSION_TIMEOUT_MS }).then(
      tags => tags?.latest
    ),
    findPathInstalls().catch(() => null),
  ]);

  let latest = npmLatest;
  if (context?.manager === 'installer') {
    // The installer releases the native package, which can trail npm.
    const { resolveLatestNativeVersion } = await import(
      '../../util/native-self-update'
    );
    latest = await resolveLatestNativeVersion({
      signal: AbortSignal.timeout(LATEST_VERSION_TIMEOUT_MS),
    }).catch(() => undefined);
  }

  // With the installer's CLI already on PATH, reinstalling doesn't help;
  // the installs check says which copies to remove instead.
  const installerOnPath = Boolean(pathInstalls?.some(i => i.installer));
  return [
    versionCheck(client, context, latest),
    await installCheck(context, installerOnPath),
    pathInstallsCheck(pathInstalls),
  ];
}

function canUpgrade(context: VersionContext | null): boolean {
  return (
    context !== null &&
    (context.manager === 'installer' || context.upgradeCommand !== undefined)
  );
}

function versionCheck(
  client: Client,
  context: VersionContext | null,
  latest: string | undefined
): Check {
  const { version } = pkg;
  const data = { version, latest: latest ?? null };

  if (!latest) {
    return check(
      'cli_version',
      'skipped',
      `${version} (couldn't check for a newer version)`,
      { data }
    );
  }

  if (
    semver.valid(version) &&
    semver.valid(latest) &&
    semver.lt(version, latest)
  ) {
    return check('cli_version', 'warning', `${latest} is available`, {
      detail: `You have ${version}`,
      // When `vercel upgrade` can't update this install, the install check
      // says what to do instead.
      next: canUpgrade(context)
        ? [vercelStep(client, `Upgrade to ${latest}`, 'upgrade')]
        : [],
      data,
    });
  }

  return check('cli_version', 'ok', `${version} (latest)`, { data });
}

/** Where this CLI runs from, so people can tell which install it is. */
async function getRunningPath(): Promise<string> {
  const path = isNativeBinaryInstall() ? process.execPath : process.argv[1];
  return realpath(path).catch(() => path);
}

async function installCheck(
  context: VersionContext | null,
  installerOnPath: boolean
): Promise<Check> {
  if (!context) {
    return check(
      'cli_install',
      'skipped',
      "Couldn't tell how this CLI was installed",
      { data: { method: null } }
    );
  }

  if (context.manager === 'installer') {
    return check('cli_install', 'ok', 'Vercel installer', {
      data: { method: 'installer', path: context.installRoot },
    });
  }

  if (context.packageManager === 'homebrew') {
    return check('cli_install', 'ok', 'Homebrew', {
      data: { method: 'homebrew' },
    });
  }

  if (context.packageManager) {
    return check(
      'cli_install',
      'ok',
      `Global ${PACKAGE_MANAGER_NAMES[context.packageManager]} install`,
      { data: { method: context.packageManager } }
    );
  }

  const path = await getRunningPath();
  return check(
    'cli_install',
    'warning',
    "`vercel upgrade` can't update this install",
    {
      detail: `Runs from ${path}`,
      next: installerOnPath ? [] : [CURL_INSTALL_STEP],
      data: { method: null, path },
    }
  );
}

/**
 * Every Vercel CLI install on PATH. With more than one, which CLI runs
 * depends on PATH order, so an upgrade can leave `vercel` on an old version.
 */
function pathInstallsCheck(installs: PathInstall[] | null): Check {
  if (!installs) {
    return check(
      'installs_on_path',
      'skipped',
      "Couldn't look for installs on PATH",
      { data: { installs: null } }
    );
  }

  const data = {
    installs: installs.map(({ path, version, installer }) => ({
      path,
      version,
      method: installer ? 'installer' : null,
    })),
  };
  if (installs.length === 0) {
    return check('installs_on_path', 'ok', 'None', { data });
  }
  if (installs.length === 1) {
    return check('installs_on_path', 'ok', 'Only one', {
      detail: installLine(installs[0]),
      data,
    });
  }

  // The copies PATH runs before the installer's, which keep `vercel` off it.
  const installerIndex = installs.findIndex(i => i.installer);
  const ahead = installerIndex > 0 ? installs.slice(0, installerIndex) : [];
  const removeLine =
    ahead.length === 1
      ? `Remove ${ahead[0].path} so \`vercel\` runs the installer's copy`
      : `Remove the ${ahead.length} installs before the installer's copy so \`vercel\` runs it`;
  return check(
    'installs_on_path',
    'warning',
    `${installs.length} installs, so \`vercel\` runs the first one`,
    {
      detail: [
        ...installs.map(installLine),
        ...(ahead.length > 0 ? [removeLine] : []),
      ],
      // Reinstalling only helps when the installer's CLI isn't on PATH.
      next: installerIndex === -1 ? [CURL_INSTALL_STEP] : [],
      data: {
        ...data,
        aheadOfInstaller: ahead.map(({ path }) => path),
      },
    }
  );
}

function installLine({ path, version }: PathInstall): string {
  return `${version ?? 'Unknown version'} at ${path}`;
}

type LocalLink =
  | { status: 'none' }
  | {
      status: 'linked';
      orgId: string;
      projectId: string;
      projectName: string | null;
      source: 'env' | 'project' | 'repo';
    }
  | { status: 'ambiguous'; projects: string[] }
  | { status: 'invalid'; message: string };

/**
 * The project this directory is linked to, read the way commands read it but
 * without asking which project when a repository link matches several.
 */
async function readLocalLink(client: Client): Promise<LocalLink> {
  const orgId = getPlatformEnv('ORG_ID');
  const projectId = getPlatformEnv('PROJECT_ID');
  if (orgId && projectId) {
    return {
      status: 'linked',
      orgId,
      projectId,
      projectName: null,
      source: 'env',
    };
  }
  if (orgId || projectId) {
    const [set, missing] = orgId
      ? ['VERCEL_ORG_ID', 'VERCEL_PROJECT_ID']
      : ['VERCEL_PROJECT_ID', 'VERCEL_ORG_ID'];
    return {
      status: 'invalid',
      message: `${set} is set without ${missing}. Set both or neither`,
    };
  }

  try {
    const link = await getLinkFromDir<ProjectLink>(
      getVercelDirectory(client.cwd)
    );
    if (link) {
      return {
        status: 'linked',
        orgId: link.orgId,
        projectId: link.projectId,
        projectName: link.projectName ?? null,
        source: 'project',
      };
    }

    const repoLink = await getRepoLink(client, client.cwd);
    if (repoLink?.repoConfig) {
      const projects = findProjectsFromPath(
        repoLink.repoConfig.projects,
        relative(repoLink.rootPath, client.cwd)
      );
      if (projects.length > 1) {
        return { status: 'ambiguous', projects: projects.map(p => p.name) };
      }
      const [project] = projects;
      const projectOrgId = project?.orgId ?? repoLink.repoConfig.orgId;
      if (project && projectOrgId) {
        return {
          status: 'linked',
          orgId: projectOrgId,
          projectId: project.id,
          projectName: project.name,
          source: 'repo',
        };
      }
    }
  } catch (err) {
    return { status: 'invalid', message: errorMessage(err) };
  }

  return { status: 'none' };
}

function tokenSourceLabel(client: Client): string {
  switch (client.authConfig.tokenSource) {
    case 'flag':
      return '--token';
    case 'env':
      return 'VERCEL_TOKEN';
    default:
      return 'saved login';
  }
}

function isSAMLError(err: unknown): err is Error & { scope?: string } {
  return isAPIError(err) && Boolean((err as { saml?: boolean }).saml);
}

/** A `--scope` that names no team or account the user can act in. */
class RequestedScopeError extends Error {
  constructor(
    readonly scope: string,
    readonly kind: 'not_found' | 'personal_account' | 'app_token',
    /** Who the login is, for the login check: a username or an app. */
    readonly principal: string
  ) {
    super(`Can't use scope ${scope}`);
  }
}

/**
 * Applies `--scope` (or `scope` in `vercel.json`) the way startup does for
 * other commands. Doctor resolves it here instead, after it turns off login
 * prompts, so a broken login is a failed check rather than a stopped run.
 */
async function applyRequestedScope(client: Client, scope: string) {
  // The user first, so a rejected token reads as a login problem.
  let user: User;
  try {
    user = await getUser(client);
  } catch (err) {
    if (!(err instanceof InvalidToken)) throw err;
    // An app token can't read the user, and it only acts in its own team.
    const token = await introspectToken(client).catch(() => null);
    const app = token ? resolveAppFromToken(token) : null;
    if (!token || !app) throw err;
    if (token.team && (token.team.id === scope || token.team.slug === scope)) {
      client.config.currentTeam = token.team.id;
      return;
    }
    throw new RequestedScopeError(scope, 'app_token', app.name ?? app.id);
  }

  // A direct lookup covers direct and virtual memberships; the team list is
  // the fallback, as at startup.
  let team: Team | undefined;
  try {
    team = await getTeamByIdOrSlug(client, scope, { useCurrentTeam: false });
  } catch (err) {
    if (isSAMLError(err)) throw err;
    team = (await getTeams(client)).find(
      t => t.id === scope || t.slug === scope
    );
  }
  if (team) {
    client.config.currentTeam = team.id;
    return;
  }

  const isUser =
    scope === user.id || scope === user.username || scope === user.email;
  if (isUser && user.version !== 'northstar') {
    delete client.config.currentTeam;
    return;
  }
  throw new RequestedScopeError(
    scope,
    isUser ? 'personal_account' : 'not_found',
    user.username
  );
}

/** Login, team, and project link, in that order, since each needs the last. */
export async function checkAccount(
  client: Client,
  requestedScope?: string
): Promise<Check[]> {
  const localLink = await readLocalLink(client);

  if (!client.authConfig.token) {
    return [
      check('login', 'failed', 'Not logged in', {
        next: [vercelStep(client, 'Log in to Vercel', 'login')],
        data: { loggedIn: false },
      }),
      check('team', 'skipped', 'Needs a login', { data: { team: null } }),
      localProjectCheck(client, localLink),
    ];
  }

  const source = tokenSourceLabel(client);
  let login: Check;
  let team: Check;
  try {
    if (requestedScope) {
      await applyRequestedScope(client, requestedScope);
    }
    const scope = await getScope(client, { chooseTeam: false });
    const name = scope.user?.username ?? scope.app?.name ?? scope.app?.id;
    login = check('login', 'ok', `${name} (${source})`, {
      data: {
        loggedIn: true,
        username: scope.user?.username ?? null,
        app: scope.app ?? null,
        source,
      },
    });
    team = teamCheck(client, scope);
  } catch (err) {
    // A user lookup that worked, or a scope error, means the login is fine
    // and only the team failed.
    const principal =
      client.user?.username ??
      (err instanceof RequestedScopeError ? err.principal : undefined);
    login = principal
      ? check('login', 'ok', `${principal} (${source})`, {
          data: {
            loggedIn: true,
            username: client.user?.username ?? null,
            source,
          },
        })
      : loginFailure(client, err, source);
    team = principal
      ? teamFailure(client, err)
      : check('team', 'skipped', 'Needs a login', { data: { team: null } });
  }

  if (login.status !== 'ok') {
    return [login, team, localProjectCheck(client, localLink)];
  }
  return [login, team, await projectCheck(client, localLink)];
}

function loginFailure(client: Client, err: unknown, source: string): Check {
  if (err instanceof InvalidToken) {
    const message =
      source === 'saved login'
        ? 'Your saved login expired or was revoked'
        : `The token from ${source} isn't valid`;
    return check('login', 'failed', message, {
      next:
        source === 'saved login'
          ? [vercelStep(client, 'Log in again', 'login')]
          : [],
      data: { loggedIn: false, source },
    });
  }
  return check('login', 'failed', "Couldn't check your login", {
    detail: errorMessage(err),
    data: { loggedIn: null, source, error: errorMessage(err) },
  });
}

function teamCheck(
  client: Client,
  scope: Awaited<ReturnType<typeof getScope>>
): Check {
  if (scope.team) {
    return check('team', 'ok', remoteText(scope.team.slug), {
      data: { team: { id: scope.team.id, slug: scope.team.slug } },
    });
  }
  if (client.isTeamUnchosen()) {
    return check('team', 'warning', 'No team chosen for this agent run', {
      detail: 'Pass --scope <TEAM> with each command',
      next: [
        vercelStep(
          client,
          'See the teams you can pass to --scope',
          'teams list'
        ),
      ],
      data: { team: null },
    });
  }
  return check('team', 'ok', 'Personal account', { data: { team: null } });
}

function teamFailure(client: Client, err: unknown): Check {
  if (err instanceof RequestedScopeError) {
    const scope = remoteText(err.scope);
    const data = { team: null, scope: err.scope };
    if (err.kind === 'app_token') {
      // An app token can't list teams, so there's no list to point to.
      return check(
        'team',
        'failed',
        `This app token only works in its own team, not ${scope}`,
        { data }
      );
    }
    return check(
      'team',
      'failed',
      err.kind === 'personal_account'
        ? `--scope ${scope} names your personal account, which can't be a scope`
        : `Can't find team ${scope}`,
      {
        next: [
          // The same --scope would fail again.
          vercelStep(client, 'See the teams you can use', 'teams list', {
            omit: ['--scope'],
          }),
        ],
        data,
      }
    );
  }
  const next = [vercelStep(client, 'Choose another team', 'teams switch')];
  if (err instanceof TeamDeleted) {
    return check('team', 'failed', "Your current team doesn't exist anymore", {
      detail: 'It was deleted, or you were removed from it',
      next,
      data: { team: { id: client.config.currentTeam ?? null } },
    });
  }
  if (isSAMLError(err)) {
    return check('team', 'failed', 'Your team needs you to log in again', {
      detail: err.scope ? `${remoteText(err.scope)} requires SAML` : undefined,
      next: [vercelStep(client, 'Log in again', 'login')],
      data: { team: { id: client.config.currentTeam ?? null } },
    });
  }
  if (isAPIError(err) && err.status === 403) {
    return check('team', 'failed', "You can't access your current team", {
      next,
      data: { team: { id: client.config.currentTeam ?? null } },
    });
  }
  return check('team', 'failed', "Couldn't check your team", {
    detail: errorMessage(err),
    data: { team: null, error: errorMessage(err) },
  });
}

/** The project check from the local link alone, without asking Vercel. */
function localProjectCheck(client: Client, link: LocalLink): Check {
  switch (link.status) {
    case 'none':
      return check('project', 'warning', "This folder isn't linked", {
        next: [vercelStep(client, 'Link it to a project', 'link')],
        data: { project: null },
      });
    case 'ambiguous':
      return check(
        'project',
        'warning',
        `${link.projects.length} linked projects match this folder`,
        {
          detail: "Run commands from a project's folder, or pass --project",
          data: {
            project: null,
            projects: link.projects.map(name => remoteText(name)),
          },
        }
      );
    case 'invalid':
      return check('project', 'failed', "Can't read the project link", {
        detail: link.message,
        data: { project: null, error: link.message },
      });
    case 'linked':
      // Only reached without a working login.
      return check('project', 'skipped', 'Needs a login', {
        detail: `Linked to ${projectLabel(link)}`,
        data: { project: linkData(link) },
      });
  }
}

function projectLabel(link: Extract<LocalLink, { status: 'linked' }>): string {
  // Both come from files a repository can ship, so neither is trusted.
  const name = remoteText(link.projectName ?? link.projectId);
  return link.source === 'env' ? `${name} (VERCEL_PROJECT_ID)` : name;
}

function linkData(link: Extract<LocalLink, { status: 'linked' }>) {
  return {
    id: link.projectId,
    name: link.projectName,
    orgId: link.orgId,
    source: link.source,
  };
}

async function projectCheck(client: Client, link: LocalLink): Promise<Check> {
  if (link.status !== 'linked') {
    return localProjectCheck(client, link);
  }

  const relink = [vercelStep(client, 'Link this folder again', 'link')];
  try {
    const project = await getProjectByIdOrName(
      client,
      link.projectId,
      link.orgId
    );
    if (project instanceof ProjectNotFound) {
      return check('project', 'failed', `Can't find ${projectLabel(link)}`, {
        detail:
          'It was deleted or moved to another team, or you lost access to it',
        next: link.source === 'env' ? [] : relink,
        data: { project: linkData(link) },
      });
    }
    const name = remoteText(project.name);
    return check(
      'project',
      'ok',
      link.source === 'env' ? `${name} (VERCEL_PROJECT_ID)` : name,
      { data: { project: { ...linkData(link), name: project.name } } }
    );
  } catch (err) {
    if (isSAMLError(err)) {
      return check('project', 'failed', "Can't check the project", {
        detail: 'Its team needs you to log in again',
        next: [vercelStep(client, 'Log in again', 'login')],
        data: { project: linkData(link) },
      });
    }
    if (isAPIError(err) && err.status === 403) {
      return check(
        'project',
        'failed',
        `You can't access ${projectLabel(link)}`,
        {
          next: link.source === 'env' ? [] : relink,
          data: { project: linkData(link) },
        }
      );
    }
    return check('project', 'failed', "Couldn't check the project", {
      detail: errorMessage(err),
      data: { project: linkData(link), error: errorMessage(err) },
    });
  }
}

/** `vercel.json` (or the `--local-config` file) parses and passes validation. */
export async function checkVercelJson(client: Client): Promise<Check> {
  const name = client.localConfigPath ?? 'vercel.json';
  const file = client.localConfigPath
    ? resolve(client.cwd, client.localConfigPath)
    : join(client.cwd, 'vercel.json');
  const config = await readJSONFile<VercelConfig>(file);

  if (config === null) {
    return check('vercel_json', 'ok', `No ${name} in this folder`, {
      data: { file: null },
    });
  }

  if (config instanceof CantParseJSONFile) {
    return check('vercel_json', 'failed', `${name} isn't valid JSON`, {
      detail: config.meta.parseErrorLocation,
      data: { file: name, error: config.meta.parseErrorLocation },
    });
  }

  // Loaded here: the schema pulls in the builders' and routing validators.
  const { validateConfig } = await import('../../util/validate-config');
  config[fileNameSymbol] = name;
  const error = validateConfig(config);
  if (error) {
    // The message starts "Invalid <name> - "; the row already names the file.
    const detail = error.message.replace(/^Invalid .+? - /, '');
    return check('vercel_json', 'failed', `${name} has an error`, {
      detail,
      data: { file: name, error: detail },
    });
  }

  return check('vercel_json', 'ok', `${name} is valid`, {
    data: { file: name },
  });
}

/** Active incidents on the public status page. */
export async function checkVercelStatus(client: Client): Promise<Check> {
  const { getStatusReport, STATUS_PAGE_HOST } = await import(
    '../health/statuspage'
  );
  let report;
  try {
    report = await getStatusReport();
  } catch {
    return check(
      'vercel_status',
      'skipped',
      `Couldn't reach ${STATUS_PAGE_HOST}`,
      { data: { incidents: null } }
    );
  }

  const active = report.incidents.filter(incident => !incident.resolvedAt);
  const data = {
    incidents: active.map(({ id, name, url }) => ({ id, name, url })),
  };
  const next = [vercelStep(client, 'See the details', 'health')];

  if (active.length > 0) {
    const count =
      active.length === 1
        ? '1 active incident'
        : `${active.length} active incidents`;
    return check('vercel_status', 'warning', count, {
      detail: active.map(incident => remoteText(incident.name)).join('; '),
      next,
      data,
    });
  }

  if (report.status.indicator !== 'none') {
    return check(
      'vercel_status',
      'warning',
      remoteText(report.status.description),
      { next, data }
    );
  }

  return check('vercel_status', 'ok', 'No active incidents', { data });
}
