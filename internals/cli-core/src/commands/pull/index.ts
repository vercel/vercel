import chalk from 'chalk';
import { join } from 'node:path';
import type Client from '../../util/client';
import type { ProjectEnvTarget, ProjectLinked } from '@vercel-internals/types';
import { emoji, prependEmoji } from '../../util/emoji';
import { parseArguments } from '../../util/get-args';
import stamp from '../../util/output/stamp';
import { VERCEL_DIR, VERCEL_DIR_PROJECT } from '../../util/projects/link';
import { writeProjectSettings } from '../../util/projects/project-settings';
import { envPullCommandLogic } from '../env/pull';
import {
  describePullPathFix,
  printEnvFileSymlinkError,
  printUnsafeWritePathError,
  toEnvFileSymlinkError,
} from '../../util/env/env-file-symlink';
import { getWriteCheckRoot, inspectWritableFile } from '../../util/fs';
import {
  EnvFileSymlinkError,
  UnsafeWritePathError,
} from '../../util/errors-ts';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import {
  isValidEnvTarget,
  getEnvTargetPlaceholder,
} from '../../util/env/env-target';
import { ensureLink } from '../../util/link/ensure-link';
import {
  repoRootContains,
  repoRootOutsideMessage,
  resolvesToDirectoryInside,
} from '../../util/validate-paths';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import humanizePath from '../../util/humanize-path';

import { help } from '../help';
import { pullCommand, type PullCommandFlags } from './command';
import parseTarget, { warnDeprecatedProdFlag } from '../../util/parse-target';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import output from '../../output-manager';
import { PullTelemetryClient } from '../../util/telemetry/commands/pull';
import {
  jsonNextStep,
  runWithJsonOutput,
  writeJsonFailure,
  writeJsonResult,
  writeJsonUsageError,
} from '../../util/json-output';
import type { EnvPullResult } from '../env/pull';

/** The env file of `vercel pull`, relative to the project directory. */
function getEnvFilename(environment: string): string {
  return join(VERCEL_DIR, `.env.${environment}.local`);
}

async function pullAllEnvFiles(
  environment: string,
  client: Client,
  link: ProjectLinked,
  flags: PullCommandFlags,
  cwd: string
): Promise<EnvPullResult | undefined> {
  return await envPullCommandLogic(
    client,
    getEnvFilename(environment),
    !!flags['--yes'],
    environment,
    link,
    flags['--git-branch'],
    cwd,
    'vercel-cli:pull'
  );
}

export function parseEnvironment(
  environment = 'development'
): ProjectEnvTarget {
  if (!isValidEnvTarget(environment)) {
    throw new Error(
      `environment "${environment}" not supported; must be one of ${getEnvTargetPlaceholder()}`
    );
  }
  return environment;
}

export default async function main(client: Client) {
  let parsedArgs = null;

  const flagsSpecification = getFlagsSpecification(pullCommand.options);

  // Parse CLI args
  try {
    parsedArgs = parseArguments(client.argv.slice(2), flagsSpecification);
  } catch (error) {
    if (client.argv.includes('--json')) {
      return writeJsonUsageError(client, error);
    }
    printError(error);
    return 2;
  }

  const telemetryClient = new PullTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  if (parsedArgs.flags['--help']) {
    telemetryClient.trackCliFlagHelp('pull');
    output.print(
      help(pullCommand, {
        stream: client.stderr,
        columns: client.stderr.columns,
      })
    );
    return 0;
  }

  const cwd = parsedArgs.args[1] || client.cwd;
  const autoConfirm = Boolean(parsedArgs.flags['--yes']);
  const isProduction = Boolean(parsedArgs.flags['--prod']);
  warnDeprecatedProdFlag(client, parsedArgs.flags);
  const environment =
    parseTarget({
      flagName: 'environment',
      flags: parsedArgs.flags,
    }) || 'development';

  telemetryClient.trackCliArgumentProjectPath(parsedArgs.args[1]);
  telemetryClient.trackCliFlagYes(autoConfirm);
  telemetryClient.trackCliFlagProd(isProduction);
  telemetryClient.trackCliOptionGitBranch(parsedArgs.flags['--git-branch']);
  telemetryClient.trackCliOptionEnvironment(parsedArgs.flags['--environment']);
  telemetryClient.trackCliOptionProject(parsedArgs.flags['--project']);
  telemetryClient.trackCliFlagJson(parsedArgs.flags['--json']);

  const json = Boolean(parsedArgs.flags['--json']);
  const flags = parsedArgs.flags;
  const run = () =>
    pullCommandLogic(
      client,
      cwd,
      autoConfirm,
      environment,
      flags,
      flags['--project'],
      { json }
    );
  return json ? runWithJsonOutput(client, run) : run();
}

