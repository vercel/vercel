import type { Org } from '@vercel-internals/types';
import type { Route } from '@vercel/routing-utils';
import type Client from '../../client';
import getUser from '../../get-user';
import output from '../../../output-manager';
import {
  PORT_ENV,
  RELAY_URL_ENV,
  SERVER_TOKEN_ENV,
} from '../../../runtime-assets/dev-tunnel/lib/env';
import {
  connectTunnel,
  targetPort,
  type Tunnel,
  TunnelReplacedError,
} from './client';
import { PublicAliasError, proxyDeployer, type TunnelCommand } from './proxy';

export interface StartTunnelOptions {
  client: Client;
  org: Org;
  projectId: string;
  projectName: string;
  /** The project's Root Directory, if it has one. */
  rootDirectory?: string | null;
  /** Origin of the framework dev server, e.g. `http://127.0.0.1:3000`. */
  target: string;
  /** The project's own routes, which the proxy applies before the tunnel. */
  routes?: Route[];
  /** Shutdown: stops waiting on the proxy's deploys. */
  signal?: AbortSignal;
  /**
   * The tunnel's name from `--tunnel=<label>`, which api-dev-tunnel names its
   * URL after instead of the project.
   */
  aliasLabel?: string;
  /**
   * The tunnel came up earlier this session, so a chosen alias someone took
   * since then falls back rather than stopping it.
   */
  resumed?: boolean;
  /** The command running the tunnel, for what its messages say. */
  command?: TunnelCommand;
}

export interface RunningTunnel extends Tunnel {
  /** Public URL that forwards to the local dev server. */
  url: string;
  /**
   * Deploy the proxy again with the project's new routes, unless it was built
   * with them already. Resolves with the URL that serves them. Calls run one
   * after another.
   */
  setRoutes(routes: Route[]): Promise<string>;
  /** Give up the lease on a `--tunnel=<label>` alias, e.g. on shutdown. */
  release(): Promise<void>;
}

/** api-dev-tunnel's create-session response. */
interface TunnelReservation {
  relayUrl: string;
  /** For this process's stream; replaced by every reservation. */
  clientToken: string;
  /** For the deployment's Dials; the same while the tunnel is renewed. */
  serverToken: string;
  /**
   * The first label of the tunnel's URL, ending in a random suffix that's the
   * same while the tunnel is renewed. Absent from a service that predates it,
   * which leaves the proxy's own URL.
   */
  aliasLabel?: string;
}

/** Reserve the developer's tunnel for the project, named `alias` if given. */
function reserveTunnel(
  client: Client,
  org: Org,
  projectId: string,
  alias?: string
) {
  return client.fetch<TunnelReservation>('/v1/dev-tunnel', {
    method: 'POST',
    accountId: org.id,
    body: { projectId, ...(alias !== undefined && { alias }) },
  });
}

/**
 * Connect to the developer's tunnel, then deploy the proxy that dials through
 * it with the project's routes, or reuse the one an earlier run deployed from
 * the same files and env in the last PROXY_MAX_AGE_MS. A new proxy takes over
 * the developer's alias for the project, so the tunnel's URL stays the same,
 * then deletes the one it replaces.
 *
 * Connecting first surfaces a refused or unreachable tunnel before a deploy
 * is spent on it. Always a preview deployment, never the project's production.
 */
export async function startTunnel(
  options: StartTunnelOptions
): Promise<RunningTunnel> {
  const { client, org, projectId, projectName, rootDirectory, target } =
    options;

  const reserve = () =>
    reserveTunnel(client, org, projectId, options.aliasLabel);
  const reservation = await reserve();

  const user = await getUser(client);
  const proxyFor = proxyDeployer({
    client,
    org,
    projectId,
    projectName,
    rootDirectory,
    signal: options.signal,
    alias: reservation.aliasLabel
      ? {
          label: reservation.aliasLabel,
          chosen: options.aliasLabel !== undefined,
          resumed: options.resumed,
          userId: user.id,
        }
      : undefined,
    command: options.command,
    env: {
      [RELAY_URL_ENV]: reservation.relayUrl,
      [SERVER_TOKEN_ENV]: reservation.serverToken,
      [PORT_ENV]: String(targetPort(target)),
    },
  });

  await proxyFor.beforeConnect();

  // Lines, not a spinner: the Development Command is already writing to the
  // terminal, and a spinner redraws over its output.
  output.debug('Connecting tunnel');
  const tunnel = connectTunnel({
    relayUrl: reservation.relayUrl,
    clientToken: reservation.clientToken,
    renewToken: async () => {
      const renewed = await reserve();
      // The proxy dials with the server token and relay it was deployed with.
      if (
        renewed.serverToken !== reservation.serverToken ||
        renewed.relayUrl !== reservation.relayUrl
      ) {
        throw new TunnelReplacedError();
      }
      return renewed.clientToken;
    },
    target,
  });

  try {
    await tunnel.ready;

    const url = await proxyFor(options.routes ?? []);
    let deploys: Promise<unknown> = Promise.resolve();
    let stop: (err: PublicAliasError) => void = () => {};
    const stopped = new Promise<never>((_, reject) => {
      stop = reject;
    });
    stopped.catch(() => {});
    return {
      ...tunnel,
      url,
      done: Promise.race([tunnel.done, stopped]),
      setRoutes: routes => {
        const deployed = deploys.then(() => proxyFor(routes));
        deploys = deployed.catch((err: unknown) => {
          if (!(err instanceof PublicAliasError)) return;
          stop(err);
          tunnel.close();
        });
        return deployed;
      },
      release: () => proxyFor.release(),
    };
  } catch (err) {
    // Otherwise it keeps reconnecting and holds the process open.
    tunnel.close();
    throw err;
  }
}
