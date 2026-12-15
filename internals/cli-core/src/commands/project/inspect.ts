import chalk from 'chalk';
import { getPlatformEnv } from '@vercel/build-utils';
import { frameworkList } from '@vercel/frameworks';
import { getCommandName } from '../../util/pkg-name';
import { ProjectInspectTelemetryClient } from '../../util/telemetry/commands/project/inspect';
import output from '../../output-manager';
import { inspectSubcommand } from './command';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import getProjectByCwdOrLink from '../../util/projects/get-project-by-cwd-or-link';
import { formatProject } from '../../util/projects/format-project';
import { formatSandboxRegionList } from '../../util/projects/sandbox-config';
import stamp from '../../util/output/stamp';
import getTeamByIdOrSlug from '../../util/teams/get-team-by-id-or-slug';
import formatDate from '../../util/format-date';
import type Client from '../../util/client';
import { exitWithNonInteractiveError } from '../../util/agent-output';
import { validateJsonOutput } from '../../util/output-format';
import type { Project, Team } from '@vercel-internals/types';
import { isOwnerLookupUnavailableError } from '../../util/projects/link';
import { withGlobalFlags } from '../../util/agent-output';
import { AGENT_REASON } from '../../util/agent-output-constants';
import {
  formatProvider,
  parseRepoUrl,
} from '../../util/git/connect-git-provider';
import { formatRepository } from '../../util/git/connected-repository';
import { readLocalRemoteUrls } from '../../util/git/local-remotes';
import { remoteText } from '../../util/output/remote-text';

interface InspectWarning {
  reason: string;
  message: string;
  /** What to do, for a person. JSON has `message` only. */
  recovery: string;
}

/** The providers whose remote URLs `parseRepoUrl` reads as `owner/name`. */
const COMPARABLE_PROVIDERS = new Set([
  'github',
  'github-limited',
  'github-custom-host',
  'gitlab',
  'bitbucket',
]);

/** A repository name that is safe to put in a message. Names are remote text. */
const REPOSITORY_NAME = /^[\w.-]+(?:\/[\w.-]+)+$/;

/** The provider of a connection, as a person reads it. */
function providerLabel(provider: string): string {
  return provider.startsWith('github')
    ? 'GitHub'
    : remoteText(formatProvider(provider));
}

/**
 * Builds the stable, limited JSON contract for project inspection.
 *
 * Settings fields retain their persisted API values: `null` means the project
 * has no explicit override, even when the human view renders a framework default.
 */
function toProjectInspectJson(
  project: Project,
  owner: { name: string; slug: string },
  warnings: InspectWarning[]
) {
  return {
    id: project.id,
    name: project.name,
    owner: {
      name: owner.name,
      slug: owner.slug,
    },
    createdAt: project.createdAt,
    rootDirectory: project.rootDirectory ?? null,
    nodeVersion: project.nodeVersion ?? null,
    framework: project.framework ?? null,
    buildCommand: project.buildCommand ?? null,
    outputDirectory: project.outputDirectory ?? null,
    installCommand: project.installCommand ?? null,
    // The connected Git repository: `provider`, `name` and
    // `productionBranch`. Credentials and Deploy Hooks stay out.
    repository: formatRepository(project.link),
    sandbox: project.sandbox
      ? {
          region: project.sandbox.region ?? null,
          failoverRegions: project.sandbox.failoverRegions ?? [],
        }
      : null,
    ...(warnings.length > 0 && {
      warnings: warnings.map(({ reason, message }) => ({ reason, message })),
    }),
  };
}

/** The providers whose repositories `vercel git connect` connects. */
const CONNECTABLE_PROVIDERS = new Set(['github', 'gitlab', 'bitbucket']);

interface LocalRemote {
  remote: string;
  /** The `owner/name` path of the URL. */
  name: string;
  /** The provider that `parseRepoUrl` reads from the host. */
  provider: string;
}

/** A remote URL that is a path on this machine, not a provider repository. */
function isLocalPath(url: string): boolean {
  return /^(?:\.{0,2}\/|~|file:|[A-Za-z]:[\\/])/.test(url);
}

/** The host of `https://host/path` or `user@host:path`, or null. */
function remoteHost(url: string): string | null {
  try {
    const { hostname } = new URL(url);
    if (hostname) {
      return hostname;
    }
  } catch {
    // Not a URL with a scheme. Read it as `user@host:path`.
  }
  return /^(?:[^@/\s]+@)?([^:/\s]+):/.exec(url)?.[1] ?? null;
}

