import type Client from '../../../util/client';
import { isAPIError } from '../../../util/errors-ts';
import { getGlobalFlagsFromArgs } from '../../../util/arg-common';
import { getCommandNamePlain } from '../../../util/pkg-name';
import { readStdinText } from '../../../util/input/read-standard-input';
import { remoteText } from '../../../util/output/remote-text';
import {
  withWarnings,
  type DeprecatedOptionWarning,
} from '../../../util/renamed-option';
import { ciDisplayText, quoteCiCommandArg } from '../../../util/ci/output';
import {
  AGENT_REASON,
  AGENT_STATUS,
} from '../../../util/agent-output-constants';
import type { CiEnvVar, CiEnvVarType } from '../../../util/ci/api';
import { resolveCiContext, type CiContext } from '../context';
import { failCi, invalidCiArguments } from '../errors';

// These mirror the API's limits so bad input fails before any request.
const NAME_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const NAME_MAX_LENGTH = 128;
const VALUE_MAX_BYTES = 16 * 1024;

const NAME_RULES = `A name starts with a letter or underscore, contains only letters, digits, and underscores, and is at most ${NAME_MAX_LENGTH} characters.`;

const PLACEHOLDER = /^<[A-Z]+>$/;

/**
 * `vercel ci env <args>` with the run's global options, so it reaches the
 * same team and directory. Unlike `buildCiCommand`, it leaves `<NAME>`-style
 * placeholders unquoted and drops `--yes`, which `ci env list` rejects.
 */
export function ciEnvCommand(client: Client, args: string[]): string {
  return getCommandNamePlain(
    ['ci', 'env', ...args, ...getGlobalFlagsFromArgs(client.argv.slice(2))]
      .map(arg => (PLACEHOLDER.test(arg) ? arg : quoteCiCommandArg(arg)))
      .join(' ')
  );
}

export type CiEnvTarget = Pick<CiContext, 'repo' | 'accountId'> & {
  /** `owner/name`, safe to print. */
  repoName: string;
  /** `--remote <NAME>` when a later command needs it to reach this repository. */
  remoteArgs: string[];
};

/**
 * Resolves the repository whose Vercel CI environment variables a command
 * acts on, or returns the exit code after reporting why it couldn't.
 */
export async function resolveCiEnvTarget(
  client: Client,
  options: { remote: string | undefined; asJson: boolean; action: string }
): Promise<CiEnvTarget | number> {
  const context = await resolveCiContext(client, {
    remote: options.remote,
    nonInteractive: options.asJson,
    action: options.action,
  });
  if (typeof context === 'number') {
    return context;
  }
  return {
    repo: context.repo,
    repoName: ciDisplayText(context.git.repository),
    accountId: context.accountId,
    remoteArgs:
      options.remote !== undefined || context.remoteName !== 'origin'
        ? ['--remote', context.remoteName]
        : [],
  };
}

function nameProblem(name: string): string | undefined {
  return name.length <= NAME_MAX_LENGTH && NAME_PATTERN.test(name)
    ? undefined
    : NAME_RULES;
}

/**
 * Returns the variable name from argv or the `Name?` prompt, or the exit code
 * after reporting why there isn't a valid one. An invalid name is never
 * echoed, since it may be a value passed in the wrong place.
 *
 * `canAsk` must be false when stdin carries the value (`--value -`): the
 * prompt would read the value as the name and echo it.
 */
