import type { Project } from '@vercel-internals/types';
import type Client from '../client';
import type { CommandOption } from '../../commands/help';
import {
  buildCommandWithGlobalFlags,
  exitWithNonInteractiveError,
  outputAgentError,
  type ExitWithNonInteractiveErrorVariant,
} from '../agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../agent-output-constants';
import { isTeamExplicit } from '../approval';
import { printError } from '../error';
import { ProjectNotFound } from '../errors-ts';
import output from '../../output-manager';
import getProjectByNameOrId from './get-project-by-id-or-name';

/**
 * Where the add-on name is in the arguments of `project buy` or
 * `project cancel`: the first word that is neither an option nor an option's
 * value, so `buy --json speed-insights-plus my-app` reads the same as
 * `buy speed-insights-plus my-app --json`. `options` are the options the
 * group's add-ons take, which say which ones are followed by a value.
 */
export function findAddonIndex(
  argv: readonly string[],
  options: ReadonlyArray<Pick<CommandOption, 'name' | 'shorthand' | 'type'>>
): number {
  const takesValue = new Set<string>();
  for (const option of options) {
    if (option.type !== Boolean) {
      takesValue.add(`--${option.name}`);
      if (option.shorthand) {
        takesValue.add(`-${option.shorthand}`);
      }
    }
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      return i + 1 < argv.length ? i + 1 : -1;
    }
    if (!arg.startsWith('-')) {
      return i;
    }
    if (takesValue.has(arg)) {
      i++;
    }
  }
  return -1;
}

interface AddonTarget {
  /** The command, as `project buy speed-insights-plus`. */
  command: string;
  /** The project name or ID from the arguments. */
  projectNameOrId: string | undefined;
  /**
   * Whether the run had no terminal before `--json` turned prompts off, so a
   * person who asks for JSON in a terminal is not asked for a team.
   */
  noTerminal: boolean;
  variant: ExitWithNonInteractiveErrorVariant;
}

function refuseTarget(
  client: Client,
  reason: string,
  message: string,
  nextCommand: string,
  when: string
): number {
  outputAgentError(
    client,
    {
      status: AGENT_STATUS.ERROR,
      reason,
      message,
      next: [
        {
          command: buildCommandWithGlobalFlags(client.argv, nextCommand),
          when,
        },
      ],
    },
    2
  );
  output.error(message);
  return 2;
}

/**
 * The project that `project buy <add-on>` or `project cancel <add-on>` acts
 * on. These commands start or stop a charge without a confirmation, so the
 * target is never implied:
 *
 * - The project is named in the arguments. It is never taken from the
 *   folder's link, which anyone with the repository can change.
 * - Without a terminal the team is explicit too (`--scope`, or a
 *   `VERCEL_ORG_ID` that matches it), unless the user has only one.
 * - At a terminal the same holds when the folder's `vercel.json` sets the
 *   team, since anyone with the repository can change that too.
 *
 * Returns an exit code when it refuses. Nothing has been sent then.
 */
export async function resolveAddonProject(
  client: Client,
  { command, projectNameOrId, noTerminal, variant }: AddonTarget
): Promise<Project | number> {
  if (!projectNameOrId) {
    return refuseTarget(
      client,
      AGENT_REASON.MISSING_ARGUMENTS,
      `Missing project name. Usage: \`vercel ${command} <name>\`. The project is never taken from the linked folder.`,
      `${command} <name>`,
      'Replace <name> with the project name or ID'
    );
  }

  // The `scope` of the folder's `vercel.json` picks the team of a run that
  // names none, and anyone with the repository can change it.
  const teamFromFolder = Boolean(client.localConfig?.scope);
  if ((noTerminal || teamFromFolder) && !(await isTeamExplicit(client))) {
    return refuseTarget(
      client,
      AGENT_REASON.MISSING_SCOPE,
      noTerminal
        ? `Can't run \`vercel ${command}\` without a team in non-interactive mode. Pass --scope <team>.`
        : `Can't run \`vercel ${command}\` with the team that this folder's vercel.json sets. Pass --scope <team>.`,
      `${command} ${projectNameOrId} --scope <TEAM>`,
      'Replace <TEAM> with the team that owns the project'
    );
  }

  try {
    const project = await getProjectByNameOrId(client, projectNameOrId);
    if (project instanceof ProjectNotFound) {
      throw project;
    }
    return project;
  } catch (err: unknown) {
    exitWithNonInteractiveError(client, err, 1, {
      variant,
      projectName: projectNameOrId,
    });
    printError(err);
    return 1;
  }
}
