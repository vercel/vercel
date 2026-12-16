import chalk from 'chalk';
import { isErrnoException } from '@vercel/error-utils';
import type Client from '../../util/client';
import output from '../../output-manager';
import { ensureLink } from '../../util/link/ensure-link';
import getScope, { detectExplicitScope } from '../../util/get-scope';
import { getOrCreateDeploymentProtectionToken } from './bypass-token';
import { getLinkedProject } from '../../util/projects/link';
import { getDeploymentUrlById } from './deployment-url';
import type {
  Deployment,
  Project,
  ProjectLinked,
} from '@vercel-internals/types';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { help } from '../help';
import { getCommandName } from '../../util/pkg-name';
import type { Command } from '../help';
import type arg from 'arg';
import { getDeploymentAccounts, resolveDeployment } from './resolve-deployment';
import { isAPIError } from '../../util/errors-ts';
import { redactCurlArgs } from './utils';

export interface DeploymentUrlOptions {
  deploymentFlag?: string;
  protectionBypassFlag?: string;
  autoConfirm?: boolean;
  resolveProjectForTrace?: boolean;
}

export interface DeploymentUrlResult {
  fullUrl: string;
  deploymentProtectionToken: string | null;
  link: ProjectLinked | null;
}

export interface CommandSetupResult {
  path: string;
  isFullUrl: boolean;
  deploymentFlag?: string;
  protectionBypassFlag?: string;
  toolFlags: string[];
  yes: boolean;
  trace: boolean;
  json: boolean;
}

export interface CommandTelemetryClient {
  trackCliArgumentPath(path: string | undefined): void;
  trackCliOptionDeployment(deploymentId: string | undefined): void;
  trackCliOptionProtectionBypass(secret: string | undefined): void;
}

function looksLikeHostname(path: string): boolean {
  const firstSegment = path.split('/')[0];
  return firstSegment.includes('.') && !firstSegment.startsWith('.');
}

function orgFromOwner(id: string, slug = id): ProjectLinked['org'] {
  return { type: id.startsWith('team_') ? 'team' : 'user', id, slug };
}

const VC_STRING_FLAGS = new Set(['--deployment', '--protection-bypass']);
// `--token` authenticated the CLI; curl has no such option, and its value
// must not reach curl or the debug output.
const VC_IGNORED_STRING_FLAGS = new Set(['--scope', '--team', '--token', '-t']);
// curl has no `--debug`, so it is always the root CLI's. The short `-d` stays
// curl's `--data`.
const VC_IGNORED_BOOLEAN_FLAGS = new Set(['--debug']);
const VC_BOOLEAN_FLAGS = new Set(['--yes', '--help', '--trace', '--json']);

function flagName(arg: string): string {
  const eqIdx = arg.indexOf('=');
  return eqIdx === -1 ? arg : arg.slice(0, eqIdx);
}

function flagValue(args: string[], index: number): string | undefined {
  const arg = args[index];
  const eqIdx = arg.indexOf('=');
  if (eqIdx !== -1) {
    return arg.slice(eqIdx + 1);
  }

  const next = args[index + 1];
  return next && !next.startsWith('-') ? next : undefined;
}

function getCurlLikeArgs(rawArgs: string[], commandName: string): string[] {
  if (rawArgs[0] === commandName) {
    return rawArgs.slice(1);
  }

  // The root CLI permits --scope/--team, --token and --debug before the
  // command token.
  // Skip only those known prefixes; other global-flag interactions are outside
  // this command's parser and curl's short flags must remain untouched.
  let commandIndex = 0;
  while (commandIndex < rawArgs.length) {
    const arg = rawArgs[commandIndex];
    if (VC_IGNORED_BOOLEAN_FLAGS.has(flagName(arg))) {
      commandIndex++;
      continue;
    }
    if (!VC_IGNORED_STRING_FLAGS.has(flagName(arg))) {
      break;
    }

    commandIndex++;
    if (!arg.includes('=') && commandIndex < rawArgs.length) {
      commandIndex++;
    }
  }

  return rawArgs[commandIndex] === commandName
    ? rawArgs.slice(commandIndex + 1)
    : [...rawArgs];
}