/**
 * Compares the Git remotes of the current directory with the repository
 * that the project is connected to. Returns the remote to name in a warning
 * when no remote has the name of that repository. Returns null when a remote
 * has it, and when the comparison can't be trusted:
 *
 * - The directory is not in a Git repository, or has no remote to compare.
 * - A remote uses a host without a dot (an SSH host alias, or the short
 *   form of an `insteadOf` rewrite). The CLI can't read such a URL, and it
 *   can be the connected repository.
 *
 * The comparison uses the `owner/name` path of each fetch and push URL, and
 * ignores letter case. Thus a fork with the connected repository as a second
 * remote gives no warning. A local path, and a host that has no `owner/name`
 * path, are not provider repositories, and are ignored.
 */
function findUnconnectedRemote(
  cwd: string,
  connectedName: string
): LocalRemote | null {
  const urls = readLocalRemoteUrls(cwd);
  if (!urls) {
    return null;
  }
  const remotes: LocalRemote[] = [];
  for (const { remote, url } of urls) {
    if (isLocalPath(url)) {
      continue;
    }
    const parsed = parseRepoUrl(url);
    if (parsed) {
      remotes.push({
        remote,
        name: `${parsed.org}/${parsed.repo}`,
        provider: parsed.provider,
      });
    } else if (!remoteHost(url)?.includes('.')) {
      return null;
    }
  }
  const connected = connectedName.toLowerCase();
  if (
    remotes.length === 0 ||
    remotes.some(({ name }) => name.toLowerCase() === connected)
  ) {
    return null;
  }
  return remotes.find(({ remote }) => remote === 'origin') ?? remotes[0];
}

/**
 * Warns when the Git remotes of the current directory and the repository
 * that the linked project is connected to have different names. Pushes from
 * the directory then deploy the project only if they go to that repository.
 *
 * The warning never stops the command: a failure to read the Git
 * configuration gives no warning.
 */
function getRepositoryWarnings(
  client: Client,
  project: Project
): InspectWarning[] {
  try {
    const repository = formatRepository(project.link);
    if (
      !repository?.name ||
      !COMPARABLE_PROVIDERS.has(repository.provider) ||
      !REPOSITORY_NAME.test(repository.name)
    ) {
      return [];
    }
    const unconnected = findUnconnectedRemote(client.cwd, repository.name);
    if (
      !unconnected ||
      !REPOSITORY_NAME.test(unconnected.name) ||
      !/^[\w.-]+$/.test(unconnected.remote)
    ) {
      return [];
    }
    return [
      {
        reason: AGENT_REASON.GIT_REPOSITORY_MISMATCH,
        message: `The Git remote ${unconnected.remote} (${unconnected.name}) and the Git repository connected to this project (${repository.name}) have different names. Pushes create deployments only when they go to the connected repository.`,
        // `git connect` connects only the repositories of these providers.
        recovery: CONNECTABLE_PROVIDERS.has(unconnected.provider)
          ? `If the repository was renamed, update the URL of the remote. If this directory is a different repository, connect the project to it:\n  ${withGlobalFlags(client, 'git connect')}`
          : 'If the repository was renamed, update the URL of the remote.',
      },
    ];
  } catch (error) {
    output.debug(`Failed to compare the Git remotes: ${error}`);
    return [];
  }
}

const getProjectForInspect = async (
  client: Client,
  projectNameOrId: string | undefined,
  autoConfirm: boolean | undefined
) => {
  try {
    return await getProjectByCwdOrLink({
      autoConfirm,
      client,
      commandName: 'project inspect',
      projectNameOrId,
      forReadOnlyCommand: true,
      // The owner is looked up below, where a refusal isn't fatal.
      skipOwnerLookup: true,
    });
  } catch (error: unknown) {
    exitWithNonInteractiveError(client, error, 1, { variant: 'inspect' });
    printError(error, client);
    return null;
  }
};

/**
 * The team that owns the project. A token that can use the project but not
 * read its team, such as a project-only token, gets the team named by its ID.
 */
async function getOwner(client: Client, accountId: string): Promise<Team> {
  try {
    return await getTeamByIdOrSlug(client, accountId);
  } catch (err: unknown) {
    if (!isOwnerLookupUnavailableError(err)) {
      throw err;
    }
    output.debug(`Can't read team ${accountId}; naming it by its ID`);
    return { id: accountId, slug: accountId, name: accountId } as Team;
  }
}

