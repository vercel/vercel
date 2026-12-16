import type { Failure } from '@vercel/board/cli';
import { getPlatformEnv } from '@vercel/build-utils';
import { errorToString } from '@vercel/error-utils';
import output from '../../output-manager';
import {
  shouldEmitNonInteractiveCommandError,
  writeActionRequired,
  writeAgentError,
} from '../../util/agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import {
  GLOBAL_CLI_FLAG_NAMES,
  globalCliFlagTakesValue,
} from '../../util/arg-common';
import type Client from '../../util/client';
import { getFlagValue } from '../../util/delegated-cli';
import { printError } from '../../util/error';
import fetch from '../../util/fetch';
import getScope from '../../util/get-scope';
import { startJsonOutput } from '../../util/json-output';
import { wantsMachineReadableOutput } from '../../util/output-format';
import pkg from '../../util/pkg';
import { helpCommand } from '../../util/output/help-format';
import { createHelpTheme } from '../../util/output/help-theme';
import { remoteText } from '../../util/output/remote-text';
import { recordCliError } from '../../util/telemetry/cli-error';

/** A team's slug, which an error may name: `vercel.json`'s scope is the checkout's text. */
const TEAM_SLUG = /^[a-z0-9][a-z0-9-]*$/;

/** The board CLI's own `--help` and `--version`, which mean the same there. */
const BOARD_GLOBALS = new Set(['--help', '-h', '--version', '-v']);

/**
 * `args` split into the Vercel CLI's global options, which it has already
 * applied (`--cwd`, `--debug`) or which come back as values (`--scope`,
 * `--token`), and the rest, for the board CLI, whose parser knows none of them.
 * Everything from `--` on is the board CLI's, as text: `-- --token x` is a
 * message, not a token.
 */
function splitGlobalOptions(args: string[]) {
  const globals: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') {
      rest.push(...args.slice(i));
      break;
    }
    const name = arg.split('=', 1)[0];
    if (!GLOBAL_CLI_FLAG_NAMES.has(name) || BOARD_GLOBALS.has(name)) {
      rest.push(arg);
      continue;
    }
    globals.push(arg);
    if (
      !arg.includes('=') &&
      globalCliFlagTakesValue(name) &&
      i + 1 < args.length
    ) {
      globals.push(args[++i]);
    }
  }
  return { globals, rest };
}

function restoreEnv(name: string, value: string | undefined) {
  if (typeof value === 'string') {
    process.env[name] = value;
  } else {
    delete process.env[name];
  }
}

/**
 * A failure the board CLI hands back, shown as this CLI shows its own: with
 * `--json`, the agent payload on stderr; in non-interactive mode, on stdout;
 * otherwise the headline after `✗`, then each way out, a command or a
 * sentence. The board CLI answers the exit code.
 */
function showFailure(
  client: Client,
  failure: Failure,
  json: boolean,
  commandLine: (argv: readonly string[]) => string
) {
  const ways = failure.next ?? [];
  const next = ways.flatMap(({ instruction, argv }) =>
    argv ? [{ command: commandLine(argv), when: instruction }] : []
  );
  const hint = ways
    .flatMap(({ instruction, argv }) => (argv ? [] : [instruction]))
    .join(' ');
  // With `--json`, stdout holds only the result: the error document goes to stderr.
  if (json && !client.jsonMode) startJsonOutput(client);
  if (json || shouldEmitNonInteractiveCommandError(client)) {
    // `data` has the board's own error, which says why: the headline says what failed.
    const payload = {
      reason: failure.reason,
      message: failure.message,
      ...(next.length ? { next } : {}),
      ...(hint ? { hint } : {}),
      ...(failure.data ? { data: failure.data } : {}),
    };
    if (failure.actionRequired) {
      writeActionRequired(client, {
        status: AGENT_STATUS.ACTION_REQUIRED,
        ...payload,
      });
    } else {
      writeAgentError(client, { status: AGENT_STATUS.ERROR, ...payload });
    }
    return;
  }
  // Its reason, for telemetry: `fatal` records none over it.
  recordCliError({ code: failure.reason });
  output.fatal(
    [
      failure.message,
      ...(failure.details ?? []),
      ...(failure.context ?? []).map(
        ([label, value]) => `${label.padEnd(14)}  ${value}`
      ),
    ]
      .map(remoteText)
      .join('\n')
  );
  if (!ways.length) return;
  const theme = createHelpTheme(client.stderr);
  const lines = ways.map(({ instruction, argv }) =>
    argv
      ? `  ${instruction}:\n${helpCommand(
          commandLine(argv),
          argv.filter(arg => /^<[A-Z_]+>$/.test(arg)),
          theme
        )}`
      : `  ${remoteText(instruction)}`
  );
  output.print(`\n${lines.join('\n')}\n`);
}