export function parseCurlLikeArgs(
  rawArgs: string[],
  commandName: string
): {
  target?: string;
  deployment?: string;
  protectionBypass?: string;
  yes: boolean;
  help: boolean;
  trace: boolean;
  json: boolean;
  toolFlags: string[];
} {
  const result = {
    target: undefined as string | undefined,
    deployment: undefined as string | undefined,
    protectionBypass: undefined as string | undefined,
    yes: false,
    help: false,
    trace: false,
    json: false,
    toolFlags: [] as string[],
  };
  const args = getCurlLikeArgs(rawArgs, commandName);
  const separatorIndex = args.indexOf('--');
  const beforeSeparator =
    separatorIndex === -1 ? args : args.slice(0, separatorIndex);
  const afterSeparator =
    separatorIndex === -1 ? [] : args.slice(separatorIndex + 1);

  for (let i = 0; i < beforeSeparator.length; i++) {
    const arg = beforeSeparator[i];
    const name = flagName(arg);

    if (VC_STRING_FLAGS.has(name)) {
      const value = flagValue(beforeSeparator, i);
      if (!arg.includes('=') && value !== undefined) {
        i++;
      }
      if (name === '--deployment') {
        result.deployment = value;
      } else {
        result.protectionBypass = value;
      }
      continue;
    }

    // These flags are parsed and applied by the root CLI. Consume them here
    // so they do not leak into the underlying curl invocation.
    if (VC_IGNORED_BOOLEAN_FLAGS.has(name)) {
      continue;
    }
    if (VC_IGNORED_STRING_FLAGS.has(name)) {
      const value = flagValue(beforeSeparator, i);
      if (!arg.includes('=') && value !== undefined) {
        i++;
      }
      continue;
    }

    if (VC_BOOLEAN_FLAGS.has(name)) {
      if (name === '--yes') {
        result.yes = true;
      } else if (name === '--trace') {
        result.trace = true;
      } else if (name === '--json') {
        result.json = true;
      } else {
        result.help = true;
      }
      continue;
    }

    if (!result.target && name === '--url') {
      const value = flagValue(beforeSeparator, i);
      if (!arg.includes('=') && value !== undefined) {
        i++;
      }
      result.target = value;
      continue;
    }

    if (!result.target && !arg.startsWith('-')) {
      result.target = arg;
    } else {
      result.toolFlags.push(arg);
    }
  }

  result.toolFlags.push(...afterSeparator);
  return result;
}

/**
 * Shared setup logic for curl-like commands
 * Handles argument parsing, validation, help, and telemetry
 */
