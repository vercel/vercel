import type Client from '../../util/client';
import { getCommandAliases } from '..';
import { isArgumentError, takeCommand } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import getSubcommand from '../../util/get-subcommand';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { getCommandNamePlain } from '../../util/pkg-name';
import { AutomationsTelemetryClient } from '../../util/telemetry/commands/automations';
import { type Command, help } from '../help';
import { printUnknownCommand } from '../print-command-help';
import * as commands from './command';
import listCommand from './list';
import inspectCommand from './inspect';
import createCommand from './create';
import updateCommand from './update';
import setStatusCommand from './status';
import { approveAutomationCommand, revokeAutomationCommand } from './approve';
import deleteCommand from './delete';
import runCommand from './run';
import validateCommand from './validate';
import { runsCancelCommand, runsInspectCommand, runsListCommand } from './runs';
import {
  plansApproveCommand,
  plansInspectCommand,
  plansListCommand,
  plansRejectCommand,
  plansRevokeCommand,
  plansRunCommand,
} from './plans';
import {
  fail,
  handleUnexpectedError,
  isJsonErrorMode,
  step,
  usageError,
} from './shared';

type RunHandler = (client: Client, argv: string[]) => Promise<number>;
type RouteEntry = [Command, RunHandler];

const RUNS_ROUTES: RouteEntry[] = [
  [commands.runsListSubcommand, runsListCommand],
  [commands.runsInspectSubcommand, runsInspectCommand],
  [commands.runsCancelSubcommand, runsCancelCommand],
];

const PLANS_ROUTES: RouteEntry[] = [
  [commands.plansListSubcommand, plansListCommand],
  [commands.plansInspectSubcommand, plansInspectCommand],
  [commands.plansApproveSubcommand, plansApproveCommand],
  [commands.plansRejectSubcommand, plansRejectCommand],
  [commands.plansRevokeSubcommand, plansRevokeCommand],
  [commands.plansRunSubcommand, plansRunCommand],
];

const ROOT_ROUTES: RouteEntry[] = [
  [commands.listSubcommand, listCommand],
  [commands.inspectSubcommand, inspectCommand],
  [commands.createSubcommand, createCommand],
  [commands.updateSubcommand, updateCommand],
  [
    commands.enableSubcommand,
    (client, argv) => setStatusCommand(client, argv, 'enabled'),
  ],
  [
    commands.disableSubcommand,
    (client, argv) => setStatusCommand(client, argv, 'disabled'),
  ],
  [commands.approveSubcommand, approveAutomationCommand],
  [commands.revokeSubcommand, revokeAutomationCommand],
  [commands.deleteSubcommand, deleteCommand],
  [commands.runSubcommand, runCommand],
  [commands.validateSubcommand, validateCommand],
  [
    commands.runsSubcommand,
    (client, argv) =>
      routeGroup(client, argv, RUNS_ROUTES, ['automations', 'runs'], {
        defaultRoute: RUNS_ROUTES[0],
        groupCommand: commands.runsSubcommand,
      }),
  ],
  [
    commands.plansSubcommand,
    (client, argv) =>
      routeGroup(client, argv, PLANS_ROUTES, ['automations', 'plans'], {
        groupCommand: commands.plansSubcommand,
      }),
  ],
];

const routingFlags = getFlagsSpecification(
  [...ROOT_ROUTES, ...RUNS_ROUTES, ...PLANS_ROUTES].flatMap(
    ([command]) => command.options
  )
);

/**
 * Routes `vercel automations`, `vercel automations runs`, and
 * `vercel automations plans`. The CLI entry point handles `--help` centrally.
 */
export default async function automations(client: Client): Promise<number> {
  // Automations commands can run in an untrusted checkout (including under an
  // AI agent). Find any local repository link from the filesystem only so
  // Windows never executes a checkout-supplied `git.exe`.
  client.filesystemOnlyRepoDiscovery = true;

  const json = client.argv.includes('--json');
  try {
    const group = takeCommand(client.argv.slice(2), routingFlags);
    return await routeGroup(client, group.args, ROOT_ROUTES, ['automations'], {
      defaultRoute: ROOT_ROUTES[0],
      groupCommand: commands.automationsCommand,
    });
  } catch (err) {
    if (isArgumentError(err)) {
      return usageError(client, json, err.message, []);
    }
    return handleUnexpectedError(client, json, err);
  }
}

async function routeGroup(
  client: Client,
  argv: string[],
  routes: RouteEntry[],
  path: string[],
  opts: {
    defaultRoute?: RouteEntry;
    groupCommand: Command;
  }
): Promise<number> {
  const json = argv.includes('--json');
  const config = Object.fromEntries(
    routes.map(([command]) => [command.name, getCommandAliases(command)])
  );
  let selected: ReturnType<typeof takeCommand>;
  try {
    selected = takeCommand(argv, routingFlags);
  } catch (err) {
    if (isArgumentError(err)) {
      return usageError(client, json, err.message, path.slice(1));
    }
    throw err;
  }
  const { subcommand, subcommandOriginal } = getSubcommand(
    selected.command ? [selected.command] : [],
    config
  );

  if (!subcommand) {
    if (selected.command && !selected.command.startsWith('-')) {
      if (isJsonErrorMode(client, json)) {
        return fail(
          client,
          json,
          {
            reason: AGENT_REASON.UNKNOWN_COMMAND,
            message: `Unknown command ${selected.command} for ${getCommandNamePlain(path.join(' '))}.`,
            next: [
              step(
                client,
                [...path.slice(1), '--help'],
                'See available commands'
              ),
            ],
          },
          2
        );
      }
      printUnknownCommand(client, selected.command, path);
      return 2;
    }

    if (opts.defaultRoute) {
      const [defaultCommand, run] = opts.defaultRoute;
      const telemetryKey = [...path.slice(1), defaultCommand.name].join(':');
      new AutomationsTelemetryClient({
        opts: { store: client.telemetryEventStore },
      }).trackSubcommand(telemetryKey, 'default');
      return run(client, argv);
    }

    // Group with no default (e.g. `vercel automations plans`): the CLI entry
    // point renders help via `printGroupHelp`; direct invocation matches it.
    client.stdout.write(
      help(opts.groupCommand, {
        stream: client.stdout,
        columns: client.stdout.columns,
        parent: path.length > 1 ? commands.automationsCommand : undefined,
      })
    );
    return 0;
  }

  const entry = routes.find(([command]) => command.name === subcommand);
  if (!entry) {
    printUnknownCommand(client, subcommandOriginal, path);
    return 2;
  }
  const [command, run] = entry;
  const telemetryKey = [...path.slice(1), command.name].join(':');
  new AutomationsTelemetryClient({
    opts: { store: client.telemetryEventStore },
  }).trackSubcommand(telemetryKey, subcommandOriginal);
  return run(client, selected.args);
}
