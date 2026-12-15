import chalk from 'chalk';
import type Client from '../client';
import getUser from '../get-user';
import { getIntrospectedAppTeam } from '../app';
import { InvalidToken } from '../errors-ts';
import getTeams from '../teams/get-teams';
import getTeamByIdOrSlug from '../teams/get-team-by-id-or-slug';
import type { User, Team, Org } from '@vercel-internals/types';
import { getPlatformEnv } from '@vercel/build-utils';
import { emoji } from '../emoji';
import output from '../../output-manager';
import param from '../output/param';
import { printAlignedLabel } from '../output/print-aligned-label';
import { getCommandName, packageName } from '../pkg-name';
import {
  outputActionRequired,
  type ActionRequiredPayload,
} from '../agent-output';

type Choice = { name: string; value: Org };

function getScopeOrTeamFromArgv(argv: string[]): string | null {
  const args = argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--scope' || arg === '--team' || arg === '-S' || arg === '-T') {
      const next = args[i + 1];
      if (typeof next === 'string' && !next.startsWith('-')) {
        return next;
      }
      continue;
    }
    if (arg.startsWith('--scope=')) {
      return arg.slice('--scope='.length);
    }
    if (arg.startsWith('--team=')) {
      return arg.slice('--team='.length);
    }
  }
  return null;
}

/**
 * The team an explicit scope names, looked up on its own instead of listing
 * every team (startup has often looked it up already). Returns undefined for
 * anything else — the personal account, a team the lookup can't read, a typo —
 * so the full lookup below handles it with the same errors and prompts.
 */
async function findExplicitTeam(
  client: Client,
  scope: string | null
): Promise<Org | undefined> {
  if (!scope) return undefined;
  // A scope naming the user goes through the full lookup, where a team with
  // the same slug still wins over the personal account.
  const knownUser = client.user ?? client.authConfig.cachedUser;
  if (knownUser && (knownUser.id === scope || knownUser.username === scope)) {
    return undefined;
  }
  try {
    const team = await getTeamByIdOrSlug(client, scope, {
      useCurrentTeam: false,
    });
    if (team.id === scope || team.slug === scope) {
      return { type: 'team', id: team.id, slug: team.slug };
    }
  } catch (err) {
    output.debug(`Direct team lookup for scope "${scope}" failed: ${err}`);
  }
  return undefined;
}