/** `--version` or `-v` before any `--`: the CLI's version, at any depth, as everywhere. */
function asksForVersion(args: string[]) {
  const end = args.indexOf('--');
  return (end === -1 ? args : args.slice(0, end)).some(
    arg => arg === '--version' || arg === '-v'
  );
}

/**
 * The team whose board to use with a login, as every command resolves its
 * own: `--scope` (resolved at startup), `VERCEL_ORG_ID`, the link, then the
 * team `vercel switch` saved or the account's default. An agent that can't
 * prompt never uses those last two: it gets the one team it can tell, or stops
 * with `missing_scope`.
 */
async function resolveTeam(
  client: Client,
  explicit: boolean
): Promise<string | null> {
  if (explicit) return client.config.currentTeam ?? null;
  const orgId = getPlatformEnv('ORG_ID');
  if (orgId) return orgId;
  const { team } = await getScope(client, { resolveLocalScope: true });
  return team?.id ?? null;
}

/** A usage error before board runs, as everywhere. */
function usageError(
  client: Client,
  reason: string,
  message: string,
  hint: string
): number {
  if (
    wantsMachineReadableOutput(undefined, client.argv) ||
    shouldEmitNonInteractiveCommandError(client)
  ) {
    writeAgentError(client, {
      status: AGENT_STATUS.ERROR,
      reason,
      message,
      hint,
    });
  } else {
    recordCliError({ code: reason });
    output.fatal(message);
    output.print(`\n  ${hint}\n`);
  }
  return 2;
}

/**
 * How board's requests to Vercel's API go with this CLI's login: with the
 * headers it builds for each one (`Bearer`, or `DPoP` and a proof signed for
 * that method and URL) and a new proof when a DPoP server asks for one, through
 * this CLI's fetch.
 */
function asThisLogin(client: Client): typeof globalThis.fetch {
  return async (input, init = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    const response = await client.fetchWithAuthHeaders(
      init.method ?? 'GET',
      url,
      init.body,
      authHeaders =>
        fetch(url, {
          ...init,
          headers: {
            ...Object.fromEntries(new Headers(init.headers)),
            ...authHeaders,
          },
        })
    );
    return response as unknown as Response;
  };
}

/**
 * `vercel board` runs the board CLI from `@vercel/board` in this process. It
 * owns its commands, help, and output, and reaches the board of the team this
 * CLI resolves, as you: with this CLI's login, as every command, wherever it
 * runs. Board asks for your login and the team only when a request needs them,
 * so help, a typo, or misuse never refreshes a login or looks a team up. With
 * no login, as in a CI job with no Vercel token, board runs on credentials it
 * finds itself. Its failures and warnings show as this CLI's own.
 */
