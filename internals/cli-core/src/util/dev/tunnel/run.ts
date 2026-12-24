import chalk from 'chalk';
import type { Org } from '@vercel-internals/types';
import type { Route } from '@vercel/routing-utils';
import type Client from '../../client';
import chars from '../../output/chars';
import link from '../../output/link';
import output from '../../../output-manager';
import { TunnelReplacedError } from './client';
import {
  formatTunnelError,
  isTunnelNotAllowed,
  isTunnelsDisabled,
  TunnelError,
} from './errors';
import type { TunnelCommand } from './proxy';
import { startTunnel, type RunningTunnel } from './start';

/** Waits between attempts to bring a replaced tunnel back. */
const TUNNEL_RETRY_DELAYS_MS = [1000, 2000, 5000, 10000, 30000];

/** Resolves after `ms`, or as soon as `signal` aborts. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

/** The run's one result, so it stands out in the app's output. */
export function announceTunnel(url: string) {
  output.print(`${chalk.green(chars.tick)} Tunnel available at ${link(url)}\n`);
}

export interface TunnelProject {
  org: Org;
  projectId: string;
  projectName: string;
  rootDirectory?: string | null;
  /** The tunnel URL's first label, from `--tunnel=<label>` or `--name`. */
  aliasLabel?: string;
  /** The local server's port, and the only port conns reach. */
  port: number;
  /** The command running the tunnel, for what its messages say. */
  command: TunnelCommand;
}

/** What stops with the tunnel. */
const STOPPED: Record<TunnelCommand, string> = {
  'vercel dev --tunnel': 'Stopped the dev server.',
  'vercel tunnel': 'Stopped the tunnel.',
};

/**
 * Whether api-dev-tunnel refused the tunnel in a way retrying won't fix, after
 * saying so: the caller may not use tunnels, or at startup, they're turned off.
 */
function refused(
  err: unknown,
  command: TunnelCommand,
  started: boolean
): boolean {
  if (isTunnelNotAllowed(err)) {
    output.fatal(`\`${command}\` is not available.`);
    return true;
  }
  if (!started && isTunnelsDisabled(err)) {
    output.fatal('Tunnels are turned off for now. Try again later.');
    return true;
  }
  return false;
}

/**
 * Expose a local server through a Vercel deployment, which applies `routes`
 * first. Runs until shutdown closes the tunnel, deploying the proxy again
 * whenever the tunnel is replaced.
 */
export async function runTunnel(
  client: Client,
  project: TunnelProject,
  target: string,
  shuttingDown: AbortSignal,
  routes: () => Route[],
  onStarted: (tunnel: RunningTunnel) => void
): Promise<number> {
  let started = false;
  let attempt = 0;
  for (;;) {
    let tunnel: RunningTunnel;
    try {
      tunnel = await startTunnel({
        client,
        ...project,
        target,
        routes: routes(),
        signal: shuttingDown,
        resumed: started,
      });
    } catch (err) {
      if (shuttingDown.aborted) return 0;
      if (refused(err, project.command, started)) return 1;
      // At startup there's nothing to keep, so the error stops the command.
      // Once the tunnel is being replaced, the local server is up and worth
      // keeping.
      if (!started) {
        // Others, the API's included, go to the shared handler.
        if (!(err instanceof TunnelError)) throw err;
        output.fatal(formatTunnelError(err.message, err));
        return 1;
      }
      const delay =
        TUNNEL_RETRY_DELAYS_MS[
          Math.min(attempt++, TUNNEL_RETRY_DELAYS_MS.length - 1)
        ];
      output.warning(
        formatTunnelError(
          `Couldn't bring the tunnel back.${err instanceof TunnelError ? ` ${err.message}` : ''} Trying again in ${delay / 1000}s.`,
          err
        )
      );
      await wait(delay, shuttingDown);
      if (shuttingDown.aborted) return 0;
      continue;
    }
    started = true;
    attempt = 0;
    // Shutdown only closes a tunnel that had already started.
    if (shuttingDown.aborted) {
      tunnel.close();
      return 0;
    }
    announceTunnel(tunnel.url);
    onStarted(tunnel);
    const lost = await tunnel.done.then(
      () => undefined,
      (err: unknown) => err
    );
    if (lost instanceof TunnelReplacedError) {
      output.print(
        '  The tunnel was replaced, so its proxy is deploying again\n'
      );
      tunnel.close();
      continue;
    }
    if (lost === undefined) return 0;
    if (refused(lost, project.command, started)) return 1;
    output.fatal(
      formatTunnelError(
        `${lost instanceof TunnelError ? lost.message : 'Lost the tunnel.'} ${STOPPED[project.command]}`,
        lost
      )
    );
    return 1;
  }
}
