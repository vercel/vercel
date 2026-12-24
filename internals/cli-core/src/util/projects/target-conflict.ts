import { getPlatformEnv } from '@vercel/build-utils';
import type { ProjectLinked } from '@vercel-internals/types';
import output from '../../output-manager';
import { outputAgentError } from '../agent-output';
import { AGENT_REASON } from '../agent-output-constants';
import { getOrgSlug } from '../app';
import type Client from '../client';
import { isAPIError, ProjectNotFound } from '../errors-ts';
import { parseArguments } from '../get-args';
import { hasExplicitScopeValue, scopeFlagPassed } from '../get-scope';
import { printNextSteps, type NextStep } from '../output/next-steps';
import { remoteText } from '../output/remote-text';
import getTeamByIdOrSlug from '../teams/get-team-by-id-or-slug';
import { getCachedTeamSlug } from '../teams/team-name-cache';
import getProjectByNameOrId from './get-project-by-id-or-name';

/**
 * The team or account that a run selects with `--scope`, `--team`, or `scope`
 * in `vercel.json`. A personal account has no team ID.
 */
export interface SelectedScope {
  teamId: string | undefined;
}

/** A name that is safe to put in a message and in a command as it is. */
const SELECTOR = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const plain = (name: string | undefined) =>
  name && SELECTOR.test(name) ? name : undefined;

/**
 * The scope that this run selects, or `undefined` when it selects none. Read
 * it before the command sets `client.config.currentTeam` to the team of the
 * linked project.
 */
export function getSelectedScope(client: Client): SelectedScope | undefined {
  return hasExplicitScopeValue(client)
    ? { teamId: client.config.currentTeam || undefined }
    : undefined;
}

/**
 * Whether the selected scope disagrees with the owner of a link, by ID alone.
 * For a check before the first request, when only the link file is known.
 */
export function scopeDisagreesWithOwner(
  selectedScope: SelectedScope | undefined,
  ownerId: string
): boolean {
  if (!selectedScope) {
    return false;
  }
  const ownerTeamId = ownerId.startsWith('team_') ? ownerId : undefined;
  return ownerTeamId !== selectedScope.teamId;
}

/**
 * The value of `--scope` or `--team` on the command line. An empty value
 * selects nothing: the scope of `vercel.json` applies.
 */
function getTypedScope(client: Client): string | undefined {
  if (!scopeFlagPassed(client.argv)) {
    return undefined;
  }
  const { flags } = parseArguments(
    client.argv.slice(2),
    {},
    { permissive: true }
  );
  const typed = flags['--scope'] || flags['--team'];
  return typeof typed === 'string' && typed ? typed : undefined;
}

/**
 * The slug of the owner of `link`'s project. The link of a command that
 * skips the owner lookup has no slug, so this asks for the team. A token
 * that can't read the team gets the ID.
 */
async function getOwnerSlug(
  client: Client,
  org: ProjectLinked['org']
): Promise<string> {
  const slug = await getOrgSlug(client, org);
  if (slug !== org.id || !org.id.startsWith('team_')) {
    return slug;
  }
  const saved = getCachedTeamSlug(client.config, org.id);
  if (saved) {
    return saved;
  }
  // The path names the team, so the selected team must not scope the lookup.
  return getTeamByIdOrSlug(client, org.id, { useCurrentTeam: false }).then(
    team => team.slug || slug,
    () => slug
  );
}

/**
 * Whether the API finds the project in the team that `slug` names. For a
 * token that can't read its teams: the entry point sends the `--scope` slug
 * as the team, and only the API can check it.
 */
async function isProjectInTeam(
  client: Client,
  projectId: string,
  slug: string
): Promise<boolean> {
  try {
    const project = await getProjectByNameOrId(client, projectId, slug);
    return !(project instanceof ProjectNotFound) && project.id === projectId;
  } catch (err: unknown) {
    if (
      isAPIError(err) &&
      err.status === 403 &&
      !err.invalidToken &&
      !err.missingToken
    ) {
      return false;
    }
    throw err;
  }
}

/**
 * `argv` with the project and its owner named, for a command that a person
 * approves and an agent runs later: it then acts on `link`'s project from
 * any directory. An option that the run typed stays as it is.
 */
export async function getNamedArgv(
  client: Client,
  link: ProjectLinked,
  projectOption: string | undefined
): Promise<string[]> {
  const named: string[] = [];
  if (!projectOption) {
    // The ID, not the name: a token that can't read the project resolves a
    // project ID from the command line, but not a name.
    named.push('--project', link.project.id);
  }
  if (!getTypedScope(client)) {
    const ownerId = link.project.accountId || link.org.id;
    const ownerSlug = await getOwnerSlug(client, link.org);
    // No selector names a personal account whose user name is not known.
    if (ownerId.startsWith('team_') || ownerSlug !== link.org.id) {
      named.push('--scope', plain(ownerSlug) ?? ownerId);
    }
  }
  // Options go before `--`, which ends them.
  const separator = client.argv.indexOf('--', 2);
  const end = separator === -1 ? client.argv.length : separator;
  return [...client.argv.slice(0, end), ...named, ...client.argv.slice(end)];
}

/**
 * Stops a command when the team that the run selects is not the owner of the
 * project that the directory or the environment supplies. A link must not
 * replace the team that the command line names.
 *
 * Call it after the project resolves and before the first request for the
 * project's data. Returns the exit code, or `undefined` when the two agree.
 */