export function setupCurlLikeCommand(
  client: Client,
  command: Command,
  telemetryClient: CommandTelemetryClient,
  options: { allowFullUrl?: boolean; args?: string[] } = {}
): CommandSetupResult | number {
  const { print } = output;

  if (options.allowFullUrl) {
    const parsed = parseCurlLikeArgs(
      options.args ?? client.argv.slice(2),
      command.name
    );

    if (parsed.help) {
      print(
        help(command, { stream: client.stderr, columns: client.stderr.columns })
      );
      return 0;
    }

    const path = parsed.target;

    telemetryClient.trackCliArgumentPath(path);

    if (parsed.deployment) {
      telemetryClient.trackCliOptionDeployment(parsed.deployment);
    }

    if (parsed.protectionBypass) {
      telemetryClient.trackCliOptionProtectionBypass(parsed.protectionBypass);
    }

    if (!path) {
      output.error(
        `${getCommandName(`${command.name} <url|path>`)} requires a URL or API path (e.g., 'https://example.vercel.app/api/hello' or '/api/hello')`
      );
      print(
        help(command, { stream: client.stderr, columns: client.stderr.columns })
      );
      return 2;
    }

    let isFullUrl = path.startsWith('http://') || path.startsWith('https://');
    if (!isFullUrl && looksLikeHostname(path)) {
      isFullUrl = true;
    }

    output.debug(
      `${command.name} options (${parsed.toolFlags.length} args): ${JSON.stringify(redactCurlArgs(parsed.toolFlags))}`
    );

    return {
      path: isFullUrl && !path.startsWith('http') ? `https://${path}` : path,
      isFullUrl,
      deploymentFlag: parsed.deployment,
      protectionBypassFlag: parsed.protectionBypass,
      toolFlags: parsed.toolFlags,
      yes: parsed.yes,
      trace: parsed.trace,
      json: parsed.json,
    };
  }

  let parsedArgs = null;

  const flagsSpecification = getFlagsSpecification(command.options) as arg.Spec;

  try {
    parsedArgs = parseArguments(client.argv.slice(2), flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const { flags } = parsedArgs;

  if (parsedArgs.flags['--help']) {
    print(
      help(command, { stream: client.stderr, columns: client.stderr.columns })
    );
    return 0;
  }

  // Remove command name from the args list
  if (parsedArgs.args[0] === command.name) {
    parsedArgs.args.shift();
  }

  const separatorIndex = process.argv.indexOf('--');
  const path = parsedArgs.args[0];

  telemetryClient.trackCliArgumentPath(path);

  const deploymentFlag = flags['--deployment'];
  if (deploymentFlag) {
    telemetryClient.trackCliOptionDeployment(deploymentFlag);
  }

  const protectionBypassFlag = flags['--protection-bypass'];
  if (protectionBypassFlag) {
    telemetryClient.trackCliOptionProtectionBypass(protectionBypassFlag);
  }

  if (!path || path === '--' || path.startsWith('-')) {
    if (options.allowFullUrl) {
      output.error(
        `${getCommandName(`${command.name} <url|path>`)} requires a URL or API path (e.g., 'https://example.vercel.app/api/hello' or '/api/hello')`
      );
    } else {
      output.error(
        `${getCommandName(`${command.name} <path>`)} requires an API path (e.g., '/' or '/api/hello' or 'api/hello')`
      );
    }
    print(
      help(command, { stream: client.stderr, columns: client.stderr.columns })
    );
    return 1;
  }

  let isFullUrl = path.startsWith('http://') || path.startsWith('https://');
  if (!isFullUrl && looksLikeHostname(path)) {
    isFullUrl = true;
  }

  if (isFullUrl && !options.allowFullUrl) {
    output.error(
      `The <path> argument must be a relative API path (e.g., '/' or '/api/hello'), not a full URL.`
    );
    output.print(
      `To target a specific deployment within the currently linked project, use the --deployment <id|url> option.`
    );
    print(
      help(command, { stream: client.stderr, columns: client.stderr.columns })
    );
    return 1;
  }

  const toolFlags =
    separatorIndex !== -1 ? process.argv.slice(separatorIndex + 1) : [];
  output.debug(
    `${command.name} options (${toolFlags.length} args): ${JSON.stringify(redactCurlArgs(toolFlags))}`
  );

  return {
    path: isFullUrl && !path.startsWith('http') ? `https://${path}` : path,
    isFullUrl,
    deploymentFlag,
    protectionBypassFlag,
    toolFlags,
    yes: !!flags['--yes'],
    trace: !!flags['--trace'],
    json: !!flags['--json'],
  };
}

// Only trust a parsed host that matches the URL's authority, which is what curl uses.
function requestHost(url: string): string | null {
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(url)?.[1];
  if (!authority) return null;
  try {
    const parsed = new URL(url);
    return parsed.hostname === authority.toLowerCase() ? parsed.hostname : null;
  } catch {
    return null;
  }
}

async function resolveProjectFromUrl(
  client: Client,
  host: string
): Promise<ProjectLinked | null> {
  try {
    const deployment = await resolveDeployment(client, host);
    if (deployment) {
      const link = await linkFromDeployment(client, deployment);
      if (link) return link;
    }
  } catch (err) {
    output.debug(`Deployment lookup failed for ${host}: ${err}`);
    if (isAPIError(err) && err.status === 429) return null;
  }

  try {
    const aliasUrl = `/now/aliases/${encodeURIComponent(host)}`;
    try {
      const alias = await client.fetch<{
        projectId?: string;
        ownerId?: string;
      }>(aliasUrl, {
        useCurrentTeam: false,
        ...(detectExplicitScope(client)
          ? { accountId: client.config.currentTeam }
          : {}),
      });
      if (alias.projectId && alias.ownerId) {
        const project = await client.fetch<Project>(
          `/v9/projects/${encodeURIComponent(alias.projectId)}`,
          { accountId: alias.ownerId }
        );
        return {
          status: 'linked',
          project,
          org: orgFromOwner(alias.ownerId),
        };
      }
    } catch (err) {
      output.debug(`User alias lookup failed for ${host}: ${err}`);
    }

    for (const accountId of await getDeploymentAccounts(client)) {
      try {
        const alias = await client.fetch<{
          projectId?: string;
          ownerId?: string;
        }>(aliasUrl, { accountId });
        const projectId = alias.projectId;
        const ownerId = alias.ownerId || accountId;
        if (projectId) {
          const project = await client.fetch<Project>(
            `/v9/projects/${encodeURIComponent(projectId)}`,
            { accountId: ownerId }
          );
          return {
            status: 'linked',
            project,
            org: orgFromOwner(ownerId),
          };
        }
      } catch (err) {
        output.debug(`Alias lookup failed for ${host} in ${accountId}: ${err}`);
      }
    }
  } catch (err) {
    output.debug(`Team lookup failed for ${host}: ${err}`);
  }

  return null;
}

export async function getFullUrlAndToken(
  client: Client,
  fullUrl: string,
  protectionBypassFlag?: string
): Promise<{
  fullUrl: string;
  deploymentProtectionToken: string | null;
  link: ProjectLinked | null;
}> {
  if (protectionBypassFlag) {
    return {
      fullUrl,
      deploymentProtectionToken: omitBypassOnPlainHttp(
        fullUrl,
        protectionBypassFlag
      ),
      link: null,
    };
  }

  if (process.env.VERCEL_AUTOMATION_BYPASS_SECRET) {
    const secret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
    if (await isEnvironmentSecretBoundTo(client, fullUrl, secret)) {
      output.debug('Using protection bypass secret from environment variable');
      return {
        fullUrl,
        deploymentProtectionToken: secret,
        link: null,
      };
    }
    output.warn(
      'Not sending VERCEL_AUTOMATION_BYPASS_SECRET: the URL is not an HTTPS deployment or alias of the project that owns it.'
    );
    return {
      fullUrl,
      deploymentProtectionToken: null,
      link: null,
    };
  }

  let url: URL;
  try {
    url = new URL(fullUrl);
  } catch {
    return { fullUrl, deploymentProtectionToken: null, link: null };
  }

  const link = await resolveProjectFromUrl(client, url.hostname);
  let deploymentProtectionToken: string | null = null;

  if (link && isHttpsUrl(fullUrl)) {
    try {
      deploymentProtectionToken = await getOrCreateDeploymentProtectionToken(
        client,
        link,
        { readinessUrl: url.href }
      );
    } catch (err) {
      output.debug(`Failed to get deployment protection bypass token: ${err}`);
    }
  }

  return {
    fullUrl: url.href,
    deploymentProtectionToken,
    link,
  };
}

/** Shape a deployment's owning project as a ProjectLinked. Returns null when
 *  the deployment carries no project/owner ids; throws only if the project
 *  fetch itself fails. */
async function linkFromDeployment(
  client: Client,
  deployment: Deployment
): Promise<ProjectLinked | null> {
  if (!deployment.projectId || !deployment.ownerId) return null;
  const project = await client.fetch<Project>(
    `/v9/projects/${encodeURIComponent(deployment.projectId)}`,
    { accountId: deployment.ownerId }
  );
  return { status: 'linked', project, org: orgFromOwner(deployment.ownerId) };
}

/** Resolve the owning project for an explicit --deployment target, warning
 *  (and returning null) when it can't be resolved so the request proceeds
 *  without an automatic bypass token. */
async function resolveTargetProject(
  client: Client,
  deployment: Deployment,
  deploymentFlag: string
): Promise<ProjectLinked | null> {
  try {
    const link = await linkFromDeployment(client, deployment);
    if (!link) {
      output.warn(
        `Deployment "${deploymentFlag}" is missing project metadata; proceeding without an automatic protection bypass token.`
      );
    }
    return link;
  } catch (err) {
    output.debug(`Failed to resolve deployment project: ${err}`);
    output.warn(
      `Failed to load project for deployment "${deploymentFlag}"; proceeding without an automatic protection bypass token.`
    );
    return null;
  }
}

/** Deployment lookup that returns null (and logs) instead of throwing. */
async function tryGetDeployment(
  client: Client,
  selector: string
): Promise<Deployment | null> {
  try {
    return await resolveDeployment(client, selector);
  } catch (err) {
    output.debug(`Failed to resolve deployment: ${err}`);
    return null;
  }
}

/** Best-effort project link from a selector, for --trace context only. Any
 *  failure (lookup or project fetch) resolves to null. */
async function tryLinkFromSelector(
  client: Client,
  selector: string
): Promise<ProjectLinked | null> {
  try {
    const deployment = await resolveDeployment(client, selector);
    return deployment ? await linkFromDeployment(client, deployment) : null;
  } catch (err) {
    output.debug(`Failed to resolve trace project context: ${err}`);
    return null;
  }
}

/** The cwd-linked project, or null when unlinked/unreadable. */
async function getLinkedProjectOrNull(
  client: Client
): Promise<ProjectLinked | null> {
  try {
    const linked = await getLinkedProject(client, { cwd: client.cwd });
    return linked.status === 'linked' ? linked : null;
  } catch (err) {
    output.debug(`Failed to load linked project: ${err}`);
    return null;
  }
}

function hasAutomationBypassToken(project: Project): boolean {
  return Object.values(project.protectionBypass ?? {}).some(
    token => token.scope === 'automation-bypass'
  );
}

function isHttpsUrl(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

function omitBypassOnPlainHttp(
  fullUrl: string,
  token: string | null
): string | null {
  if (token && !isHttpsUrl(fullUrl)) {
    output.warn(
      'Not sending the protection bypass secret over a non-HTTPS URL.'
    );
    return null;
  }
  return token;
}

/** A secret only bypasses protection on the project that stores it. */
async function isEnvironmentSecretBoundTo(
  client: Client,
  fullUrl: string,
  secret: string
): Promise<boolean> {
  if (!isHttpsUrl(fullUrl)) return false;

  const host = requestHost(fullUrl);
  if (!host) return false;

  const link = await resolveProjectFromUrl(client, host);
  return (
    link !== null &&
    link.project.protectionBypass?.[secret]?.scope === 'automation-bypass'
  );
}

/**
 * Shared logic for curl-like commands to get deployment URL and protection token
 */
export async function getDeploymentUrlAndToken(
  client: Client,
  commandName: string,
  path: string,
  options: DeploymentUrlOptions
): Promise<DeploymentUrlResult | number> {
  const {
    deploymentFlag,
    protectionBypassFlag,
    autoConfirm,
    resolveProjectForTrace,
  } = options;
  const environmentProtectionBypass =
    deploymentFlag && !protectionBypassFlag
      ? process.env.VERCEL_AUTOMATION_BYPASS_SECRET || undefined
      : undefined;
  const suppliedProtectionBypass = deploymentFlag
    ? (protectionBypassFlag ?? environmentProtectionBypass)
    : protectionBypassFlag;

  let link: ProjectLinked | null = null;
  let createProtectionBypassIfMissing = !deploymentFlag;
  let baseUrl: string;

  if (deploymentFlag) {
    const isDirectUrl =
      deploymentFlag.startsWith('http://') ||
      deploymentFlag.startsWith('https://') ||
      deploymentFlag.includes('vercel.app');
    // A URL/host --deployment is resolved here via getDeploymentUrlById with no
    // network fetch. A bare id is left null and resolved later, alongside the
    // project/bypass-token lookup.
    const requestedBaseUrl = isDirectUrl
      ? await getDeploymentUrlById(client, deploymentFlag)
      : null;
    // Prefix a bare deployment id with `dpl_`; pass URLs/prefixed ids through.
    const deploymentSelector =
      deploymentFlag.includes('.') || deploymentFlag.startsWith('dpl_')
        ? deploymentFlag
        : `dpl_${deploymentFlag}`;

    if (suppliedProtectionBypass !== undefined) {
      // Token already in hand, so we only need a URL. The project is looked up
      // purely to scope a --trace session; a miss there falls back to the
      // cwd-linked project and never fails the request.
      baseUrl =
        requestedBaseUrl ??
        (await getDeploymentUrlById(client, deploymentFlag)) ??
        '';
      if (!baseUrl) {
        output.error(`No deployment found for ID "${deploymentFlag}"`);
        return 1;
      }
      if (resolveProjectForTrace) {
        link =
          (await tryLinkFromSelector(client, deploymentSelector)) ??
          (await getLinkedProjectOrNull(client));
      }
    } else {
      // No token: the lookup is load-bearing — it resolves the project the
      // token is sourced from, and its url is the fallback target when
      // --deployment wasn't a direct URL.
      const deployment = await tryGetDeployment(client, deploymentSelector);

      baseUrl =
        requestedBaseUrl ??
        (deployment?.url ? `https://${deployment.url}` : '');
      if (!baseUrl) {
        output.error(`No deployment found for ID "${deploymentFlag}"`);
        return 1;
      }

      if (!deployment) {
        output.warn(
          `Could not resolve project information for deployment "${deploymentFlag}"; proceeding without an automatic protection bypass token.`
        );
      } else {
        link = await resolveTargetProject(client, deployment, deploymentFlag);
        // Allow creating a secret only when the explicit target IS the linked
        // project — never mint one on a project selected by --deployment.
        if (link && !hasAutomationBypassToken(link.project)) {
          const linked = await getLinkedProjectOrNull(client);
          createProtectionBypassIfMissing =
            linked?.project.id === link.project.id;
        }
      }
    }
  } else {
    try {
      await getScope(client);
    } catch (err: unknown) {
      if (
        isErrnoException(err) &&
        (err.code === 'NOT_AUTHORIZED' || err.code === 'TEAM_DELETED')
      ) {
        output.error(err.message);
        return 1;
      }
      throw err;
    }

    // No explicit --deployment: target the linked project. `ensureLink` may
    // return a numeric exit code (aborted link / recoverable error), surfaced
    // as-is.
    let ensuredLink;
    try {
      ensuredLink = await ensureLink(commandName, client, client.cwd, {
        autoConfirm,
      });
    } catch (err: unknown) {
      if (isErrnoException(err) && err.code === 'NOT_AUTHORIZED') {
        output.error(err.message);
        return 1;
      }

      throw err;
    }

    if (typeof ensuredLink === 'number') {
      return ensuredLink;
    }

    link = ensuredLink;
    // The project `ensureLink` fetched carries the production alias and the
    // latest deployments. A project created while linking may have neither,
    // so only then re-read the link for them.
    let { project } = ensuredLink;
    if (!project.targets && !project.latestDeployments) {
      const linkedProject = await getLinkedProject(client, { cwd: client.cwd });
      if (linkedProject.status !== 'linked') {
        output.error('This command requires a linked project. Please run:');
        output.print('  vercel link');
        return 1;
      }

      if (!linkedProject.project || !linkedProject.org) {
        output.error('Failed to get project information');
        return 1;
      }

      project = linkedProject.project;
    }

    const preferredAlias = project.targets?.production?.alias?.[0];
    const backupAlias = project.latestDeployments?.[0]?.url;
    const target = preferredAlias || backupAlias;
    if (!target) {
      throw new Error('No deployment URL found for the project');
    }
    baseUrl = `https://${target}`;
  }

  const fullUrl = `${baseUrl}${path.startsWith('/') ? path : `/${path}`}`;

  output.debug(`${chalk.cyan('Target URL:')} ${chalk.bold(fullUrl)}`);

  // Get or create protection bypass secret
  let deploymentProtectionToken: string | null =
    suppliedProtectionBypass ?? null;

  if (
    suppliedProtectionBypass === undefined &&
    link?.project.id &&
    isHttpsUrl(fullUrl)
  ) {
    try {
      deploymentProtectionToken = await getOrCreateDeploymentProtectionToken(
        client,
        link,
        {
          createIfMissing: createProtectionBypassIfMissing,
          readinessUrl: fullUrl,
        }
      );
    } catch (err) {
      output.error(
        `Failed to get deployment protection bypass token: ${err instanceof Error ? err.message : String(err)}`
      );
      return 1;
    }
  }

  if (environmentProtectionBypass) {
    if (
      !(await isEnvironmentSecretBoundTo(
        client,
        fullUrl,
        environmentProtectionBypass
      ))
    ) {
      output.warn(
        'Not sending VERCEL_AUTOMATION_BYPASS_SECRET: the URL is not an HTTPS deployment or alias of the project that owns it.'
      );
      deploymentProtectionToken = null;
    }
  } else {
    deploymentProtectionToken = omitBypassOnPlainHttp(
      fullUrl,
      deploymentProtectionToken
    );
  }

  return {
    fullUrl,
    deploymentProtectionToken,
    link,
  };
}
