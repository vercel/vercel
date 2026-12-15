import type Client from '../../util/client';
import { inspectSubcommand } from './command';
import { printAutomationDetails } from './format';
import { parseSubcommand, printJson, resolveAutomationsTeam } from './shared';
import { readAutomationArg, resolveAutomationOrFail } from './target';

export default async function inspectCommand(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsed = parseSubcommand(client, argv, inspectSubcommand.options, [
    'inspect',
  ]);
  if (typeof parsed === 'number') return parsed;
  const { args, flags, json } = parsed;

  const target = readAutomationArg(client, json, args, 'inspect');
  if (typeof target === 'number') return target;

  const team = await resolveAutomationsTeam(client, json, ['inspect', target]);
  if (typeof team === 'number') return team;

  const includeScript = Boolean(flags['--include-script']);
  const automation = await resolveAutomationOrFail(
    client,
    team.teamId,
    json,
    target,
    `inspect automation ${target}`,
    { includeScript }
  );
  if (typeof automation === 'number') return automation;

  if (json) {
    const out = includeScript
      ? automation
      : (({ script: _script, ...rest }) => rest)(automation);
    return printJson(client, {
      automation: out,
      teamId: team.teamId,
    });
  }

  printAutomationDetails(client, automation, { includeScript });
  return 0;
}