export async function rejectTargetConflict(
  client: Client,
  link: ProjectLinked,
  selectedScope: SelectedScope | undefined,
  {
    commandName,
    projectOption,
    exitCode = 1,
    argumentsHint,
  }: {
    /** The command as a person types it, such as `vercel env rm`. */
    commandName: string;
    projectOption?: string;
    /** The exit code of a command that had this check before, when not 1. */
    exitCode?: number;
    /** The required arguments of the command, such as `<name>`. */
    argumentsHint?: string;
  }
): Promise<number | undefined> {
  if (!selectedScope) {
    return undefined;
  }
  const selectedTeamId = selectedScope.teamId;
  // The owner that the API reports for the project, not the link file.
  const ownerId = link.project.accountId || link.org.id;
  // A personal account selects no team, so only a project that no team owns
  // matches it.
  const ownedByTeam = link.org.type === 'team' || ownerId.startsWith('team_');
  if ((ownedByTeam ? ownerId : undefined) === selectedTeamId) {
    return undefined;
  }

  // A scope that is still a slug: the lookup of `--project` went through
  // that team. For a project of the link or the environment, ask the API.
  if (
    selectedTeamId &&
    !selectedTeamId.startsWith('team_') &&
    (projectOption ||
      (await isProjectInTeam(client, link.project.id, selectedTeamId)))
  ) {
    return undefined;
  }

  const typedScope = getTypedScope(client);
  const fromEnvironment =
    !projectOption &&
    Boolean(getPlatformEnv('ORG_ID') && getPlatformEnv('PROJECT_ID'));
  // An environment variable outranks `vercel.json`. The two variables win
  // over its scope, as they did for `ls`, `rm`, `pull` and `update`.
  if (fromEnvironment && !typedScope) {
    return undefined;
  }

  // The link file or the API supplies the names. A name that is not a plain
  // selector stays out of the message and the commands: the ID stands in.
  const ownerSlug = await getOwnerSlug(client, link.org);
  const owner = plain(ownerSlug) ?? ownerId;
  const project = plain(link.project.name) ?? link.project.id;
  // The value that `--scope` takes for the selected team or account.
  const selected =
    plain(typedScope ?? client.localConfig?.scope) ??
    (selectedTeamId
      ? (plain(getCachedTeamSlug(client.config, selectedTeamId)) ??
        selectedTeamId)
      : undefined);
  const selectedName = selectedTeamId ? selected : 'your personal account';

  const supplied = fromEnvironment
    ? `VERCEL_ORG_ID and VERCEL_PROJECT_ID select project ${project} in ${owner}`
    : projectOption
      ? `Project ${project} is in ${owner}`
      : `This directory is linked to project ${project} in ${owner}`;
  const input = typedScope ? '--scope' : 'scope in vercel.json';
  // `--scope` on the command line wins over the directory: the project of the
  // directory is not in that team, so it is not used, and the run needs
  // `--project`. Two other pairs stay a conflict: `--scope` against the two
  // environment variables, and `scope` in `vercel.json` against the link.
  const scopeFirst = Boolean(typedScope) && !fromEnvironment && !projectOption;
  const message = scopeFirst
    ? `Can't run ${commandName} without a project. --scope selects ${selectedName}, and the project of this directory (${project} in ${owner}) is not in ${selectedName}. Add --project. Nothing was changed.`
    : `Can't run ${commandName}. ${supplied}, but ${input} selects ${selectedName}. Nothing was changed.`;

  // The command with its team and project named together. It repeats no
  // argument of the run, so it holds no token, value, or approval.
  const step = (label: string, scope: string, name: string): NextStep => {
    const argv = [
      ...commandName.split(' '),
      '--scope',
      scope,
      '--project',
      name,
      ...(argumentsHint ? argumentsHint.split(' ') : []),
    ];
    const command = argv.join(' ');
    return { label, command, argv, template: command.includes('<') };
  };
  // `--scope` takes the name of the user for a project of a personal account.
  const ownerSteps =
    ownedByTeam || ownerSlug !== link.org.id
      ? [
          step(
            scopeFirst
              ? `To use the project of this directory, ${project} in ${owner}`
              : `If you meant project ${project} in ${owner}`,
            owner,
            project
          ),
        ]
      : [];
  const selectedSteps: NextStep[] = [];
  if (selected) {
    const list = [
      commandName.split(' ')[0],
      'project',
      'ls',
      '--scope',
      selected,
    ];
    selectedSteps.push(
      step(
        scopeFirst
          ? `To name a project of ${selectedName}, replace <PROJECT>`
          : `If you meant ${selectedName}, replace <PROJECT> with a project there`,
        selected,
        '<PROJECT>'
      ),
      {
        label: `To list the projects in ${selectedName}`,
        command: list.join(' '),
        argv: list,
      }
    );
  }
  // The team that the run named comes first.
  const steps = scopeFirst
    ? [...selectedSteps, ...ownerSteps]
    : [...ownerSteps, ...selectedSteps];

  if (client.nonInteractive) {
    outputAgentError(
      client,
      {
        status: 'error',
        reason: scopeFirst
          ? AGENT_REASON.MISSING_PROJECT
          : AGENT_REASON.TARGET_CONFLICT,
        message,
        next: steps.map(({ label, command, argv }) => ({
          command,
          argv,
          when: label.replace(/^To (\w)/, (_, first: string) =>
            first.toUpperCase()
          ),
        })),
        data: {
          linked: {
            team: remoteText(ownerSlug || ownerId),
            project: remoteText(link.project.name),
          },
          selected: { team: selectedTeamId ? selected : null },
        },
      },
      exitCode
    );
  }
  output.fatal(message);
  printNextSteps(steps);
  return exitCode;
}