export default async function board(client: Client) {
  const argv = client.argv.slice(2);
  const commandIndex = argv.indexOf('board');
  const rootArgs = commandIndex === -1 ? argv : argv.slice(0, commandIndex);
  const { globals, rest } = splitGlobalOptions(
    commandIndex === -1 ? [] : argv.slice(commandIndex + 1)
  );
  // Before `board` or after it, as everywhere: startup resolved `--scope`
  // (or `--team`) to the team it names.
  const given = [...rootArgs, ...globals];
  const explicit =
    getFlagValue(given, ['--scope', '-S', '--team', '-T']) !== undefined;
  const token = getFlagValue(given, ['--token', '-t']);
  const orgId = getPlatformEnv('ORG_ID');
  const loggedIn = Boolean(client.authConfig.token);
  // Startup looks the scope up only with a login. Without one, board gets it
  // as it's given, in the order a login's team comes in: `--scope`, then
  // `VERCEL_ORG_ID`, then `vercel.json`'s. Only a team ID works without one.
  const flagScope =
    getFlagValue(given, ['--scope', '-S']) ||
    getFlagValue(given, ['--team', '-T']);
  const scope = loggedIn
    ? client.config.currentTeam
    : flagScope || (orgId ? undefined : client.localConfig?.scope);
  // A slug can't be told apart from `VERCEL_ORG_ID`'s ID without a login.
  if (
    explicit &&
    orgId &&
    scope &&
    scope !== orgId &&
    (loggedIn || scope.startsWith('team_'))
  ) {
    return usageError(
      client,
      AGENT_REASON.CONFLICT,
      "Can't use --scope with VERCEL_ORG_ID. They name different teams.",
      'Drop --scope to use the team VERCEL_ORG_ID names, or unset it.'
    );
  }
  if (asksForVersion(rest)) {
    client.stdout.write(
      wantsMachineReadableOutput(undefined, client.argv)
        ? `${JSON.stringify({ version: pkg.version })}\n`
        : `${pkg.version}\n`
    );
    return 0;
  }
  if (!loggedIn && scope && !scope.startsWith('team_')) {
    const team = TEAM_SLUG.test(scope) ? `team ${scope}` : 'the team';
    return flagScope
      ? usageError(
          client,
          AGENT_REASON.INVALID_ARGUMENTS,
          `Can't look up ${team} from --scope without a login.`,
          "Pass the team's ID in --scope instead, or set VERCEL_ORG_ID to it and drop --scope."
        )
      : usageError(
          client,
          AGENT_REASON.INVALID_ARGUMENTS,
          `Can't look up ${team} from vercel.json without a login.`,
          "Set scope in vercel.json to the team's ID, or set VERCEL_ORG_ID to it."
        );
  }

  const originalCwd = process.cwd();
  const originalAuthToken = process.env.VERCEL_AUTH_TOKEN;
  const originalToken = process.env.VERCEL_TOKEN;
  try {
    if (token) {
      // For a command `board tasks run` starts: a `vercel` command reads
      // `VERCEL_TOKEN` as its login, so it runs as this token too, and `vb`
      // takes `VERCEL_AUTH_TOKEN` as yours.
      process.env.VERCEL_AUTH_TOKEN = token;
      process.env.VERCEL_TOKEN = token;
    }
    // This CLI's login, as every command's: `--token`'s, `VERCEL_TOKEN`'s, or
    // yours. Board sends it wherever it runs, never a deployment's own token
    // or `BOARD_TOKEN`. It asks for it before its requests, which go through
    // `asThisLogin`, whose headers never refresh it: an access token past its
    // life is refreshed when board asks.
    const login = async () => {
      try {
        await client.ensureAuthorized();
      } catch (error) {
        output.debug(
          `Couldn't refresh the login for board: ${errorToString(error)}`
        );
        throw error;
      }
      if (!client.authConfig.token) throw new Error('Not logged in.');
      return client.authConfig.token;
    };

    process.chdir(client.cwd);

    // Loaded here, so the other commands in its chunk don't load it.
    const { createApp, commandLine } = await import('@vercel/board/cli');
    return await createApp({
      appName: 'vercel board',
      onError: (failure, { json }) =>
        showFailure(client, failure, json, commandLine),
      onWarning: warning => output.warning(remoteText(warning.message)),
      // With no login to hand it, board sends what it finds itself, such as a
      // deployment's OIDC token or `BOARD_TOKEN`, to `scope`'s team or to the
      // one it finds (`VERCEL_ORG_ID`'s, say).
      ...(loggedIn
        ? {
            login,
            team: () => resolveTeam(client, explicit),
            fetch: asThisLogin(client),
          }
        : scope
          ? { team: async () => scope }
          : {}),
    }).run(rest);
  } catch (error) {
    printError(error);
    return 1;
  } finally {
    process.chdir(originalCwd);
    restoreEnv('VERCEL_AUTH_TOKEN', originalAuthToken);
    restoreEnv('VERCEL_TOKEN', originalToken);
  }
}
