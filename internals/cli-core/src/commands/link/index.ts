import type Client from '../../util/client';
import chalk from 'chalk';
import { join } from 'path';
import { parseArguments } from '../../util/get-args';
import getSubcommand from '../../util/get-subcommand';
import cmd from '../../util/output/cmd';
import { ensureLink } from '../../util/link/ensure-link';
import {
  addRepoLink,
  ensureRepoLink,
  findRepoRoot,
} from '../../util/link/repo';
import { type Command, help } from '../help';
import { addSubcommand, linkCommand, type LinkCommandFlags } from './command';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import output from '../../output-manager';
import { LinkTelemetryClient } from '../../util/telemetry/commands/link';
import { getCommandAliases } from '..';
import getScope, { detectExplicitScope } from '../../util/get-scope';
import { isPromptCanceledError } from '../../util/input/prompt-cancellation';
import pull from '../env/pull';
import { warnEnvFileSymlink } from '../../util/env/env-file-symlink';
import { EnvFileSymlinkError } from '../../util/errors-ts';
import { resolveProjectCwd } from '../../util/projects/find-project-root';
import { promptExperimentalServicesMigration } from '../../util/services/migrate-experimental-services';
import { getPlatformEnv } from '@vercel/build-utils';
import type { RepoLink } from '../../util/link/repo';
import {
  assertNotSymlinkedConfigPath,
  getLinkedProjectIdSync,
  getVercelDirectory,
  VERCEL_DIR,
} from '../../util/projects/link';
import {
  buildCommandWithYes,
  writeActionRequired,
} from '../../util/agent-output';
import {
  AGENT_REASON,
  AGENT_STATUS,
  getExitCodeForReason,
} from '../../util/agent-output-constants';
import {
  jsonNextStep,
  runWithJsonOutput,
  writeJsonResult,
  writeJsonUsageError,
  type JsonWarning,
} from '../../util/json-output';

const COMMAND_CONFIG = {
  add: getCommandAliases(addSubcommand),
};

function warnOidcRefreshFailed(): void {
  output.print(
    `${chalk.yellow('!')} Linked project, but failed to refresh VERCEL_OIDC_TOKEN in .env.local. Rerun the link command to retry.\n`
  );
}

/** Returns whether `.env.local` got a fresh `VERCEL_OIDC_TOKEN`. */
async function refreshOidcTokenAfterLink(
  client: Client,
  cwd: string
): Promise<boolean> {
  const originalCwd = client.cwd;
  try {
    client.cwd = await resolveProjectCwd(cwd);
    output.print('\n');
    const exitCode = await pull(client, ['--yes'], 'vercel-cli:link', {
      oidcTokenOnly: true,
    });

    if (exitCode !== 0) {
      warnOidcRefreshFailed();
      return false;
    }
    return true;
  } catch (error: unknown) {
    if (error instanceof EnvFileSymlinkError) {
      warnEnvFileSymlink(client, error);
    } else {
      warnOidcRefreshFailed();
    }
    return false;
  } finally {
    client.cwd = originalCwd;
  }
}

const OIDC_REFRESH_FAILED_WARNING: JsonWarning = {
  reason: 'oidc_token_not_refreshed',
  message:
    'Linked project, but failed to refresh VERCEL_OIDC_TOKEN in .env.local. Rerun the link command to retry.',
};

export default async function link(client: Client) {
  try {
    return await client.withEscapePromptCancellation(() => linkProject(client));
  } catch (error) {
    if (isPromptCanceledError(error)) {
      output.print('  Canceled.\n');
      return 0;
    }
    throw error;
  }
}

async function linkProject(client: Client) {
  let parsedArgs = null;

  const flagsSpecification = getFlagsSpecification(linkCommand.options);

  // Parse CLI args (permissive to allow subcommand flags to pass through)
  try {
    parsedArgs = parseArguments(client.argv.slice(2), flagsSpecification, {
      permissive: true,
    });
  } catch (error) {
    printError(error);
    return 2;
  }

  const { subcommand, subcommandOriginal } = getSubcommand(
    parsedArgs.args.slice(1),
    COMMAND_CONFIG
  );

  const telemetry = new LinkTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  function printHelp(command: Command) {
    output.print(
      help(command, {
        stream: client.stderr,
        parent: linkCommand,
        columns: client.stderr.columns,
      })
    );
  }

  if (subcommand === 'add') {
    // `vc link add` subcommand
    // `--yes` is shared with the parent and already parsed by the permissive parse
    if (parsedArgs.flags['--help']) {
      telemetry.trackCliFlagHelp('link', subcommandOriginal);
      printHelp(addSubcommand);
      return 0;
    }

    telemetry.trackCliSubcommandAdd(subcommandOriginal);

    const yes = !!parsedArgs.flags['--yes'];

    try {
      const repoRoot = await findRepoRoot(client.cwd);
      if (repoRoot) {
        await assertNotSymlinkedConfigPath(join(repoRoot, VERCEL_DIR));
      }
      await addRepoLink(client, client.cwd, { yes });
    } catch (err) {
      if (isPromptCanceledError(err)) {
        throw err;
      }
      output.prettyError(err);
      return 1;
    }

    return 0;
  }

  // Default behavior (no subcommand) - original `vc link` flow
  // Re-parse strictly now that we know there's no subcommand
  try {
    parsedArgs = parseArguments(client.argv.slice(2), flagsSpecification);
  } catch (error) {
    if (client.argv.includes('--json')) {
      return writeJsonUsageError(client, error);
    }
    printError(error);
    return 2;
  }

  if (parsedArgs.flags['--help']) {
    telemetry.trackCliFlagHelp('link');
    output.print(
      help(linkCommand, {
        stream: client.stderr,
        columns: client.stderr.columns,
      })
    );
    return 0;
  }

  telemetry.trackCliFlagRepo(parsedArgs.flags['--repo']);
  telemetry.trackCliFlagYes(parsedArgs.flags['--yes']);
  telemetry.trackCliOptionProject(parsedArgs.flags['--project']);
  telemetry.trackCliFlagJson(parsedArgs.flags['--json']);

  const flags = parsedArgs.flags;
  const argument = parsedArgs.args[1];
  const json = Boolean(flags['--json']);
  const run = () => linkDirectory(client, telemetry, flags, argument, json);
  return json ? runWithJsonOutput(client, run) : run();
}

