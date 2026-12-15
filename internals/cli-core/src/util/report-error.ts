import type Client from './client';
import { commands } from '../commands';
import fetch from './fetch';
import getScope from './get-scope';
import getArgs from './get-args';
import pkg from './pkg';
import { getNetworkFailureCause } from './network-error';
import { readConfigFile } from './config/files';
import { isErrnoException, isError } from '@vercel/error-utils';
import type { Team, User } from '@vercel-internals/types';

export const CRASH_REPORT_TIMEOUT_MS = 2_000;

/** Sends an unexpected error to Datadog through the telemetry bridge. */
export default async function reportError(
  client: Client | undefined,
  error: unknown
) {
  if (ignoreError(error)) {
    return;
  }
  if (!telemetryEnabled(client)) {
    return;
  }

  let user: User | null | undefined;
  let team: Team | null | undefined;
  let scopeError: Error | undefined;

  // A request that never reached the server would only fail again here, after
  // the same retries.
  if (client && !getNetworkFailureCause(error)) {
    try {
      ({ user, team } = await getScope(client));
    } catch (err: unknown) {
      // We can safely ignore this, as the error
      // reporting works even without this metadata attached.
      if (isError(err)) {
        scopeError = err;
      }
    }
  }

  const crashReport = {
    cli_version: pkg.version,
    invocation_id: client?.telemetryEventStore?.currentInvocationId,
    error: isError(error)
      ? { kind: error.name, message: error.message, stack: stackOf(error) }
      : { kind: 'NonError', message: String(error) },
    user: user
      ? {
          id: user.id,
          email: user.email,
          username: user.username,
          name: user.name,
        }
      : undefined,
    team_id: team?.id,
    scope_error: scopeError
      ? {
          name: scopeError.name,
          message: scopeError.message,
          stack: scopeError.stack,
        }
      : undefined,
    args: reportableArgs(),
    node: {
      execPath: process.execPath,
      version: process.version,
      platform: process.platform,
    },
  };

  try {
    // Bypass client.fetch because telemetry bridge requests do not use the
    // authenticated Vercel API client.
    const response = await fetch(
      process.env.VERCEL_TELEMETRY_BRIDGE_URL ||
        'https://telemetry.vercel.com/api/vercel-cli/v1/events',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-vercel-cli-crash-report': '1',
        },
        body: JSON.stringify({ version: 1, crashReport }),
        signal: AbortSignal.timeout(CRASH_REPORT_TIMEOUT_MS),
      }
    );
    void response.body?.cancel().catch(() => {});
  } catch {
    // Reporting must never change how the CLI exits.
  }
}

function telemetryEnabled(client: Client | undefined): boolean {
  if (process.env.VERCEL_TELEMETRY_DISABLED) return false;
  if (client?.telemetryEventStore) return client.telemetryEventStore.enabled;
  // Startup crashes happen before the client loads the saved preference.
  try {
    return readConfigFile().telemetry?.enabled !== false;
  } catch (err: unknown) {
    // No config file means the default; an unreadable one is not consent.
    return isErrnoException(err) && err.code === 'ENOENT';
  }
}

/** The error's stack followed by each `cause`, like Sentry's linked errors. */
function stackOf(error: Error): string | undefined {
  const stacks: string[] = [];
  let current: unknown = error;
  while (isError(current) && stacks.length < 5) {
    stacks.push(current.stack ?? `${current.name}: ${current.message}`);
    current = current.cause;
  }
  return stacks.join('\nCaused by: ');
}

// Names only: option values and `--` arguments can hold credentials.
function reportableArgs() {
  try {
    const parsed = getArgs(process.argv.slice(2), {}, { permissive: true });
    const { _, ...flags } = parsed;
    const [command] = _;
    return {
      ...(typeof command === 'string' && commands.has(command)
        ? { command }
        : {}),
      flags: Object.keys(flags).sort(),
    };
  } catch (err: unknown) {
    return `Unable to parse args${isError(err) ? `: ${err}` : ''}`;
  }
}

function ignoreError(error: unknown) {
  return isError(error) && error.message.includes('uv_cwd');
}
