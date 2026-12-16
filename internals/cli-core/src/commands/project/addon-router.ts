import type Client from '../../util/client';
import {
  buildCommandWithGlobalFlags,
  outputAgentError,
} from '../../util/agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { findAddonIndex } from '../../util/projects/addon-target';
import output from '../../output-manager';
import { ProjectAddonTelemetryClient } from '../../util/telemetry/commands/project/addon';
import type { Command } from '../help';

type AddonHandler = (client: Client, argv: string[]) => Promise<number>;

/** A `project buy` or `project cancel` group: one subcommand for each add-on. */
type AddonGroup = Pick<Command, 'name' | 'subcommands'>;

function addonOptions(group: AddonGroup) {
  return (group.subcommands ?? []).flatMap(addon => addon.options);
}

/**
 * The add-on a `project buy` or `project cancel` run names, wherever its
 * options are, or `undefined` when it names none the group has.
 */
export function addonNameFrom(
  argv: readonly string[],
  group: AddonGroup
): string | undefined {
  const index = findAddonIndex(argv, addonOptions(group));
  const name = index === -1 ? undefined : argv[index];
  return (group.subcommands ?? []).some(addon => addon.name === name)
    ? name
    : undefined;
}

/**
 * Runs the handler of the add-on that the arguments name, without the add-on
 * name. An unknown or missing add-on is a usage error that lists the add-ons.
 */
export async function routeAddon(
  client: Client,
  argv: string[],
  group: AddonGroup,
  handlers: Readonly<Record<string, AddonHandler>>
): Promise<number> {
  const index = findAddonIndex(argv, addonOptions(group));
  const given = index === -1 ? undefined : argv[index];
  const addons = (group.subcommands ?? []).map(addon => addon.name);
  new ProjectAddonTelemetryClient({
    opts: { store: client.telemetryEventStore },
  }).trackCliArgumentAddon(given, addons);
  if (given !== undefined && Object.hasOwn(handlers, given)) {
    return handlers[given](client, [
      ...argv.slice(0, index),
      ...argv.slice(index + 1),
    ]);
  }

  const list = `Add-ons you can ${group.name} for a project: ${addons.join(', ')}.`;
  const message = given
    ? `Unknown add-on "${given}". ${list}`
    : `Missing add-on. ${list}`;
  outputAgentError(
    client,
    {
      status: AGENT_STATUS.ERROR,
      reason: given
        ? AGENT_REASON.INVALID_ARGUMENTS
        : AGENT_REASON.MISSING_ARGUMENTS,
      message,
      next: addons.map(addon => ({
        command: buildCommandWithGlobalFlags(
          client.argv,
          `project ${group.name} ${addon} <name>`
        ),
        when: `Replace <name> with the project to ${group.name} ${addon} for`,
      })),
    },
    2
  );
  output.error(message);
  return 2;
}
