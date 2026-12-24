import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import plural from 'pluralize';
import { errorToString, isErrnoException } from '@vercel/error-utils';
import type { ProjectEnvVariable } from '@vercel-internals/types';
import type Client from '../../util/client';
import { getOrgSlug } from '../../util/app';
import {
  shouldEmitNonInteractiveCommandError,
  writeAgentError,
} from '../../util/agent-output';
import { resolveEnvVarTypeOption } from '../../util/env/env-var-config-secret-ui';
import {
  envTargetChoices,
  isValidEnvTarget,
  parseEnvTargetArg,
} from '../../util/env/env-target';
import { SENSITIVE_ENV_CHALLENGE_REASON } from '../../util/env/get-env-records';
import { isKnownError } from '../../util/env/known-error';
import { getApiPublicPrefix } from '../../util/env/validate-env';
import { withChallengeRecovery } from '../../util/challenge-recovery';
import { printError } from '../../util/error';
import { isAPIError } from '../../util/errors-ts';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { readStdinText } from '../../util/input/read-standard-input';
import { runWithJsonOutput, writeJsonResult } from '../../util/json-output';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import { getCommandNamePlain } from '../../util/pkg-name';
import { resolveProjectContext } from '../../util/projects/resolve-project-context';
import {
  getSelectedScope,
  rejectTargetConflict,
} from '../../util/projects/target-conflict';
import { ENV_PLACEHOLDER, protectArgValues } from '../../util/redact-args';
import {
  getCustomEnvironments,
  pickCustomEnvironment,
} from '../../util/target/get-custom-environments';
import { EnvSetTelemetryClient } from '../../util/telemetry/commands/env/set';
import output from '../../output-manager';
import { formatEnvironmentTargets, replacesExisting } from './add';
import { setSubcommand } from './command';

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SOURCE = 'source=vercel-cli%3Aenv%3Aset';
const MAX_STDIN_BYTES = 1024 * 1024;

interface Variable {
  key: string;
  value: string;
}

const isOnly = (list: string[], name: string) =>
  list.length === 1 && list[0] === name;

/** Registers each `NAME=VALUE` token, so that no suggested command repeats a value. */
export function protectVariableArgs(argv: readonly string[]): void {
  protectArgValues(
    argv.filter(arg => arg.includes('=') && !arg.startsWith('-'))
  );
}

export default async function set(client: Client, argv: string[]) {
  protectVariableArgs(argv);
  if (argv.includes('--json')) {
    return runWithJsonOutput(client, () => setEnv(client, argv, true));
  }
  return setEnv(client, argv, false);
}

/**
 * Reports a failure: an error document for `--json` and non-interactive
 * runs, otherwise the human error. A message never holds a value.
 */
function fail(
  client: Client,
  reason: string,
  message: string,
  exitCode: number
): number {
  if (shouldEmitNonInteractiveCommandError(client)) {
    writeAgentError(client, { status: 'error', reason, message });
  } else {
    output.fatal(message);
  }
  return exitCode;
}

/**
 * Reads one `NAME=VALUE` argument or file line. A file line can have one pair
 * of matching quotes around the value, with nothing after the closing quote.
 * A problem is returned as a message that names `where` (an argument position
 * or a line number) and never repeats the text.
 */
function parseVariable(
  text: string,
  where: string,
  fromFile: boolean
): Variable | string {
  const equals = text.indexOf('=');
  if (equals < 1) {
    return `${where}: not in the NAME=VALUE form.`;
  }
  let key = text.slice(0, equals);
  let value = text.slice(equals + 1);
  if (fromFile) {
    key = key.trim();
    const hasComment = /\s#/.test(value);
    value = value.trim();
    const quote = value[0];
    if (quote === '"' || quote === "'") {
      if (value.indexOf(quote, 1) !== value.length - 1) {
        return `${where}: the value must end at its closing quote.`;
      }
      value = value.slice(1, -1);
      // `vercel env pull` writes a line break as `\n` or `\r` in double quotes.
      if (quote === '"') {
        value = value.replace(/\\n/g, '\n').replace(/\\r/g, '\r');
      }
    } else if (hasComment) {
      return `${where}: a value with " #" must be in quotes.`;
    }
  }
  if (!NAME.test(key)) {
    return `${where}: the name is not valid. Use letters, digits and underscores, with no digit first.`;
  }
  // A suggested command has this text in place of each value.
  if (value === ENV_PLACEHOLDER) {
    return `${where}: give the value in place of ${ENV_PLACEHOLDER}.`;
  }
  return { key, value };
}

