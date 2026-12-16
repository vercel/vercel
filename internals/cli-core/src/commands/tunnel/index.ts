import type Client from '../../util/client';
import { getEnabledProtection } from '../../util/deploy/get-enabled-protection';
import { checkForPort } from '../../util/dev/port-utils';
import { runTunnel } from '../../util/dev/tunnel/run';
import type { RunningTunnel } from '../../util/dev/tunnel/start';
import { printError } from '../../util/error';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { ensureLink } from '../../util/link/ensure-link';
import { getCommandName } from '../../util/pkg-name';
import { TunnelTelemetryClient } from '../../util/telemetry/commands/tunnel';
import output from '../../output-manager';
import { tunnelCommand } from './command';

/** How long to look for the server before starting without it. */
const PROBE_MS = 500;

/** The exit code for each signal that stops the tunnel, as `vc dev`'s. */
const SIGNAL_EXIT = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;

/**
 * Forward a public URL to a server on this machine's port, ngrok-style: a
 * preview deployment of the linked project relays every request to it, with
 * none of the project's own routes. Runs until a signal stops it.
 */
export default async function tunnel(client: Client): Promise<number> {
  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      client.argv.slice(2),
      getFlagsSpecification(tunnelCommand.options)
    );
  } catch (err) {
    printError(err);
    return 2;
  }
  const { flags } = parsedArgs;
  const telemetry = new TunnelTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliOptionPort(flags['--port']);
  telemetry.trackCliOptionName(flags['--name']);
  telemetry.trackCliOptionProject(flags['--project']);
  telemetry.trackCliFlagYes(flags['--yes']);
  if (flags['--yes']) {
    const typed =
      client.argv.includes('-y') && !client.argv.includes('--yes')
        ? '-y'
        : '--yes';
    output.warning(
      `${typed} is deprecated for this command and has no effect. Remove it.`
    );
  }

  const port = flags['--port'];
  if (
    port === undefined ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    output.fatal(
      `${getCommandName('tunnel')} needs the port of a server on this machine, for example ${getCommandName('tunnel --port 3000')}.`
    );
    return 2;
  }
  // api-dev-tunnel checks the name; an empty one would read as no name.
  const aliasLabel = flags['--name'];
  if (aliasLabel === '') {
    output.fatal(
      `Can't use ${getCommandName('tunnel --name')} without a name. Leave it off for the default name.`
    );
    return 2;
  }

  // `--project` names the project by name or ID, over the directory's link,
  // and is never created. Without either, the directory isn't linked: the
  // tunnel doesn't serve it, so it's no reason to link it.
  const link = await ensureLink('tunnel', client, client.cwd, {
    projectName: flags['--project'],
    failIfNotFound: true,
    requireExistingLink: true,
    notLinkedMessage: `${getCommandName('tunnel')} needs a project. Run it in a linked directory, or pass ${getCommandName('tunnel --project <name or ID>')}.`,
  });
  if (typeof link === 'number') return link;
  if (link.status !== 'linked' || !link.org || !link.project) {
    output.fatal(
      `${getCommandName('tunnel')} requires a linked project. Run ${getCommandName('link')} first.`
    );
    return 1;
  }
  const { org, project } = link;
  client.config.currentTeam = org.type === 'team' ? org.id : undefined;

  output.warn(
    `Anyone who can reach the tunnel's URL reaches the server on port ${port} of this machine.`
  );
  // The URL is a preview of the project, so it's as protected as the
  // project's previews. Its random suffix keeps it from being guessed, so
  // unlike `vc dev --tunnel`, no protection only warns.
  const protection = await getEnabledProtection(client, {
    id: project.id,
    accountId: org.id,
  });
  if (!protection?.length) {
    output.warn(
      protection
        ? `${project.name}'s preview deployments have no Deployment Protection, so anyone with the URL has access. Turn on Vercel Authentication under Settings → Deployment Protection.`
        : `Could not read ${project.name}'s Deployment Protection settings, so anyone with the URL may have access.`
    );
  }

  // The loopback address the server listens on. One that isn't up yet gets
  // the tunnel anyway, on IPv4, and requests fail until it is.
  const host = await checkForPort(port, PROBE_MS).catch(() => undefined);
  if (!host) {
    output.print(
      `  Nothing is listening on port ${port} yet, so requests fail until something is\n`
    );
  }

  const controller = new AbortController();
  let running: RunningTunnel | undefined;
  let stopping: Promise<void> | undefined;
  const stop = () =>
    (stopping ??= (async () => {
      controller.abort();
      running?.close();
      await running?.release();
    })());
  const signals = Object.keys(SIGNAL_EXIT) as (keyof typeof SIGNAL_EXIT)[];
  const handlers = signals.map(signal => {
    const handler = async () => {
      await stop();
      process.exit(SIGNAL_EXIT[signal]);
    };
    process.on(signal, handler);
    return [signal, handler] as const;
  });

  try {
    const code = await runTunnel(
      client,
      {
        org,
        projectId: project.id,
        projectName: project.name,
        rootDirectory: project.rootDirectory,
        ...(aliasLabel !== undefined && { aliasLabel }),
        port,
        command: 'vercel tunnel',
      },
      `http://${host ?? '127.0.0.1'}:${port}`,
      controller.signal,
      // Every request goes to the port, none of the project's routes first.
      () => [],
      started => {
        running = started;
      }
    );
    await stop();
    return code;
  } finally {
    for (const [signal, handler] of handlers) process.off(signal, handler);
  }
}