export async function pullCommandLogic(
  client: Client,
  cwd: string,
  autoConfirm: boolean,
  environment: string,
  flags: PullCommandFlags,
  projectNameOrId?: string,
  { json = false }: { json?: boolean } = {}
): Promise<number> {
  const link = await ensureLink('pull', client, cwd, {
    autoConfirm,
    pullEnv: false,
    projectName: projectNameOrId,
    failIfNotFound: !!projectNameOrId,
    skipOwnerLookup: true,
    allowConfigExecution: false,
  });
  if (typeof link === 'number') {
    return link;
  }

  const { project, org, repoRoot } = link;

  let currentDirectory: string;
  if (repoRoot) {
    // A repository link writes the env file and the settings to the Root
    // Directory of the project in the repository, not to `cwd`. Both paths
    // are validated before `pull` writes these files.
    if (!(await repoRootContains(repoRoot, cwd))) {
      output.error(repoRootOutsideMessage('pull into', cwd, repoRoot));
      return 1;
    }
    currentDirectory = join(repoRoot, project.rootDirectory || '');
    if (
      project.rootDirectory &&
      !(await resolvesToDirectoryInside(repoRoot, currentDirectory))
    ) {
      output.fatal(
        "Can't pull the project. Its Root Directory does not resolve to a directory in the repository."
      );
      printAlignedLabel('Repository', humanizePath(repoRoot));
      // The Root Directory is remote text. A row shows it only when it is a
      // plain path, and the headline never shows it. Loaded here: the module
      // has dependencies that a pull does not need.
      const { isPlainPath } = await import('../../util/build/repo-root');
      if (isPlainPath(project.rootDirectory)) {
        printAlignedLabel('Root Directory', project.rootDirectory);
      }
      output.print(
        '\n  Check the Root Directory in the Project Settings and the symbolic links in that path.\n'
      );
      return 1;
    }
  } else {
    currentDirectory = cwd;
  }

  client.config.currentTeam = org.type === 'team' ? org.id : undefined;

  // `currentDirectory` can be a path that the CLI built from checkout
  // content: the directory argument, or the repository root and the Root
  // Directory of a repository link. The symbolic link check covers it.
  const root = getWriteCheckRoot(client.cwd, currentDirectory, repoRoot);
  const envFilename = getEnvFilename(environment);
  const settingsPath = join(currentDirectory, VERCEL_DIR, VERCEL_DIR_PROJECT);

  let envFile: EnvPullResult | undefined;
  try {
    // Check both destinations before the download. A refusal then comes
    // before the CLI gets a value or writes a file of the pull.
    await inspectWritableFile(join(currentDirectory, envFilename), root).catch(
      (err: unknown) => {
        throw toEnvFileSymlinkError(err, envFilename);
      }
    );
    await inspectWritableFile(settingsPath, root);
    envFile = await pullAllEnvFiles(
      environment,
      client,
      link,
      flags,
      currentDirectory
    );
  } catch (err: unknown) {
    if (
      !(
        err instanceof EnvFileSymlinkError ||
        err instanceof UnsafeWritePathError
      )
    ) {
      throw err;
    }
    const fix = describePullPathFix(err);
    // The same pull: directory, environment, branch and project.
    const rerun = jsonNextStep(
      client,
      [
        'pull',
        ...(cwd !== client.cwd ? [cwd] : []),
        '--environment',
        environment,
        ...(flags['--git-branch']
          ? ['--git-branch', flags['--git-branch']]
          : []),
        ...(projectNameOrId ? ['--project', projectNameOrId] : []),
        ...(autoConfirm ? ['--yes'] : []),
      ],
      fix.when
    );
    if (json) {
      return writeJsonFailure(
        client,
        {
          status: AGENT_STATUS.ACTION_REQUIRED,
          message: err.message,
          next: [rerun],
          // `path` is the path to fix: the symbolic link, or the entry that
          // is not a regular file or not a directory.
          ...(err instanceof EnvFileSymlinkError
            ? {
                reason: AGENT_REASON.ENV_FILE_SYMLINK,
                data: { path: err.meta.path, kind: err.meta.kind },
              }
            : {
                reason: AGENT_REASON.UNSAFE_WRITE_PATH,
                data: { path: err.meta.path, problem: err.meta.problem },
              }),
        },
        1
      );
    }
    const recoveries = [
      { instruction: `${fix.instruction}, then run`, command: rerun.command },
    ];
    if (err instanceof EnvFileSymlinkError) {
      printEnvFileSymlinkError(err, recoveries);
    } else {
      printUnsafeWritePathError(err, recoveries);
    }
    return 1;
  }

  output.print('\n');
  output.log('Downloading project settings');
  const isRepoLinked = typeof repoRoot === 'string';
  await writeProjectSettings(
    currentDirectory,
    project,
    org,
    isRepoLinked,
    root
  );

  if (json) {
    return writeJsonResult(client, {
      envFile: envFile
        ? { path: envFile.path, variables: envFile.variables }
        : null,
      projectSettings: { path: settingsPath },
      outcome: 'pulled',
      ...(envFile?.secretNotReturnedWarning
        ? {
            warnings: [
              {
                reason: 'secret_not_returned',
                message: envFile.secretNotReturnedWarning,
              },
            ],
          }
        : {}),
      next: [
        jsonNextStep(
          client,
          [
            'env',
            'list',
            '--environment',
            environment,
            ...(projectNameOrId ? ['--project', projectNameOrId] : []),
          ],
          'List the Environment Variables'
        ),
      ],
    });
  }

  const settingsStamp = stamp();
  output.print(
    `${prependEmoji(
      `Downloaded project settings to ${chalk.bold(
        humanizePath(settingsPath)
      )} ${chalk.gray(settingsStamp())}`,
      emoji('success')
    )}\n`
  );

  return 0;
}
