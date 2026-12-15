import chars from '../../util/output/chars';
import table from '../../util/output/table';
import { gray } from 'chalk';
import getUser from '../../util/get-user';
import { InvalidToken } from '../../util/errors-ts';
import getTeams from '../../util/teams/get-teams';
import { packageName } from '../../util/pkg-name';
import getCommandFlags from '../../util/get-command-flags';
import cmd from '../../util/output/cmd';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { printError } from '../../util/error';
import { outputAgentError } from '../../util/agent-output';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { listSubcommand } from './command';
import { validateJsonOutput } from '../../util/output-format';
import output from '../../output-manager';
import { TeamsListTelemetryClient } from '../../util/telemetry/commands/teams/list';
import { validateLsArgs } from '../../util/validate-ls-args';
import {
  getPaginationOpts,
  INVALID_NEXT_MESSAGE,
  parseNumericCursor,
} from '../../util/get-pagination-opts';
import { printNextPageCommand } from '../../util/pagination';

export default async function list(
  client: Client,
  argv: string[]
): Promise<number> {
  const { config, telemetryEventStore } = client;
  const telemetry = new TeamsListTelemetryClient({
    opts: {
      store: telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(listSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: 'error',
          reason: 'invalid_arguments',
          message: error instanceof Error ? error.message : String(error),
        },
        2
      );
    }
    printError(error);
    return 2;
  }

  const validationResult = validateLsArgs({
    commandName: 'teams ls',
    args: parsedArgs.args,
    maxArgs: 0,
    exitCode: 2,
  });
  if (validationResult !== 0) {
    return validationResult;
  }

  const next = parseNumericCursor(parsedArgs.flags['--next']);
  const limit = parsedArgs.flags['--limit'];
  const formatResult = validateJsonOutput(parsedArgs.flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  telemetry.trackCliOptionNext(parsedArgs.flags['--next']);
  telemetry.trackCliOptionLimit(limit);
  telemetry.trackCliOptionFormat(parsedArgs.flags['--format']);
  telemetry.trackCliOptionCount(parsedArgs.flags['--count']);
  telemetry.trackCliOptionUntil(parsedArgs.flags['--until']);
  telemetry.trackCliOptionSince(parsedArgs.flags['--since']);

  if (typeof next !== 'undefined' && !Number.isInteger(next)) {
    output.error(INVALID_NEXT_MESSAGE);
    return 2;
  }
  try {
    getPaginationOpts(parsedArgs.flags);
  } catch (error) {
    output.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  output.spinner('Fetching teams');
  const teamsResponse = await getTeams(client, {
    next,
    limit,
    apiVersion: 2,
  });
  // Defend against an API response that omits `teams` entirely (e.g. an
  // empty/unexpected payload) so we don't crash further down.
  const teams = teamsResponse.teams ?? [];
  const { pagination } = teamsResponse;
  let { currentTeam } = config;

  output.spinner('Fetching user information');
  // An app token has no user, so its list has no personal account.
  const user = await getUser(client).catch((err: unknown) => {
    if (err instanceof InvalidToken) return null;
    throw err;
  });

  // An agent run with no team chosen has no current scope, not the account.
  const accountIsCurrent =
    !!user &&
    !currentTeam &&
    !client.isTeamUnchosen() &&
    user.version !== 'northstar';

  if (user && accountIsCurrent) {
    currentTeam = user.id;
  }

  const teamList = teams.map(({ id, slug, name, billing }) => ({
    id,
    name,
    plan: billing?.plan ?? null,
    value: slug,
    isCurrent: id === currentTeam,
  }));

  if (user && user.version !== 'northstar') {
    teamList.unshift({
      id: user.id,
      name: user.email,
      plan: user.billing?.plan ?? null,
      value: user.username || user.email,
      isCurrent: accountIsCurrent,
    });
  }

  // Bring the current Team to the beginning of the list
  if (!accountIsCurrent) {
    const index = teamList.findIndex(choice => choice.id === currentTeam);
    if (index !== -1) {
      const choice = teamList.splice(index, 1)[0];
      teamList.unshift(choice);
    }
  }

  output.stopSpinner();

  if (teamList.length === 0) {
    // The API returned no usable team data for this credential (e.g. a
    // personal-account-only OAuth grant with no team memberships). Surface
    // a clear, actionable error instead of rendering an empty/garbled list.
    output.error(
      'No teams are visible to the current credential. ' +
        `Run ${cmd(`${packageName} whoami`)} to check which account you're ` +
        'authenticated as, or re-authorize your credential with team-level access.'
    );
    return 1;
  }

  if (asJson) {
    const jsonOutput = {
      teams: teamList.map(team => ({
        id: team.id,
        slug: team.value,
        name: team.name,
        plan: team.plan,
        current: team.isCurrent,
      })),
      pagination,
    };
    client.stdout.write(`${JSON.stringify(jsonOutput, null, 2)}\n`);
  } else {
    client.stdout.write('\n'); // empty line

    const teamTable = table(
      [
        ['id', 'Team name', 'Plan'].map(str => gray(str)),
        ...teamList.map(team => [team.value, team.name, team.plan ?? '-']),
      ],
      { hsep: 5 }
    );
    client.stderr.write(
      currentTeam
        ? teamTable
            .split('\n')
            .map((line, i) => {
              const prefix =
                i > 0 ? (teamList[i - 1].isCurrent ? chars.tick : ' ') : ' ';
              return `${prefix} ${line}`;
            })
            .join('\n')
        : teamTable
    );
    client.stderr.write('\n');

    if (pagination?.next) {
      const flags = getCommandFlags(parsedArgs.flags, [
        '--next',
        '-N',
        '-d',
        '--format',
      ]);
      const nextCmd = `${packageName} teams ls${flags} --next ${pagination.next}`;
      client.stdout.write('\n'); // empty line
      printNextPageCommand(nextCmd);
    }
  }

  return 0;
}
