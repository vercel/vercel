import { existsSync } from 'fs';
import { join } from 'path';
import semver from 'semver';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import type Client from '../../util/client';
import { getFlagValue } from '../../util/delegated-cli';
import { printError } from '../../util/error';
import { introspectToken } from '../../util/introspect-token';
import { getCommandNamePlain } from '../../util/pkg-name';
import { recordCliError } from '../../util/telemetry/cli-error';

/**
 * The oldest Node.js that runs the Sandbox CLI: the `engines` of the
 * `@vercel/sandbox` it depends on. The native binary has its own Node.js.
 */
const SANDBOX_NODE_VERSION = '22.19.0';

/**
 * The default Vercel API origin that `@vercel/sandbox` targets when
 * `VERCEL_SANDBOX_API_URL` is unset.
 */
const DEFAULT_SANDBOX_API_ORIGIN = 'https://api.vercel.com';

/**
 * Returns true when `VERCEL_SANDBOX_API_URL` targets a custom (non-default)
 * sandbox API endpoint. Unset, empty, or URLs normalizing to
 * `https://api.vercel.com` (default HTTPS port 443, root path) use the default
 * Vercel API; any other value — including unparseable non-empty strings — fails
 * closed so Vercel cloud credentials are never injected to a non-default
 * endpoint.
 */
export function isCustomSandboxApiUrl(
  rawUrl: string | undefined = process.env.VERCEL_SANDBOX_API_URL
): boolean {
  const trimmed = rawUrl?.trim();
  if (!trimmed) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    const isDefaultOrigin = parsed.origin === DEFAULT_SANDBOX_API_ORIGIN;
    const isRootPath = parsed.pathname === '' || parsed.pathname === '/';
    const hasNoExtras =
      !parsed.search && !parsed.hash && !parsed.username && !parsed.password;
    return !(isDefaultOrigin && isRootPath && hasNoExtras);
  } catch {
    return true;
  }
}

export default async function sandbox(client: Client) {
  const argv = client.argv.slice(2);
  const commandIndex = argv.indexOf('sandbox');
  const rootArgs = commandIndex === -1 ? argv : argv.slice(0, commandIndex);
  const sandboxArgs = commandIndex === -1 ? [] : argv.slice(commandIndex + 1);
  // The help of `sandbox` itself loads on an older Node.js. Its subcommands
  // fail there when they load, with an error that doesn't say why.
  if (
    semver.lt(process.versions.node, SANDBOX_NODE_VERSION) &&
    sandboxArgs.some(arg => arg !== '--help' && arg !== '-h')
  ) {
    recordCliError({ code: AGENT_REASON.PLATFORM_UNSUPPORTED });
    output.fatal(
      `Can't run ${getCommandNamePlain('sandbox')} on Node.js ${process.versions.node}. It needs Node.js ${SANDBOX_NODE_VERSION} or later.`
    );
    return 1;
  }
  const customApiUrl = isCustomSandboxApiUrl();
  const scope = getFlagValue(rootArgs, ['--scope', '-S']);
  const team = getFlagValue(rootArgs, ['--team', '-T']);
  const token = getFlagValue(rootArgs, ['--token', '-t']);
  const separator = sandboxArgs.indexOf('--');
  const ownSandboxArgs =
    separator === -1 ? sandboxArgs : sandboxArgs.slice(0, separator);
  const forwardedScope = scope
    ? ['--scope', scope]
    : team
      ? ['--team', team]
      : customApiUrl
        ? []
        : await getAppTokenScope(client, ownSandboxArgs, token);
  const forwardedToken =
    customApiUrl && token && !hasFlag(ownSandboxArgs, ['--token'])
      ? ['--token', token]
      : [];
  const forwardedArgs = [...forwardedScope, ...forwardedToken, ...sandboxArgs];
  const originalCwd = process.cwd();
  const originalAuthToken = process.env.VERCEL_AUTH_TOKEN;
  let getAuthHeaders: ReturnType<typeof dpopLoginHeaders> | undefined;

  try {
    if (!customApiUrl) {
      if (token) {
        process.env.VERCEL_AUTH_TOKEN = token;
      } else if (!process.env.VERCEL_AUTH_TOKEN && process.env.VERCEL_TOKEN) {
        process.env.VERCEL_AUTH_TOKEN = process.env.VERCEL_TOKEN;
      } else if (!process.env.VERCEL_AUTH_TOKEN && client.authConfig.token) {
        if (client.authConfig.dpop) {
          // The token of a DPoP login is bound to a key, so the API refuses it
          // as a `Bearer` token. Sandbox asks for the headers of each request.
          getAuthHeaders = dpopLoginHeaders(client);
        } else {
          process.env.VERCEL_AUTH_TOKEN = client.authConfig.token;
        }
      }
    }

    // Link sandbox telemetry to the Vercel CLI invocation that started it.
    process.env.VERCEL_CLI_INVOCATION_ID =
      client.telemetryEventStore.currentInvocationId;

    process.chdir(client.cwd);

    const { createApp } = await import('sandbox');
    await createApp({
      appName: 'vercel sandbox',
      withoutAuth: false,
      getAuthHeaders,
    }).run(forwardedArgs);

    return Number(process.exitCode ?? 0);
  } catch (error) {
    printError(error);
    return 1;
  } finally {
    process.chdir(originalCwd);

    if (typeof originalAuthToken === 'string') {
      process.env.VERCEL_AUTH_TOKEN = originalAuthToken;
    } else {
      delete process.env.VERCEL_AUTH_TOKEN;
    }
  }
}