async function setEnv(
  client: Client,
  argv: string[],
  json: boolean
): Promise<number> {
  let parsed;
  try {
    parsed = parseArguments(argv, getFlagsSpecification(setSubcommand.options));
  } catch (err) {
    if (client.nonInteractive) {
      return fail(client, 'invalid_arguments', errorToString(err), 2);
    }
    printError(err);
    return 2;
  }
  const { args, flags } = parsed;
  const file = flags['--file'] ?? flags['--from-file'];
  const gitBranch = flags['--git-branch'];
  const force = Boolean(flags['--force']);

  const telemetry = new EnvSetTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliArgumentVariable(args);
  telemetry.trackCliOptionProject(flags['--project']);
  telemetry.trackCliOptionEnvironment(flags['--environment']);
  telemetry.trackCliOptionGitBranch(gitBranch);
  telemetry.trackCliOptionType(flags['--type']);
  telemetry.trackCliOptionFile(flags['--file']);
  telemetry.trackCliOptionFromFile(flags['--from-file']);
  telemetry.trackCliFlagForce(flags['--force']);
  telemetry.trackCliFlagJson(flags['--json']);

  // All the input is checked before the first request.
  const problems: string[] = [];
  const variables: Variable[] = [];
  const add = (text: string, where: string, fromFile: boolean) => {
    const variable = parseVariable(text, where, fromFile);
    if (typeof variable === 'string') {
      problems.push(variable);
    } else if (variables.some(({ key }) => key === variable.key)) {
      problems.push(`The name ${variable.key} is given more than one time.`);
    } else {
      variables.push(variable);
    }
  };
  args.forEach((arg, index) => add(arg, `Argument ${index + 1}`, false));
  if (flags['--file'] !== undefined && flags['--from-file'] !== undefined) {
    problems.push("Can't use --file with --from-file.");
  } else if (file === '-' && client.stdin.isTTY) {
    problems.push("Can't read --file - from a terminal. Pipe the lines in.");
  } else if (file !== undefined) {
    let text: string;
    try {
      text =
        file === '-'
          ? await readStdinText(client.stdin, MAX_STDIN_BYTES)
          : await readFile(resolve(client.cwd, file), 'utf8');
    } catch (err) {
      // The path is not shown: an option can take a variable as its value.
      const code = isErrnoException(err) ? ` (${err.code})` : '';
      return fail(client, 'invalid_arguments', `Can't read --file${code}.`, 2);
    }
    text.split(/\r?\n/).forEach((raw, index) => {
      const line = raw.trim();
      if (line !== '' && !line.startsWith('#')) {
        add(line, `Line ${index + 1}`, true);
      }
    });
  }
  const environments = parseEnvTargetArg(
    (flags['--environment'] ?? []).join(',')
  );
  const typeOption = resolveEnvVarTypeOption({ type: flags['--type'] });
  if (variables.length === 0 && problems.length === 0) {
    problems.push('Give NAME=VALUE arguments or --file <PATH>.');
  }
  // An option takes the argument after it as its value. A value with "=" is
  // a variable in the wrong place, and no later message can repeat it.
  for (const option of ['--project', '--git-branch', '--type'] as const) {
    if (flags[option]?.includes('=')) {
      problems.push(`${option} needs a value before the variables.`);
    }
  }
  if (environments.length === 0) problems.push('--environment is required.');
  if (typeOption.error && !flags['--type']?.includes('=')) {
    problems.push(typeOption.error);
  }
  // The value of a name with a public prefix is in the code of the site, so
  // the API refuses that name as a Secret.
  const publicNames = variables
    .map(({ key }) => key)
    .filter(key => getApiPublicPrefix(key));
  if (typeOption.explicitVisibility === 'secret' && publicNames.length > 0) {
    problems.push(
      `A name with a public prefix cannot be a Secret: ${publicNames.join(', ')}.`
    );
  }
  if (gitBranch && !isOnly(environments, 'preview')) {
    problems.push(
      'A Git branch can only be set when Preview is the only selected environment.'
    );
  }
  if (problems.length > 0) {
    return fail(
      client,
      'invalid_arguments',
      `Can't set Environment Variables. ${problems.join(' ')}`,
      2
    );
  }

  // The link of a checkout must not override the team that --scope selects.
  const selectedScope = getSelectedScope(client);
  const link = await resolveProjectContext({
    client,
    projectNameOrId: flags['--project'],
    allowOwnerLookupFallback: true,
    allowProjectLookupFallback: true,
    // No request of this command shows the project ID in the `--debug` output.
    redactUrl: true,
  });
  if (link.status === 'error') {
    return link.exitCode;
  }
  if (link.status === 'not_linked') {
    return fail(
      client,
      'not_linked',
      `Your codebase isn't linked to a project on Vercel. Run \`${getCommandNamePlain('link')}\` or pass --project.`,
      1
    );
  }
  const conflict = await rejectTargetConflict(client, link, selectedScope, {
    commandName: 'vercel env set',
    projectOption: flags['--project'],
    argumentsHint: '<variable>',
  });
  if (conflict !== undefined) return conflict;
  client.config.currentTeam =
    link.org.type === 'team' ? link.org.id : undefined;
  const { project } = link;

  const envUrl = `/v10/projects/${encodeURIComponent(project.id)}/env`;
  const [{ envs }, customEnvironments] = await Promise.all([
    // `redactUrl` keeps the project ID out of the `--debug` line.
    withChallengeRecovery(
      client,
      () =>
        client.fetch<{ envs: ProjectEnvVariable[] }>(`${envUrl}?${SOURCE}`, {
          redactUrl: true,
        }),
      SENSITIVE_ENV_CHALLENGE_REASON
    ),
    environments.every(name => isValidEnvTarget(name))
      ? []
      : getCustomEnvironments(client, project.id, { redactUrl: true }),
  ]);
  const targets: string[] = [];
  for (const name of environments) {
    const target = isValidEnvTarget(name)
      ? name
      : pickCustomEnvironment(customEnvironments, name)?.id;
    if (!target) {
      // The name is not shown: an option can take a variable as its value.
      const valid = [
        ...envTargetChoices.map(choice => choice.value),
        ...customEnvironments.map(environment => environment.slug),
      ];
      return fail(
        client,
        'invalid_environment',
        `Can't set Environment Variables. --environment has an environment that does not exist. Valid environments: ${valid.join(', ')}.`,
        2
      );
    }
    targets.push(target);
  }
  // The default of `env add`: Config for Development only and for a name with
  // a public prefix, otherwise Secret.
  const typeOf = (name: string) =>
    typeOption.explicitVisibility ??
    (isOnly(targets, 'development') || publicNames.includes(name)
      ? 'config'
      : 'secret');

  const names = variables.map(({ key }) => key);
  const existing = names.filter(name =>
    replacesExisting(
      envs.filter(env => env.key === name),
      targets,
      gitBranch
    )
  );
  if (existing.length > 0 && !force) {
    return fail(
      client,
      'conflict',
      `Can't set Environment Variables without --force. The same environment already has: ${existing.join(', ')}.`,
      1
    );
  }

  const target = targets.filter(name => isValidEnvTarget(name));
  const customEnvironmentIds = targets.filter(name => !isValidEnvTarget(name));
  const body = variables.map(({ key, value }) => ({
    type: typeOf(key) === 'secret' ? 'sensitive' : 'encrypted',
    key,
    value,
    target,
    ...(customEnvironmentIds.length > 0 ? { customEnvironmentIds } : {}),
    ...(gitBranch ? { gitBranch } : {}),
    visibility: typeOf(key),
  }));
  let response: {
    created?: Array<{ key?: string }> | { key?: string };
    failed?: Array<{ error?: { code?: string; envVarKey?: string } }>;
  } | null;
  output.spinner('Saving…');
  try {
    // `client.fetch()` encodes a plain object only, and this body is a list.
    // The request is sent one time: a second one after a lost answer would
    // report each saved variable as a conflict.
    response = await client.fetch(`${envUrl}${force ? '?upsert=true' : ''}`, {
      method: 'POST',
      redactUrl: true,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body),
      retry: { retries: 0 },
    });
  } catch (err: unknown) {
    if (isAPIError(err) && (client.nonInteractive || isKnownError(err))) {
      return fail(client, 'api_error', err.serverMessage, 1);
    }
    throw err;
  } finally {
    output.stopSpinner();
  }

  // The API saves each variable separately and lists those that it refused.
  // Only the name and the code are read: an entry can also hold the value.
  // A variable that is in the two lists is saved: the API adds an error for
  // a policy and saves the variable.
  const created = new Set(
    [response?.created ?? []].flat().map(({ key }) => key)
  );
  const codes = new Map<string, string>();
  for (const { error } of response?.failed ?? []) {
    const name = error?.envVarKey ?? 'unknown';
    if (!created.has(name)) codes.set(name, error?.code ?? 'unknown');
  }
  const saved = names.filter(name => !codes.has(name)).length;
  if (json) {
    writeJsonResult(client, {
      results: names.map(name => {
        const code = codes.get(name);
        const type = typeOf(name);
        const outcome = existing.includes(name) ? 'replaced' : 'added';
        return code
          ? {
              name,
              environments: targets,
              type,
              outcome: 'failed',
              error: { code },
            }
          : { name, environments: targets, type, outcome };
      }),
      summary: {
        succeeded: saved,
        failed: names.length - saved,
        skipped: 0,
        unknown: 0,
      },
    });
    // The bulk result is the whole report, so no error document follows it.
    if (codes.size > 0 && client.jsonMode) {
      client.jsonMode.errorWritten = true;
    }
    return codes.size > 0 ? 1 : 0;
  }
  if (codes.size > 0) {
    const refused = [...codes].map(([name, code]) => `${name} (${code})`);
    return fail(
      client,
      'api_error',
      `Set ${saved} of ${names.length} Environment Variables. The API refused: ${refused.join(', ')}.`,
      1
    );
  }

  const added = names.filter(name => !existing.includes(name));
  const count = `${saved} Environment ${plural('Variable', saved)}`;
  const owner = await getOrgSlug(client, link.org);
  const shown = formatEnvironmentTargets(targets, customEnvironments);
  output.print('\n');
  printAlignedLabel('Set', count, { gutter: '✓' });
  if (added.length > 0) printAlignedLabel('Added', added.join(', '));
  if (existing.length > 0) printAlignedLabel('Replaced', existing.join(', '));
  // The link file can supply these names, so they are remote text.
  printAlignedLabel(
    'Project',
    `${remoteText(owner)}/${remoteText(project.name)}`
  );
  printAlignedLabel('Environments', shown);
  const configs = names.filter(name => typeOf(name) === 'config');
  printAlignedLabel(
    'Type',
    configs.length === names.length
      ? 'Config'
      : configs.length === 0
        ? 'Secret'
        : `Secret. Config: ${configs.join(', ')}`
  );
  // The names are the answer for a script. On a terminal the receipt has them.
  if (!client.stdout.isTTY || client.nonInteractive) {
    client.stdout.write(`${names.join('\n')}\n`);
  }
  return 0;
}