export default async function inspect(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetry = new ProjectInspectTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(inspectSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error, client);
    return 2;
  }
  const { args, flags } = parsedArgs;

  const name = args[0];
  telemetry.trackCliArgumentName(name);
  telemetry.trackCliFlagYes(flags['--yes']);
  telemetry.trackCliOptionFormat(flags['--format']);
  telemetry.trackCliFlagJson(flags['--json']);

  if (args.length !== 0 && args.length !== 1) {
    output.error(
      `Invalid number of arguments. Usage: ${chalk.cyan(
        `${getCommandName('project inspect <name>')}`
      )}`
    );
    return 2;
  }

  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }

  const inspectStamp = stamp();
  const project = await getProjectForInspect(client, name, flags['--yes']);
  if (!project) {
    return 1;
  }

  const org = await getOwner(client, project.accountId);

  // Compare with the local Git remotes only for the project that the current
  // directory is linked to. A project named in argv, or pinned with
  // `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`, has no relation to the directory.
  const isPinned = Boolean(
    getPlatformEnv('ORG_ID') && getPlatformEnv('PROJECT_ID')
  );
  const warnings =
    name || isPinned ? [] : getRepositoryWarnings(client, project);

  if (formatResult.jsonOutput) {
    client.stdout.write(
      `${JSON.stringify(
        toProjectInspectJson(project, org, warnings),
        null,
        2
      )}\n`
    );
    return 0;
  }

  const projectSlugLink = formatProject(org.slug, project.name);

  output.log(`Found Project ${projectSlugLink} ${chalk.gray(inspectStamp())}`);
  output.print('\n');
  output.print(chalk.bold('  General\n\n'));
  output.print(`    ${chalk.cyan('ID')}\t\t\t\t${project.id}\n`);
  output.print(`    ${chalk.cyan('Name')}\t\t\t${project.name}\n`);
  output.print(`    ${chalk.cyan('Owner')}\t\t\t${org.name}\n`);
  output.print(
    `    ${chalk.cyan('Created At')}\t\t\t${formatDate(project.createdAt)}\n`
  );
  output.print(
    `    ${chalk.cyan('Root Directory')}\t\t${project.rootDirectory ?? '.'}\n`
  );
  output.print(
    `    ${chalk.cyan('Node.js Version')}\t\t${project.nodeVersion}\n`
  );

  const framework = frameworkList.find(f => f.slug === project.framework);
  output.print('\n');
  output.print(chalk.bold('  Framework Settings\n\n'));
  output.print(`    ${chalk.cyan('Framework Preset')}\t\t${framework?.name}\n`);
  output.print(
    `    ${chalk.cyan('Build Command')}\t\t${project.buildCommand ?? chalk.dim(framework?.settings?.buildCommand.placeholder ?? 'None')}\n`
  );
  output.print(
    `    ${chalk.cyan('Output Directory')}\t\t${project.outputDirectory ?? chalk.dim(framework?.settings?.outputDirectory.placeholder ?? 'None')}\n`
  );
  output.print(
    `    ${chalk.cyan('Install Command')}\t\t${project.installCommand ?? chalk.dim(framework?.settings?.installCommand.placeholder ?? 'None')}\n`
  );

  const repository = formatRepository(project.link);
  output.print('\n');
  output.print(chalk.bold('  Git\n\n'));
  if (repository) {
    const repositoryName = repository.name
      ? remoteText(repository.name)
      : chalk.dim('Unknown');
    output.print(
      `    ${chalk.cyan('Git Repository')}\t\t${repositoryName} (${providerLabel(repository.provider)})\n`
    );
    output.print(
      `    ${chalk.cyan('Production Branch')}\t\t${repository.productionBranch ? remoteText(repository.productionBranch) : chalk.dim('None')}\n`
    );
  } else {
    output.print(
      `    ${chalk.cyan('Git Repository')}\t\t${chalk.dim('Not connected')}\n`
    );
  }

  const failoverRegions = project.sandbox?.failoverRegions ?? [];
  if (project.sandbox?.region || failoverRegions.length > 0) {
    output.print('\n');
    output.print(chalk.bold('  Sandbox\n\n'));
    output.print(
      `    ${chalk.cyan('Region')}\t\t\t${project.sandbox?.region ?? chalk.dim('Auto')}\n`
    );
    output.print(
      `    ${chalk.cyan('Failover Regions')}\t\t${failoverRegions.length > 0 ? formatSandboxRegionList(failoverRegions) : chalk.dim('None')}\n`
    );
  }

  output.print('\n');

  for (const warning of warnings) {
    output.warning(warning.message);
    output.print(`\n  ${warning.recovery.replace(/\n/g, '\n  ')}\n\n`);
  }

  return 0;
}