/**
 * The headers of each sandbox request with this CLI's DPoP login: `DPoP` and a
 * proof signed for that method and URL. Like `client.fetch`, it refreshes an
 * expired login first, and only when sandbox sends a request, so the help of
 * sandbox needs no network. Sandbox sends a request again when its headers
 * fail, so the first failure is kept: another try would refresh again.
 */
function dpopLoginHeaders(client: Client) {
  let failure: unknown;
  return Object.assign(
    async (method: string, url: string) => {
      if (failure) {
        throw failure;
      }
      try {
        await client.ensureAuthorized();
        if (!client.authConfig.token) {
          throw new Error('Not logged in.');
        }
        return await client.getAuthHeaders(method, url);
      } catch (error) {
        failure = error;
        throw error;
      }
    },
    { onResponse: client.getAuthHeaders.onResponse }
  );
}

function hasFlag(args: string[], names: string[]): boolean {
  return args.some(arg => names.includes(arg.split('=', 1)[0]));
}

/**
 * Without a scope or a linked project, sandbox infers the team from
 * `/v2/user`, which an app token can't read. Pass the token's own team. A
 * linked project needs nothing: sandbox reads `.vercel/project.json` in the
 * working directory first, so skip the lookup there.
 *
 * Only a token passed with `--token` or `VERCEL_TOKEN` can be an app token:
 * saved credentials are a user's login, which sandbox scopes itself.
 */
async function getAppTokenScope(
  client: Client,
  ownSandboxArgs: string[],
  flagToken: string | undefined
): Promise<string[]> {
  const { token, tokenSource } = client.authConfig;
  if (!token || (tokenSource !== 'flag' && tokenSource !== 'env')) {
    return [];
  }
  // Sandbox authenticates with `VERCEL_AUTH_TOKEN` when it is set, and this
  // token's team says nothing about that one's.
  const authToken = process.env.VERCEL_AUTH_TOKEN;
  if (!flagToken && authToken && authToken !== token) {
    return [];
  }
  if (
    hasFlag(ownSandboxArgs, ['--scope', '--team']) ||
    existsSync(join(client.cwd, '.vercel', 'project.json'))
  ) {
    return [];
  }
  const introspection = await introspectToken(client).catch(() => null);
  const teamId = introspection?.active ? introspection.team?.id : undefined;
  return teamId ? ['--scope', teamId] : [];
}
