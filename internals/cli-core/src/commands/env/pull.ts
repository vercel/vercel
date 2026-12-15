import chalk from 'chalk';
import { readFile } from 'fs-extra';
import { closeSync, openSync, readSync } from 'fs';
import { basename, dirname, resolve } from 'path';
import type Client from '../../util/client';
import {
  getWriteCheckRoot,
  inspectWritableFile,
  writeFileNoFollow,
} from '../../util/fs';
import param from '../../util/output/param';
import { getCommandName, getCommandNamePlain } from '../../util/pkg-name';
import getEnvRecords, {
  type EnvRecordsSource,
  pullEnvRecords,
} from '../../util/env/get-env-records';
import {
  buildDeltaString,
  createEnvObject,
} from '../../util/env/diff-env-files';
import {
  SENSITIVE_ENV_VALUE_PLACEHOLDER,
  VERCEL_OIDC_TOKEN,
} from '../../util/env/constants';
import { isSecretEnvVar } from '../../util/env/env-var-config-secret-ui';
import { getUnavailableSecretValuesMessage } from '../../util/env/secret-read-guidance';
import { updateOidcTokenContents } from '../../util/env/update-oidc-token-contents';
import { isErrnoException } from '@vercel/error-utils';
import { addToGitIgnore } from '../../util/link/add-to-gitignore';
import { ensureLink } from '../../util/link/ensure-link';
import { formatProject } from '../../util/projects/format-project';
import { VERCEL_DIR } from '../../util/projects/link';
import type { ProjectLinked } from '@vercel-internals/types';
import output from '../../output-manager';
import { EnvPullTelemetryClient } from '../../util/telemetry/commands/env/pull';
import { pullSubcommand } from './command';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import parseTarget from '../../util/parse-target';
import { resolveProjectContext } from '../../util/projects/resolve-project-context';
import {
  getSelectedScope,
  rejectTargetConflict,
} from '../../util/projects/target-conflict';
import getDeployment from '../../util/get-deployment';
import {
  getRenamedOption,
  renameOptionInArgs,
  reportRenamedOptionError,
} from '../../util/renamed-option';
import {
  buildCommandWithYes,
  getPreservedArgsForEnvPull,
  outputActionRequired,
  outputAgentError,
  shouldEmitNonInteractiveCommandError,
  writeTrackedActionRequired,
} from '../../util/agent-output';
import { AGENT_REASON } from '../../util/agent-output-constants';
import {
  describePullPathFix,
  printEnvFileSymlinkError,
  printUnsafeWritePathError,
  toEnvFileSymlinkError,
} from '../../util/env/env-file-symlink';
import { jsonNextStep } from '../../util/json-output';
import {
  EnvFileSymlinkError,
  UnsafeWritePathError,
} from '../../util/errors-ts';
import { printAlignedLabel } from '../../util/output/print-aligned-label';

const CONTENTS_PREFIX = '# Created by Vercel CLI\n';

function printEnvPullWarning(message: string): void {
  output.print(`${chalk.yellow('!')} ${message}\n`);
}

export interface EnvPullOptions {
  /** Refresh only VERCEL_OIDC_TOKEN while preserving all other file content. */
  oidcTokenOnly?: boolean;
}

/** What a pull wrote, for `vercel pull --json`. Values stay in the file. */
export interface EnvPullResult {
  /** The env file, as an absolute path. */
  path: string;
  /** The names of the variables in the file. */
  variables: string[];
  /** The warning a human run prints for Secrets Vercel didn't return. */
  secretNotReturnedWarning?: string;
}

function readHeadSync(path: string, length: number) {
  const buffer = Buffer.alloc(length);
  const fd = openSync(path, 'r');
  try {
    readSync(
      fd,
      buffer as unknown as NodeJS.ArrayBufferView,
      0,
      buffer.length,
      null
    );
  } finally {
    closeSync(fd);
  }
  return buffer.toString();
}

function tryReadHeadSync(path: string, length: number) {
  try {
    return readHeadSync(path, length);
  } catch (err: unknown) {
    if (!isErrnoException(err) || err.code !== 'ENOENT') {
      throw err;
    }
  }
}