export async function resolveCiEnvName(
  client: Client,
  name: string | undefined,
  options: {
    canAsk: boolean;
    verb: 'add' | 'update' | 'remove';
    /** Options already passed, to keep in the recovery command. */
    keepArgs: string[];
  }
): Promise<string | number> {
  const action = `${options.verb} a Vercel CI environment variable`;
  if (name !== undefined) {
    const problem = nameProblem(name);
    return problem
      ? invalidCiArguments(
          client,
          `Can't ${action}. The name is invalid. ${problem}`
        )
      : name;
  }
  if (!options.canAsk) {
    return failCi(client, {
      reason: AGENT_REASON.MISSING_NAME,
      message: `Can't ${action} without a name in non-interactive mode.`,
      next: [
        {
          command: ciEnvCommand(client, [
            options.verb,
            '<NAME>',
            ...options.keepArgs,
          ]),
          when: 'Replace <NAME> with the variable name',
        },
      ],
    });
  }
  return client.input.text({
    message: 'Name?',
    validate: value => nameProblem(value) ?? true,
  });
}

/**
 * Returns the variable value from `--value`, stdin (`--value -`), or the
 * `Value?` prompt, or the exit code after reporting why there isn't one. The
 * value is never echoed, in output or in an error.
 */
export async function resolveCiEnvValue(
  client: Client,
  value: string | undefined,
  options: {
    canAsk: boolean;
    /** Completes "Can't …". */
    action: string;
    /** The `ci env` arguments that repeat this command, without `--value`. */
    retryArgs: string[];
    masked: boolean;
  }
): Promise<string | number> {
  const { action } = options;
  let resolved: string;
  if (value === '-') {
    if (client.stdin.isTTY) {
      return invalidCiArguments(
        client,
        `Can't ${action}. --value - reads the value from stdin, but nothing is piped in. Pipe or redirect the value, or omit --value to be prompted.`
      );
    }
    try {
      // Leaves room for the one trailing newline that reading drops.
      resolved = await readStdinText(client.stdin, VALUE_MAX_BYTES + 2);
    } catch (err) {
      if ((err as { type?: string }).type !== 'entity.too.large') {
        throw err;
      }
      return valueTooLong(client, action);
    }
    if (resolved === '') {
      return failCi(client, {
        reason: AGENT_REASON.MISSING_VALUE,
        message: `Can't ${action}. --value - read an empty value from stdin.`,
      });
    }
  } else if (value !== undefined) {
    resolved = value;
  } else if (!options.canAsk) {
    return failCi(client, {
      reason: AGENT_REASON.MISSING_VALUE,
      message: `Can't ${action} without a value in non-interactive mode.`,
      next: [
        {
          command: ciEnvCommand(client, [...options.retryArgs, '--value', '-']),
          when: 'Pipe the value on stdin',
        },
      ],
    });
  } else {
    resolved = await client.input.text({
      message: 'Value?',
      validate: answer => (answer ? true : 'Enter a value.'),
      ...(options.masked && {
        transformer: (answer: string) => '*'.repeat(answer.length),
      }),
    });
  }
  return Buffer.byteLength(resolved, 'utf8') > VALUE_MAX_BYTES
    ? valueTooLong(client, action)
    : resolved;
}

function valueTooLong(client: Client, action: string): number {
  return invalidCiArguments(
    client,
    `Can't ${action}. The value is larger than ${VALUE_MAX_BYTES / 1024} KB.`
  );
}

/**
 * The `--remote` and `--value -` a run passed, for a recovery command built
 * before the repository is resolved. A literal `--value` is never repeated.
 */
export function passedCiEnvArgs(flags: {
  '--remote'?: string;
  '--value'?: string;
}): string[] {
  return [
    ...(flags['--remote'] === undefined ? [] : ['--remote', flags['--remote']]),
    ...(flags['--value'] === '-' ? ['--value', '-'] : []),
  ];
}

export function formatCiEnvType(type: CiEnvVarType): string {
  return type === 'secret' ? 'Secret' : 'Config';
}

