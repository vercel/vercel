import chalk from 'chalk';
import ms from 'ms';
import output from '../../output-manager';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import getScope from '../../util/get-scope';
import { printError } from '../../util/error';
import {
  isAPIError,
  parseRetryAfterHeaderAsMillis,
} from '../../util/errors-ts';
import {
  RECOVERABLE_CHALLENGE_CODES,
  withChallengeRecovery,
} from '../../util/challenge-recovery';
import fetch from '../../util/fetch';
import { remoteText } from '../../util/output/remote-text';
import { validateJsonOutput } from '../../util/output-format';
import { getResources } from '../../util/integration-resource/get-resources';
import type { Resource } from '../../util/integration-resource/types';
import getProjectByCwdOrLink from '../../util/projects/get-project-by-cwd-or-link';
import { getProjectOidcToken } from '../../util/projects/get-project-oidc-token';
import { getCommandName } from '../../util/pkg-name';
import { quoteShellArg } from '../../util/pagination';
import { IntegrationResourceTokenTelemetryClient } from '../../util/telemetry/commands/integration-resource/token';
import { tokenSubcommand } from './command';

interface ResourceTokenResponse {
  token: string;
  tokenType: 'bearer';
  /** Seconds until the token expires. */
  expiresIn: number;
  /** Epoch milliseconds at which the token expires. */
  expiresAt: number;
}

class ResourceTokenRequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string | undefined,
    public readonly remoteMessage: string | undefined,
    public readonly retryAfterMs?: number
  ) {
    super(remoteMessage ?? `Request failed with ${status}`);
  }
}

function mintPath(resourceId: string, role: string | undefined): string {
  const query = role ? `?${new URLSearchParams({ role })}` : '';
  return `/v1/integrations/resources/${encodeURIComponent(resourceId)}/token${query}`;
}

/**
 * Mints as the logged-in user, who needs access to the resource's secrets.
 * Minting is a sensitive action, so an old login is asked to authenticate
 * again. A rate limit fails right away: its wait can be minutes, and tools
 * that call this for a password need an answer.
 */
async function mintAsMember(
  client: Client,
  resourceId: string,
  role: string | undefined
): Promise<ResourceTokenResponse> {
  try {
    return await withChallengeRecovery(
      client,
      () =>
        client.fetch<ResourceTokenResponse>(mintPath(resourceId, role), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          bailOn429: true,
        }),
      'Getting an access token requires fresh authentication.'
    );
  } catch (err: unknown) {
    throw toRequestError(err);
  }
}

function toRequestError(err: unknown): unknown {
  if (isAPIError(err)) {
    return new ResourceTokenRequestError(
      err.status,
      typeof err.code === 'string' ? err.code : undefined,
      err.serverMessage,
      typeof err.retryAfterMs === 'number' ? err.retryAfterMs : undefined
    );
  }
  return err;
}

/**
 * Mints as the project's Development environment, the way `next dev` does
 * with the `VERCEL_OIDC_TOKEN` from `vercel env pull`. The OIDC token is sent
 * with the CLI's proxy-aware `fetch`, not `client.fetch`, which would replace
 * it with the login.
 */
