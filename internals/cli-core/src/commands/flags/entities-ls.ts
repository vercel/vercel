import chalk from 'chalk';
import plural from 'pluralize';
import type Client from '../../util/client';
import { buildCommandWithGlobalFlags } from '../../util/agent-output';
import cmd from '../../util/output/cmd';
import { quoteArg } from '../../util/flags/quote-arg';
import { getFlagSettingsIfSetUp } from '../../util/flags/get-flags';
import formatTable from '../../util/format-table';
import stamp from '../../util/output/stamp';
import output from '../../output-manager';
import { entitiesListSubcommand } from './command';
import type { FlagSettingsEntity } from '../../util/flags/types';
import { getProjectNameFromFlags } from './project';
import {
  formatAttributeList,
  parseEntityArguments,
  isExitCodeResult,
  resolveEntitiesProject,
} from './entities-common';

export default async function entitiesLs(
  client: Client,
  argv: string[]
): Promise<number> {
  const parsedArgs = parseEntityArguments(
    client,
    argv,
    entitiesListSubcommand.options
  );

  const { flags } = parsedArgs;
  const json = flags['--json'] as boolean | undefined;
  const projectName = getProjectNameFromFlags(flags);

  const context = await resolveEntitiesProject(client, projectName);
  if (isExitCodeResult(context)) {
    return context.exitCode;
  }

  const { project, org, projectSlugLink } = context;
  const lsStamp = stamp();

  output.spinner(`Fetching feature flag entities for ${projectSlugLink}`);

  const settings = await getFlagSettingsIfSetUp(client, project.id);
  output.stopSpinner();

  const entities = settings?.entities ?? [];

  if (json) {
    client.stdout.write(`${JSON.stringify({ entities }, null, 2)}\n`);
  } else if (entities.length === 0) {
    if (settings) {
      output.log(
        `No feature flag entities found for ${projectSlugLink} ${chalk.gray(lsStamp())}`
      );
    } else {
      output.log(
        `Flags is not set up for ${projectSlugLink} yet. Creating an entity sets it up and adds the default ${chalk.bold('user')} and ${chalk.bold('team')} entities.`
      );
    }
    const selectsTarget =
      projectName !== undefined || hasArg(client.argv, ['--cwd']);
    const selectsTeam = selectsTarget || hasArg(client.argv, ['--team', '-T']);
    const target = [
      selectsTarget ? `--project ${quoteArg(project.name)}` : '',
      selectsTeam ? `--scope ${quoteArg(org.slug)}` : '',
    ]
      .filter(Boolean)
      .join(' ');
    output.log(
      `\nCreate one with: ${cmd(
        buildCommandWithGlobalFlags(
          client.argv,
          `flags entities create device --label Device --attribute os:string${target ? ` ${target}` : ''}`,
          undefined,
          { excludeFlags: ['--cwd', '--team'] }
        )
      )}`
    );
  } else {
    output.log(
      `${plural('feature flag entity', entities.length, true)} found for ${projectSlugLink} ${chalk.gray(lsStamp())}`
    );
    printEntitiesTable(entities);
  }

  return 0;
}

function hasArg(argv: string[], names: string[]): boolean {
  return argv
    .slice(2)
    .some(arg =>
      names.some(name => arg === name || arg.startsWith(`${name}=`))
    );
}

function printEntitiesTable(entities: FlagSettingsEntity[]) {
  const headers = ['Kind', 'Label', 'Attributes'];
  const rows = entities.map(entity => [
    chalk.bold(entity.kind),
    entity.label,
    formatAttributeList(entity),
  ]);

  const table = formatTable(headers, ['l', 'l', 'l'], [{ name: '', rows }]);
  output.print(`\n${table}\n`);
}
