import type { Project } from '@vercel-internals/types';
import type Client from '../client';
import { quoteArg } from '../flags/quote-arg';
import { parseArguments } from '../get-args';
import { jsonNextStep, type JsonNextStep } from '../json-output';
import getTeamByIdOrSlug, { teamCache } from '../teams/get-team-by-id-or-slug';

/**
 * The `--scope` value for the team that owns a project, for a suggested
 * command that names the project. Run on its own, the name resolves in the
 * selected team, so it could act on a same-named project there.
 *
 * The run found the project by name in the team it acts on, so that is the
 * team the run was given with `--scope`, as typed: the suggestion then reads
 * the same on every run. Without one the slug is looked up when it isn't
 * cached, and the ID, which `--scope` also accepts, is the fallback.
 */
export async function resolveProjectScope(
  client: Client,
  project: Project
): Promise<string | undefined> {
  const accountId = project.accountId;
  if (!accountId?.startsWith('team_')) {
    return undefined;
  }
  const { flags } = parseArguments(
    client.argv.slice(2),
    {},
    { permissive: true }
  );
  const given = flags['--scope'] || flags['--team'];
  if (given) {
    return given;
  }
  const cached = teamCache.get(accountId)?.slug;
  if (cached) {
    return cached;
  }
  try {
    const team = await getTeamByIdOrSlug(client, accountId, {
      useCurrentTeam: false,
    });
    return team.slug;
  } catch {
    return accountId;
  }
}

const TEAM_OPTION = /^(--scope|--team|-S|-T)$/;
const TEAM_OPTION_WITH_VALUE = /^(--scope|--team)=/;

/**
 * A `next` entry for a command that acts on a project in the team `scope`. It
 * carries `--scope` for that team once, right after the command, in place of
 * any team option the run was given.
 */
export function projectNextStep(
  client: Client,
  scope: string | undefined,
  args: string[],
  when?: string
): JsonNextStep {
  const step = jsonNextStep(client, args, when);
  if (!scope) {
    return step;
  }
  const commandLength = 1 + args.length;
  const carried = step.argv.slice(commandLength);
  const kept: string[] = [];
  for (let i = 0; i < carried.length; i++) {
    const arg = carried[i];
    if (TEAM_OPTION.test(arg)) {
      const value = carried[i + 1];
      if (value !== undefined && !value.startsWith('-')) {
        i++;
      }
      continue;
    }
    if (TEAM_OPTION_WITH_VALUE.test(arg)) {
      continue;
    }
    kept.push(arg);
  }
  const argv = [
    ...step.argv.slice(0, commandLength),
    '--scope',
    scope,
    ...kept,
  ];
  return { ...step, argv, command: argv.map(quoteArg).join(' ') };
}