async function mintAsProject(
  client: Client,
  resourceId: string,
  role: string | undefined,
  oidcToken: string
): Promise<ResourceTokenResponse> {
  const res = await fetch(new URL(mintPath(resourceId, role), client.apiUrl), {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${oidcToken}`,
      'Content-Type': 'application/json',
    },
  });
  const body = (await res.json().catch(() => null)) as
    | (ResourceTokenResponse & { error?: { code?: string; message?: string } })
    | null;
  if (!res.ok || !body?.token) {
    throw new ResourceTokenRequestError(
      res.status,
      body?.error?.code,
      body?.error?.message,
      parseRetryAfterHeaderAsMillis(res.headers.get('Retry-After'))
    );
  }
  return body;
}

function findResource(
  resources: Resource[],
  nameOrId: string
): Resource | undefined {
  return resources.find(
    resource =>
      resource.type === 'integration' &&
      (resource.id === nameOrId || resource.name === nameOrId)
  );
}

function logApiDetail(message: string | undefined): void {
  if (!message) {
    return;
  }
  const detail = remoteText(message).trim();
  if (detail) {
    output.log(`Vercel API: ${detail}`);
  }
}

function printMintError(
  err: ResourceTokenRequestError,
  {
    resourceName,
    role,
    projectName,
  }: { resourceName: string; role?: string; projectName?: string }
): void {
  const resource = chalk.bold(resourceName);

  if (err.code === 'resource_oidc_not_enabled') {
    output.error(
      `${resource} doesn't accept access tokens. Use its connection details from ${getCommandName('env pull')} instead.`
    );
    return;
  }

  if (err.code === 'invalid_role') {
    output.error(
      `${resource} has no role ${chalk.bold(role ?? '')}. Run the command without ${chalk.cyan('--role')} to use its default role.`
    );
    logApiDetail(err.remoteMessage);
    return;
  }

  if (err.status === 429) {
    const wait =
      err.retryAfterMs === undefined || err.retryAfterMs <= 0
        ? 'a few minutes'
        : ms(Math.max(err.retryAfterMs, 1000), { long: true });
    output.error(
      `Couldn't get an access token for ${resource}. Too many requests to the Vercel API. Try again in ${wait}.`
    );
    return;
  }

  if (!projectName && err.code && RECOVERABLE_CHALLENGE_CODES.has(err.code)) {
    output.error(
      `Can't get an access token for ${resource} without fresh authentication.`
    );
    output.log(
      `Log in again, then rerun this command:\n    ${getCommandName('login')}`
    );
    return;
  }

  if (err.status === 403) {
    output.error(
      projectName
        ? `You can't get tokens for ${chalk.bold(projectName)}. A Developer role or higher on the project is required.`
        : `You can't get access tokens for ${resource}. Only team members who can view its secrets can get them.`
    );
    if (!projectName) {
      logApiDetail(err.remoteMessage);
    }
    return;
  }

  if (err.status === 404) {
    output.error(
      projectName
        ? `Couldn't get a token for ${resource} as ${chalk.bold(projectName)}. Check that it's connected to the project's Development environment and that its integration supports access tokens.`
        : `Couldn't get an access token for ${resource}. Its integration may not support access tokens yet.`
    );
    if (projectName) {
      output.log(
        `To connect it, run ${getCommandName(`integration resource connect ${quoteShellArg(resourceName)} ${quoteShellArg(projectName)} -e development`)}`
      );
    }
    return;
  }

  output.error(`Couldn't get an access token for ${resource}.`);
  logApiDetail(err.remoteMessage);
}

export async function token(client: Client, argv: string[]): Promise<number> {
  const telemetry = new IntegrationResourceTokenTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArguments;
  try {
    parsedArguments = parseArguments(
      argv,
      getFlagsSpecification(tokenSubcommand.options)
    );
  } catch (error) {
    printError(error);
    return 2;
  }
  const { args, flags } = parsedArguments;

  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  const resourceNameOrId: string | undefined = args[0];
  const role: string | undefined = flags['--role'];
  const projectNameOrId: string | undefined = flags['--project'];

  telemetry.trackCliArgumentResource(resourceNameOrId);
  telemetry.trackCliOptionRole(role);
  telemetry.trackCliOptionProject(projectNameOrId);
  telemetry.trackCliOptionFormat(flags['--format']);
  telemetry.trackCliFlagJson(flags['--json']);

  if (args.length > 1) {
    output.error(
      `Too many arguments. Usage: ${getCommandName('integration resource token <resource>')}`
    );
    return 2;
  }
  if (!resourceNameOrId) {
    output.error('You must specify a resource. See `--help` for details.');
    return 2;
  }

  const wasNonInteractive = client.nonInteractive;
  if (asJson) {
    client.nonInteractive = true;
  }

  try {
    const { team } = await getScope(client);
    if (!team) {
      output.error('Team not found.');
      return 1;
    }
    client.config.currentTeam = team.id;

    const resource = findResource(await getResources(client), resourceNameOrId);
    if (!resource) {
      output.error(`No resource ${chalk.bold(resourceNameOrId)} found.`);
      return 1;
    }

    let minted: ResourceTokenResponse;
    let projectName: string | undefined;
    try {
      if (projectNameOrId) {
        const project = await getProjectByCwdOrLink({
          client,
          commandName: 'integration resource token',
          projectNameOrId,
          nonInteractive: true,
        });
        projectName = project.name;
        const oidcToken = await getProjectOidcToken(client, project).catch(
          (err: unknown) => {
            throw toRequestError(err);
          }
        );
        minted = await mintAsProject(client, resource.id, role, oidcToken);
      } else {
        minted = await mintAsMember(client, resource.id, role);
      }
    } catch (err: unknown) {
      if (err instanceof ResourceTokenRequestError) {
        printMintError(err, {
          resourceName: resource.name,
          role,
          projectName,
        });
        return 1;
      }
      throw err;
    }

    if (asJson) {
      client.stdout.write(
        `${JSON.stringify(
          {
            token: minted.token,
            tokenType: minted.tokenType,
            expiresIn: minted.expiresIn,
            expiresAt: minted.expiresAt,
          },
          null,
          2
        )}\n`
      );
    } else {
      client.stdout.write(`${minted.token}\n`);
    }
    return 0;
  } catch (err: unknown) {
    printError(err);
    return 1;
  } finally {
    client.nonInteractive = wasNonInteractive;
  }
}