const VARIABLES_TO_IGNORE = [
  'VERCEL_ANALYTICS_ID',
  'VERCEL_SPEED_INSIGHTS_ID',
  'VERCEL_WEB_ANALYTICS_ID',
];

export const SENSITIVE_PLACEHOLDER = SENSITIVE_ENV_VALUE_PLACEHOLDER;

/** What an env file was pulled for. */
interface EnvPullContext {
  teamId?: string;
  projectId: string;
  environment: string;
  gitBranch?: string;
  /** Set for a `--deployment` pull: the file holds that deployment's values. */
  deploymentId?: string;
}

/**
 * The CLI writes the context of a pull into the env file, as one comment line
 * below the header. A second file next to `.env.local` would be uploaded by
 * `vercel deploy` and could be committed.
 */
const CONTEXT_PREFIX = '# vercel-env-pull: ';

/**
 * Returns the context line. It has only printable ASCII characters, so that
 * no parser of the env file reads a part of it (a Git branch name with a
 * Unicode line separator, for example) as a line of its own.
 */
function formatPullContextLine(context: EnvPullContext): string {
  const json = JSON.stringify(context).replace(
    /[^\x20-\x7e]/g,
    char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
  return `${CONTEXT_PREFIX}${json}\n`;
}

/** Reads the context from the comment lines at the top of an env file. */
function parsePullContext(contents: string): EnvPullContext | null {
  for (const line of contents.replace(/^\uFEFF/, '').split(/\r?\n|\r/)) {
    if (line.trim() === '') {
      continue;
    }
    if (!line.startsWith('#')) {
      return null;
    }
    if (!line.startsWith(CONTEXT_PREFIX)) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line.slice(CONTEXT_PREFIX.length));
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    const context = parsed as Record<keyof EnvPullContext, unknown>;
    const isOptionalString = (value: unknown) =>
      value === undefined || typeof value === 'string';
    if (
      typeof context.projectId !== 'string' ||
      typeof context.environment !== 'string' ||
      !isOptionalString(context.teamId) ||
      !isOptionalString(context.gitBranch) ||
      !isOptionalString(context.deploymentId)
    ) {
      return null;
    }
    return context as EnvPullContext;
  }
  return null;
}