export default async function selectOrg(
  client: Client,
  question: string,
  autoConfirm?: boolean,
  searchable = false,
  /** Filled with resolution details for callers that adjust follow-up UI. */
  meta?: { choiceCount?: number },
  description?: string
): Promise<Org> {
  const {
    config: { currentTeam },
  } = client;

  // An explicit signal — `--scope`/`--team`, `vercel.json` `scope`,
  // `VERCEL_ORG_ID` — selects the team directly. The globally selected team
  // (`vc switch`, login default) is a guess, not a signal, and must not
  // silently decide where a project gets linked.
  const localConfigScope = client.localConfig?.scope;
  const explicitScope =
    getScopeOrTeamFromArgv(client.argv) ??
    (typeof localConfigScope === 'string' ? localConfigScope : null) ??
    getPlatformEnv('ORG_ID') ??
    null;

  output.spinner('Loading teams…', 1000);
  let user: User;
  let teams: Team[];
  try {
    const explicitTeam = await findExplicitTeam(client, explicitScope);
    if (explicitTeam) {
      return explicitTeam;
    }
    const [userResult, teamsResult] = await Promise.allSettled([
      getUser(client),
      getTeams(client),
    ]);
    if (userResult.status === 'rejected') {
      // An app token can't list users or teams; it may only use its own team.
      const appTeam =
        userResult.reason instanceof InvalidToken
          ? await getIntrospectedAppTeam(client)
          : undefined;
      if (
        appTeam &&
        (!explicitScope ||
          explicitScope === appTeam.id ||
          explicitScope === appTeam.slug)
      ) {
        return {
          type: 'team',
          id: appTeam.id,
          slug: appTeam.slug || appTeam.id,
        };
      }
      throw userResult.reason;
    }
    if (teamsResult.status === 'rejected') {
      throw teamsResult.reason;
    }
    user = userResult.value;
    teams = teamsResult.value;
  } finally {
    output.stopSpinner();
  }

  // Match the `vc switch` label format: `Name (slug)` plus a bold `(current)`
  // marker and a lock for teams that require SSO.
  const formatChoiceName = (
    name: string,
    slug: string,
    isCurrent: boolean,
    limited: boolean | undefined
  ): string => {
    let title = `${name} (${slug})`;
    if (isCurrent) {
      title += ` ${chalk.bold('(current)')}`;
    }
    if (limited) {
      title += ` ${emoji('locked')}`;
    }
    return title;
  };

  const personalAccountChoice =
    user.version === 'northstar'
      ? []
      : [
          {
            name: formatChoiceName(
              user.name || user.username,
              user.username,
              !currentTeam,
              user.limited
            ),
            value: { type: 'user', id: user.id, slug: user.username },
          } as const,
        ];

  // Agents see no default team at the top of the list to pick by habit.
  const orderedTeams = client.ignoresSavedTeam
    ? teams
    : teams.sort(a => (a.id === user.defaultTeamId ? -1 : 1));

  const choices: Choice[] = [
    ...personalAccountChoice,
    ...orderedTeams.map<Choice>(team => ({
      name: formatChoiceName(
        team.name || team.slug,
        team.slug,
        team.id === currentTeam,
        team.limited
      ),
      value: { type: 'team', id: team.id, slug: team.slug },
    })),
  ];

  const defaultChoiceIndex = Math.max(
    choices.findIndex(choice => choice.value.id === currentTeam),
    0
  );

  if (meta) {
    meta.choiceCount = choices.length;
  }

  const matchExplicitScope = (): Org | undefined => {
    if (!explicitScope) return undefined;
    const match = choices.find(
      c => c.value.id === explicitScope || c.value.slug === explicitScope
    );
    if (match) return match.value;

    // An explicit scope naming the user (id/email/username) resolves to the
    // personal account when one is available (non-Northstar users).
    if (
      user.id === explicitScope ||
      user.email === explicitScope ||
      user.username === explicitScope
    ) {
      return choices.find(c => c.value.type === 'user')?.value;
    }
    return undefined;
  };

  // Strict resolution when prompting is impossible (non-interactive mode or
  // no TTY): only an explicit signal or a single unambiguous choice selects
  // a team.
  if (client.nonInteractive || !client.stdin.isTTY) {
    const match = matchExplicitScope();
    if (match) return match;

    if (choices.length === 1) {
      return choices[0].value;
    }

    const actionRequired: ActionRequiredPayload = {
      status: 'action_required',
      reason: 'missing_scope',
      message:
        choices.length > 0
          ? 'Provide --scope explicitly. No default is applied in non-interactive mode.'
          : 'No teams available.',
      ...(choices.length > 0 && {
        userActionRequired: true,
        hint: 'Ask the user which team to use, then run the matching command in next[]. Do not choose a team yourself.',
      }),
      choices: choices.map(c => ({
        id: c.value.id,
        name: c.value.slug,
      })),
      next: choices.map(c => ({
        command: `${packageName} link --scope ${c.value.slug}`,
      })),
    };
    // Emits JSON and exits in non-interactive mode; no-op otherwise.
    outputActionRequired(client, actionRequired);
    output.error(
      choices.length > 0
        ? `Multiple teams found. Teams are never auto-selected when the CLI runs without an interactive terminal. Re-run this command with ${param(
            '--scope <slug>'
          )}, or run ${getCommandName('teams ls')} to list your teams.`
        : 'No teams available.'
    );
    process.exit(1);
  }

  // An explicit signal answers the team question without prompting. The team
  // is never guessed from the globally selected team — with multiple choices
  // and no signal, ask (even under `--yes`, which answers confirmations, not
  // data questions).
  const explicitOrg = matchExplicitScope();
  if (explicitOrg) {
    return explicitOrg;
  }

  // A single choice is unambiguous: skip the prompt and show the resolved
  // team as state instead. Prompts are for decisions, rows are for facts.
  if (choices.length === 1) {
    printAlignedLabel('Team', choices[0].value.slug);
    return choices[0].value;
  }

  const descriptionLine = description
    ? `\n${chalk.dim(`  ${description}`)}`
    : '';

  if (!searchable) {
    return await client.input.select({
      message: `${question}${descriptionLine}`,
      choices,
      default: choices[defaultChoiceIndex].value,
    });
  }

  const defaultChoice = choices[defaultChoiceIndex];
  const initialChoices = defaultChoice
    ? [defaultChoice, ...choices.filter(choice => choice !== defaultChoice)]
    : choices;

  const pageSize = 15;
  const countHint =
    choices.length > pageSize
      ? ` ${chalk.dim(`(${choices.length} teams)`)}`
      : '';

  return await client.input.search<Org>({
    message: `${question}${countHint}${descriptionLine}`,
    pageSize,
    source: term => {
      const searchTerm = term?.trim().toLowerCase();
      if (!searchTerm) {
        return initialChoices;
      }

      return choices.filter(
        choice =>
          choice.name.toLowerCase().includes(searchTerm) ||
          choice.value.slug.toLowerCase().includes(searchTerm)
      );
    },
  });
}