/** The result document of a write: the variable, never its value. */
export function writeCiEnvResult(
  client: Client,
  target: CiEnvTarget,
  result: {
    variable: CiEnvVar;
    outcome: 'added' | 'updated' | 'removed';
    message: string;
    /** What a human run prints with `!`, such as a deprecated `--yes`. */
    warnings?: DeprecatedOptionWarning[];
  }
): number {
  const payload = withWarnings(
    {
      variable: result.variable,
      outcome: result.outcome,
      next: [
        {
          command: ciEnvCommand(client, ['list', ...target.remoteArgs]),
          when: 'List the Vercel CI environment variables of this repository',
        },
      ],
    },
    result.warnings ?? []
  );
  const document = client.nonInteractive
    ? { status: AGENT_STATUS.OK, ...payload, message: result.message }
    : payload;
  client.stdout.write(`${JSON.stringify(document, null, 2)}\n`);
  return 0;
}

export function envNotFound(
  client: Client,
  target: CiEnvTarget,
  name: string
): number {
  return failCi(client, {
    reason: AGENT_REASON.ENV_NOT_FOUND,
    message: `Couldn't find Vercel CI environment variable ${name} for ${target.repoName}.`,
    next: [
      {
        command: ciEnvCommand(client, ['list', ...target.remoteArgs]),
        when: 'List the variables this repository has',
      },
    ],
  });
}

/**
 * Reports a failed Vercel CI environment variable request. The API's message
 * is never shown: a write's request carries the value, so its message could
 * quote it.
 */
export function handleCiEnvApiError(
  client: Client,
  err: unknown,
  context: {
    /** Completes "Can't …" and "Failed to …". */
    action: string;
    target: CiEnvTarget;
    /** The variable a write names; absent for `list`. */
    name?: string;
    write: boolean;
  }
): number {
  if (!isAPIError(err)) {
    throw err;
  }
  const { action, target, name } = context;
  const { repoName } = target;
  const listStep = (when: string) => ({
    command: ciEnvCommand(client, ['list', ...target.remoteArgs]),
    when,
  });

  switch (err.status) {
    case 400:
      if (err.code === 'env_key_reserved') {
        return invalidCiArguments(
          client,
          `Can't ${action}. Vercel CI reserves that name. Choose another name.`
        );
      }
      break;
    case 403:
      return failCi(client, {
        reason: AGENT_REASON.PERMISSION_DENIED,
        message: `Can't ${action}. You don't have permission to manage Vercel CI environment variables for this team.`,
      });
    case 404:
      // The API answers 404 for a missing variable and for a repository this
      // team hasn't connected; only the code tells them apart.
      return err.code === 'id_not_found' && name
        ? envNotFound(client, target, name)
        : failCi(client, {
            reason: AGENT_REASON.NOT_FOUND,
            message: `Couldn't find ${repoName} connected to a project on this team. Connect the repository to a project, or pass the team that owns it with --scope.`,
          });
    case 409:
      if (err.code === 'MAX_ENVS_EXCEEDED') {
        return failCi(client, {
          reason: AGENT_REASON.CONFLICT,
          message: `Can't ${action}. ${repoName} has reached its limit of Vercel CI environment variables.`,
          next: [listStep('Find variables to remove')],
        });
      }
      if (err.code === 'ENV_CONFLICT' && name) {
        return failCi(client, {
          reason: AGENT_REASON.CONFLICT,
          message: `Can't ${action}. ${repoName} already has a variable with that name.`,
          next: [
            {
              command: ciEnvCommand(client, [
                'update',
                name,
                ...target.remoteArgs,
              ]),
              when: 'Replace its value instead',
            },
          ],
        });
      }
      break;
    case 429:
      return failCi(client, {
        reason: AGENT_REASON.RATE_LIMITED,
        message: `Failed to ${action}. Too many requests. Wait a moment, then try again.`,
      });
  }

  return failCi(client, {
    reason: AGENT_REASON.API_ERROR,
    message: `Failed to ${action}.`,
    data: {
      httpStatus: err.status,
      ...(typeof err.code === 'string' && { code: remoteText(err.code) }),
    },
    ...(context.write &&
      err.status >= 500 && {
        hint: 'The change may still have been applied.',
        next: [listStep('Check the variables before running this again')],
      }),
  });
}