async function readPullContext(path: string): Promise<EnvPullContext | null> {
  try {
    return parsePullContext(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * `.vercel/.env.<environment>.local` is the file that `vercel pull` writes
 * and `vercel build` loads. Only the CLI writes it.
 */
function isPullCacheFile(path: string): boolean {
  return (
    basename(dirname(path)) === VERCEL_DIR &&
    /^\.env\..+\.local$/.test(basename(path))
  );
}

function samePullContext(a: EnvPullContext, b: EnvPullContext): boolean {
  return (
    a.projectId === b.projectId &&
    a.environment === b.environment &&
    a.teamId === b.teamId &&
    a.gitBranch === b.gitBranch &&
    a.deploymentId === b.deploymentId
  );
}

async function getRedactedSensitiveKeys(
  client: Client,
  projectId: string | undefined,
  source: EnvRecordsSource,
  target: string,
  gitBranch: string | undefined,
  records: Record<string, string>
): Promise<Set<string>> {
  const emptyKeys = Object.keys(records).filter(key => !records[key]);
  if (!projectId || emptyKeys.length === 0) {
    return new Set();
  }
  try {
    const { envs } = await getEnvRecords(client, projectId, source, {
      target,
      gitBranch,
    });
    const sensitiveKeys = new Set(
      envs.filter(isSecretEnvVar).map(env => env.key)
    );
    return new Set(emptyKeys.filter(key => sensitiveKeys.has(key)));
  } catch {
    return new Set();
  }
}

export default async function pull(
  client: Client,
  argv: string[],
  source: EnvRecordsSource = 'vercel-cli:env:pull',
  options: EnvPullOptions = {}
) {
  const telemetryClient = new EnvPullTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(pullSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const { args, flags: opts } = parsedArgs;

  if (args.length > 1) {
    output.error(
      `Invalid number of arguments. Usage: ${getCommandName(`env pull <file>`)}`
    );
    return 2;
  }

  // handle relative or absolute filename
  const [rawFilename] = args;
  const filename = rawFilename || '.env.local';
  const skipConfirmation = opts['--yes'];
  const gitBranch = opts['--git-branch'];

  telemetryClient.trackCliArgumentFilename(args[0]);
  telemetryClient.trackCliFlagYes(skipConfirmation);
  telemetryClient.trackCliOptionGitBranch(gitBranch);
  telemetryClient.trackCliOptionEnvironment(opts['--environment']);
  telemetryClient.trackCliOptionDeployment(opts['--deployment']);
  telemetryClient.trackCliOptionId(opts['--id']);
  telemetryClient.trackCliOptionProject(opts['--project']);

  const deploymentFlag = getRenamedOption(opts, '--deployment', '--id');
  if ('error' in deploymentFlag) {
    return reportRenamedOptionError(client, deploymentFlag.error);
  }

  // Read before the lookup: a linked project sets the current team below.
  const selectedScope = getSelectedScope(client);
  let link = await resolveProjectContext({
    client,
    projectNameOrId: opts['--project'],
    skipOwnerLookup: true,
    allowProjectLookupFallback: true,
    allowConfigExecution: false,
  });
  if (link.status === 'error') {
    return link.exitCode;
  } else if (link.status === 'not_linked') {
    if (client.nonInteractive) {
      // Suggestions teach `--deployment`, even when `--id` was typed.
      const argv = renameOptionInArgs(client.argv, '--id', '--deployment');
      const preserved = getPreservedArgsForEnvPull(argv);
      const linkArgv = [
        ...argv.slice(0, 2),
        'link',
        '--scope',
        '<scope>',
        ...preserved,
      ];
      outputAgentError(
        client,
        {
          status: 'error',
          reason: 'not_linked',
          message: `Your codebase isn't linked to a project on Vercel. Run \`${getCommandNamePlain(
            'link'
          )}\` to begin. Use \`--yes\` for non-interactive; use \`--scope\` or \`--project\` to specify team or project.`,
          next: [
            { command: buildCommandWithYes(linkArgv) },
            { command: buildCommandWithYes(argv) },
          ],
        },
        1
      );
    }

    // In an interactive session, offer the shared linking flow inline instead
    // of requiring a separate `vercel link` run followed by `vercel env pull`.
    if (!client.nonInteractive && client.stdin.isTTY && !skipConfirmation) {
      const ensuredLink = await ensureLink('env pull', client, client.cwd, {
        link,
        // The env vars are pulled below, so don't offer to pull them twice.
        pullEnv: false,
        allowConfigExecution: false,
      });
      if (typeof ensuredLink === 'number') {
        return ensuredLink;
      }
      link = ensuredLink;
    } else {
      output.error(
        `Your codebase isn’t linked to a project on Vercel. Run ${getCommandName(
          'link'
        )} to begin.`
      );
      return 1;
    }
  }
  // `vercel link` and the setup flow also call this function, for the
  // project that they selected. Only the `env pull` command checks the scope.
  if (source === 'vercel-cli:env:pull') {
    const conflict = await rejectTargetConflict(client, link, selectedScope, {
      commandName: 'vercel env pull',
      projectOption: opts['--project'],
    });
    if (conflict !== undefined) {
      return conflict;
    }
  }
  client.config.currentTeam =
    link.org.type === 'team' ? link.org.id : undefined;

  const deploymentId = deploymentFlag.value;

  if (deploymentId && opts['--project']) {
    const deployment = await getDeployment(
      client,
      link.org.slug || link.org.id,
      deploymentId
    );
    if (deployment.projectId && deployment.projectId !== link.project.id) {
      output.error(
        `Deployment ${chalk.bold(deploymentId)} does not belong to project ${chalk.bold(link.project.name)}.`
      );
      return 1;
    }
  }

  const environment =
    parseTarget({
      flagName: 'environment',
      flags: opts,
    }) || 'development';

  try {
    await envPullCommandLogic(
      client,
      filename,
      !!skipConfirmation,
      environment,
      link,
      gitBranch,
      client.cwd,
      source,
      deploymentId,
      options
    );
  } catch (err: unknown) {
    // A command that runs this pull after its own work (`link`,
    // `integration add`) reports the refusal itself, as one warning.
    if (
      !(
        err instanceof EnvFileSymlinkError ||
        err instanceof UnsafeWritePathError
      ) ||
      source !== 'vercel-cli:env:pull'
    ) {
      throw err;
    }
    const fix = describePullPathFix(err);
    // Build the commands from the parsed options. `jsonNextStep()` quotes
    // each value and keeps the global options, such as `--cwd`.
    const options = [
      ...(opts['--environment']
        ? ['--environment', opts['--environment']]
        : []),
      ...(gitBranch ? ['--git-branch', gitBranch] : []),
      ...(deploymentId ? ['--deployment', deploymentId] : []),
      ...(opts['--project'] ? ['--project', opts['--project']] : []),
    ];
    const rerun = jsonNextStep(
      client,
      [
        'env',
        'pull',
        ...(rawFilename ? [rawFilename] : []),
        ...options,
        ...(skipConfirmation ? ['--yes'] : []),
      ],
      fix.when
    );
    // `--yes` is consent to overwrite the file that the user named. It does
    // not apply to a different file.
    const otherFile = jsonNextStep(
      client,
      ['env', 'pull', '<FILE>', ...options],
      'To pull to a different file. Replace <FILE> with its path'
    );
    // A placeholder is not a value, so it has no quotes.
    otherFile.command = otherFile.command.replace("'<FILE>'", '<FILE>');
    if (shouldEmitNonInteractiveCommandError(client)) {
      output.stopSpinner();
      writeTrackedActionRequired(client, {
        status: 'action_required',
        message: err.message,
        next: [rerun, otherFile],
        // `path` is the path to fix: the symbolic link, or the entry that is
        // not a regular file or not a directory.
        ...(err instanceof EnvFileSymlinkError
          ? {
              reason: AGENT_REASON.ENV_FILE_SYMLINK,
              data: { path: err.meta.path, kind: err.meta.kind },
            }
          : {
              reason: AGENT_REASON.UNSAFE_WRITE_PATH,
              data: { path: err.meta.path, problem: err.meta.problem },
            }),
      });
      return 1;
    }
    const recoveries = [
      { instruction: `${fix.instruction}, then run`, command: rerun.command },
      {
        instruction: 'Or pull to a different file',
        command: otherFile.command,
      },
    ];
    if (err instanceof EnvFileSymlinkError) {
      printEnvFileSymlinkError(err, recoveries);
    } else {
      printUnsafeWritePathError(err, recoveries);
    }
    return 1;
  }

  return 0;
}

export async function envPullCommandLogic(
  client: Client,
  filename: string,
  skipConfirmation: boolean,
  environment: string,
  link: ProjectLinked,
  gitBranch: string | undefined,
  cwd: string,
  source: EnvRecordsSource,
  deploymentId?: string,
  { oidcTokenOnly = false }: EnvPullOptions = {}
): Promise<EnvPullResult | undefined> {
  const fullPath = resolve(cwd, filename);
  // The check covers each path component below `root`. `cwd` can be a path
  // that the CLI built from checkout content: a directory argument, or the
  // repository root and the Root Directory of a repository link.
  const root = getWriteCheckRoot(client.cwd, cwd, link.repoRoot);
  await inspectWritableFile(fullPath, root).catch((err: unknown) => {
    throw toEnvFileSymlinkError(err, filename);
  });
  const head = tryReadHeadSync(fullPath, Buffer.byteLength(CONTENTS_PREFIX));
  const exists = typeof head !== 'undefined';
  const pullContext: EnvPullContext = {
    teamId: link.org.id,
    projectId: link.project.id,
    environment: environment || 'development',
    gitBranch,
    deploymentId,
  };
  const previousContext =
    exists && !oidcTokenOnly ? await readPullContext(fullPath) : null;
  // A file from a different context gets only the downloaded values. The
  // file of `vercel pull` with no record is handled in the same way: an
  // earlier CLI version wrote it, and its values can be from any project.
  const contextChanged = previousContext
    ? !samePullContext(previousContext, pullContext)
    : exists && !oidcTokenOnly && isPullCacheFile(fullPath);

  if (head === CONTENTS_PREFIX && !oidcTokenOnly) {
    output.log(`Overwriting existing ${chalk.bold(filename)} file`);
  } else if (exists && !skipConfirmation && !oidcTokenOnly) {
    if (client.nonInteractive) {
      const preserved = getPreservedArgsForEnvPull(
        renameOptionInArgs(client.argv, '--id', '--deployment')
      ).filter(arg => arg !== '--yes' && arg !== '-y');
      const suffix = preserved.length > 0 ? ` ${preserved.join(' ')}` : '';
      outputActionRequired(client, {
        status: 'action_required',
        reason: 'env_file_exists',
        message: `File ${param(filename)} already exists and was not created by Vercel CLI. Use --yes to overwrite or specify a different filename.`,
        next: [
          {
            command: getCommandNamePlain(`env pull ${filename} --yes${suffix}`),
            when: 'Overwrite this file',
          },
          {
            command: getCommandNamePlain(`env pull <filename>${suffix}`),
            when: 'Use a different filename',
          },
        ],
      });
    }
    if (
      !(await client.input.confirm(
        `Found existing file ${param(filename)}. Do you want to overwrite?`,
        false
      ))
    ) {
      output.log('Canceled');
      return;
    }
  }

  const projectSlugLink = link.org.slug
    ? formatProject(link.org.slug, link.project.name)
    : chalk.bold(link.project.name);

  const downloadMessage = oidcTokenOnly
    ? `Downloading a fresh \`${chalk.cyan(
        VERCEL_OIDC_TOKEN
      )}\` for ${projectSlugLink}`
    : gitBranch
      ? `Downloading \`${chalk.cyan(
          environment
        )}\` environment variables for ${projectSlugLink} and any overrides for branch ${chalk.cyan(
          gitBranch
        )}`
      : `Downloading \`${chalk.cyan(
          environment
        )}\` environment variables for ${projectSlugLink}`;

  output.log(downloadMessage);

  output.spinner('Downloading');

  const pullId = deploymentId || link.project.id;
  const pullResult = await pullEnvRecords(client, pullId, source, {
    target: environment || 'development',
    gitBranch,
  });
  // When pulling by deployment ID, use buildEnv which always contains the full
  // set of env vars. The `env` dict may only contain decryption keys when large
  // env encryption is active (the actual values are in an encrypted blob for
  // Lambda runtime use).
  const records = deploymentId ? pullResult.buildEnv : pullResult.env;

  let deltaString = '';
  let oldEnv;
  if (exists && !oidcTokenOnly) {
    oldEnv = await createEnvObject(fullPath);
  }

  let contents: string;
  let variables: string[] = [];
  let secretNotReturnedWarning: string | undefined;
  let fileChanged = true;
  const keptLocalKeys: string[] = [];
  const droppedKeys: string[] = [];
  const preservedLocalSecretKeys: string[] = [];
  let redactedSecretCount = 0;
  let placeholderSecretCount = 0;

  if (oidcTokenOnly) {
    const existingContents = exists ? await readFile(fullPath, 'utf8') : '';
    contents = updateOidcTokenContents(
      existingContents,
      records[VERCEL_OIDC_TOKEN] || undefined
    );
    fileChanged = contents !== existingContents;
  } else {
    const sensitiveKeys = await getRedactedSensitiveKeys(
      client,
      deploymentId ? undefined : link.project.id,
      source,
      environment,
      gitBranch,
      records
    );
    redactedSecretCount = sensitiveKeys.size;

    const mergedRecords: Record<string, string | undefined> = { ...records };
    for (const key of sensitiveKeys) {
      const localValue = oldEnv?.[key];
      if (
        !contextChanged &&
        localValue &&
        localValue !== SENSITIVE_PLACEHOLDER
      ) {
        mergedRecords[key] = localValue;
        preservedLocalSecretKeys.push(key);
      } else {
        mergedRecords[key] = SENSITIVE_PLACEHOLDER;
        placeholderSecretCount++;
      }
    }
    if (oldEnv) {
      for (const [key, value] of Object.entries(oldEnv)) {
        if (
          key in mergedRecords ||
          key === VERCEL_OIDC_TOKEN ||
          VARIABLES_TO_IGNORE.includes(key)
        ) {
          continue;
        }
        if (contextChanged) {
          droppedKeys.push(key);
        } else {
          mergedRecords[key] = value;
          keptLocalKeys.push(key);
        }
      }
    }

    variables = Object.keys(mergedRecords)
      .sort()
      .filter(key => !VARIABLES_TO_IGNORE.includes(key));
    contents =
      CONTENTS_PREFIX +
      formatPullContextLine(pullContext) +
      variables
        .map(key => `${key}="${escapeValue(mergedRecords[key])}"`)
        .join('\n') +
      '\n';

    if (oldEnv) {
      // `createEnvObject` drops double quotes from the old values, so compare
      // without them. Removing `\"` from the JSON text instead broke on a
      // value that ends with a backslash.
      const newEnv = Object.fromEntries(
        Object.entries(mergedRecords).map(([key, value]) => [
          key,
          value?.replace(/"/g, ''),
        ])
      );
      deltaString = buildDeltaString(oldEnv, newEnv);
    }
  }

  if (fileChanged) {
    // The env file holds secrets: it is owner-only.
    await writeFileNoFollow(fullPath, contents, root, { mode: 0o600 }).catch(
      (err: unknown) => {
        throw toEnvFileSymlinkError(err, filename);
      }
    );
  }

  if (deltaString) {
    output.print('\n' + deltaString);
  } else if (oldEnv && exists) {
    output.log('No changes found.');
  }

  if (keptLocalKeys.length > 0) {
    output.log(
      `Kept ${keptLocalKeys
        .sort()
        .map(key => chalk.bold(key))
        .join(', ')} (defined locally, not found in the ${chalk.cyan(
        environment
      )} Environment)`
    );
  }

  if (droppedKeys.length > 0) {
    output.log(
      `Removed ${droppedKeys
        .sort()
        .map(key => chalk.bold(key))
        .join(', ')} (${
        previousContext
          ? 'the file was pulled for a different project, environment, Git branch, or deployment'
          : 'the file has no record of the project it was pulled for'
      })`
    );
  }

  if (redactedSecretCount > 0) {
    const preservedMessage =
      preservedLocalSecretKeys.length > 0
        ? ` Kept ${preservedLocalSecretKeys.length} existing local ${
            preservedLocalSecretKeys.length === 1 ? 'value' : 'values'
          }.`
        : '';
    const placeholderMessage =
      placeholderSecretCount > 0
        ? ` Wrote "${SENSITIVE_PLACEHOLDER}" ${
            placeholderSecretCount === 1
              ? 'as a placeholder'
              : 'as placeholders'
          } for the remaining ${
            placeholderSecretCount === 1 ? 'value' : 'values'
          }; replace ${placeholderSecretCount === 1 ? 'it' : 'them'} with local-only values.`
        : '';
    secretNotReturnedWarning = `${getUnavailableSecretValuesMessage(
      environment,
      redactedSecretCount
    )}${preservedMessage}${placeholderMessage}`;
    printEnvPullWarning(secretNotReturnedWarning);
  }

  const result: EnvPullResult = {
    path: fullPath,
    variables,
    ...(secretNotReturnedWarning ? { secretNotReturnedWarning } : {}),
  };

  let isGitIgnoreUpdated = false;
  const fileExistsAfterPull = exists || contents.length > 0;
  if (filename === '.env.local' && fileExistsAfterPull) {
    // When the file is `.env.local`, we also add it to `.gitignore`
    // to avoid accidentally committing it to git.
    // We use '.env*' to match the default .gitignore from
    // create-next-app template. See:
    // https://github.com/vercel/next.js/commit/09a385669b3757ef59065138901eb3084d35d418
    const rootPath = link.repoRoot ?? cwd;
    isGitIgnoreUpdated = await addToGitIgnore(rootPath, '.env*');
  }

  if (!fileChanged && !isGitIgnoreUpdated) {
    output.stopSpinner();
    return result;
  }

  output.print('\n');
  if (!fileChanged) {
    printAlignedLabel('Updated', `.gitignore for ${filename}`, { gutter: '✓' });
    return result;
  }
  printAlignedLabel(
    exists ? 'Updated' : 'Created',
    `${filename} file${isGitIgnoreUpdated ? ' and added it to .gitignore' : ''}`,
    { gutter: '✓' }
  );
  return result;
}

function escapeValue(value: string | undefined) {
  return value
    ? value
        .replace(new RegExp('\n', 'g'), '\\n') // combine newlines (unix) into one line
        .replace(new RegExp('\r', 'g'), '\\r') // combine newlines (windows) into one line
    : '';
}