async function linkDirectory(
  client: Client,
  telemetry: LinkTelemetryClient,
  flags: LinkCommandFlags,
  argument: string | undefined,
  json: boolean
): Promise<number> {
  if ('--confirm' in flags) {
    telemetry.trackCliFlagConfirm(flags['--confirm']);
    output.warn('`--confirm` is deprecated, please use `--yes` instead');
    flags['--yes'] = flags['--confirm'];
  }

  const yes = !!flags['--yes'];

  let cwd = argument;
  if (cwd) {
    telemetry.trackCliArgumentCwd();
    output.warn(
      `The ${cmd('vc link <directory>')} syntax is deprecated, please use ${cmd(
        `vc link --cwd ${cwd}`
      )} instead`
    );
  } else {
    cwd = client.cwd;
  }

  if (flags['--repo']) {
    if (json && !yes) {
      // `--json` turns off the questions, and only `--yes` accepts their
      // defaults.
      writeActionRequired(client, {
        status: AGENT_STATUS.ACTION_REQUIRED,
        reason: AGENT_REASON.CONFIRMATION_REQUIRED,
        message:
          "Can't link the repository without --yes in non-interactive mode. --yes links its projects with the default team and settings.",
        next: [{ command: buildCommandWithYes(client.argv) }],
      });
      return getExitCodeForReason(AGENT_REASON.CONFIRMATION_REQUIRED);
    }
    output.warn(
      `The ${cmd('--repo')} option is in alpha, please report issues`
    );
    let repoLink: RepoLink | undefined;
    try {
      const repoRoot = await findRepoRoot(cwd);
      if (repoRoot) {
        await assertNotSymlinkedConfigPath(join(repoRoot, VERCEL_DIR));
      }
      repoLink = await ensureRepoLink(client, cwd, { yes, overwrite: true });
    } catch (err) {
      if (isPromptCanceledError(err)) {
        throw err;
      }
      if (json) {
        // `runWithJsonOutput` turns it into the error document.
        throw err;
      }
      output.prettyError(err);
      return 1;
    }
    if (json) {
      return writeJsonResult(
        client,
        repoLink?.repoConfig
          ? {
              repoLink: {
                directory: repoLink.rootPath,
                remoteName: repoLink.repoConfig.remoteName,
                projects: repoLink.repoConfig.projects,
              },
              outcome: 'linked',
              next: [
                jsonNextStep(client, ['project', 'list'], 'List projects'),
              ],
            }
          : { repoLink: null, outcome: 'unchanged' }
      );
    }
  } else {
    const explicitScopeProvided = detectExplicitScope(client);
    const selectedOrg = explicitScopeProvided
      ? (await getScope(client, { resolveLocalScope: true })).org
      : undefined;

    // Non-interactive when flag is passed or when agent (e.g. no TTY) so JSON is output when confirmation needed
    const linkNonInteractive =
      client.nonInteractive || client.argv.includes('--non-interactive');

    // The link flow replaces `.vercel/project.json`, so read the old link
    // first for `previousProjectId`.
    const previousProjectId = json
      ? getLinkedProjectIdSync(getVercelDirectory(await resolveProjectCwd(cwd)))
      : undefined;

    const link = await ensureLink('link', client, cwd, {
      autoConfirm: yes,
      forceDelete: true,
      selectedOrg,
      projectName: flags['--project'],
      successEmoji: 'success',
      nonInteractive: linkNonInteractive,
      pullEnv: false,
      allowConfigExecution: false,
    });

    if (typeof link === 'number') {
      return link;
    }

    const projectCwd = await resolveProjectCwd(cwd);
    const rootDirectory = link.project.rootDirectory;
    const repoRoot =
      link.repoRoot ??
      (rootDirectory ? await findRepoRoot(projectCwd) : undefined);
    await promptExperimentalServicesMigration({
      client,
      cwd: rootDirectory
        ? join(repoRoot ?? projectCwd, rootDirectory)
        : (link.repoRoot ?? projectCwd),
      autoConfirm: yes,
      nonInteractive: linkNonInteractive,
      allowConfigExecution: false,
    });

    const oidcRefreshed = await refreshOidcTokenAfterLink(client, cwd);

    if (json) {
      // With `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`, the environment is the
      // link, and the files stay as they were.
      const pinned = Boolean(
        getPlatformEnv('ORG_ID') && getPlatformEnv('PROJECT_ID')
      );
      const unchanged = pinned || previousProjectId === link.project.id;
      return writeJsonResult(client, {
        link: {
          teamId: link.org.id,
          projectId: link.project.id,
          projectName: link.project.name,
          directory: projectCwd,
        },
        outcome: unchanged ? 'unchanged' : 'linked',
        projectCreated: Boolean(link.projectCreated),
        previousProjectId:
          !unchanged && previousProjectId ? previousProjectId : null,
        ...(oidcRefreshed ? {} : { warnings: [OIDC_REFRESH_FAILED_WARNING] }),
        next: [
          jsonNextStep(
            client,
            ['project', 'inspect', link.project.name],
            'Inspect the project'
          ),
        ],
      });
    }
  }

  return 0;
}
