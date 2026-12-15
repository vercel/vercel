import chalk from 'chalk';
import type Client from '../../util/client';
import { requireProjectContext } from '../../util/projects/require-project-context';
import output from '../../output-manager';
import { outputActionRequired } from '../../util/agent-output';
import {
  AGENT_STATUS,
  AGENT_REASON,
  AGENT_ACTION,
} from '../../util/agent-output-constants';
import { addSubcommand } from './command';
import {
  parseSubcommandArgs,
  isValidUrl,
  buildRedirectsSuggestionFlags,
  getArgsAfterRedirectsSubcommand,
  getRedirectGlobalFlagsOnly,
  getRedirectPromoteSuggestionFlags,
} from './shared';
import { getCommandNamePlain } from '../../util/pkg-name';
import putRedirects from '../../util/redirects/put-redirects';
import updateRedirectVersion from '../../util/redirects/update-redirect-version';
import getRedirectVersions from '../../util/redirects/get-redirect-versions';
import stamp from '../../util/output/stamp';
import { trackCreatedId } from '../../util/telemetry/created-id';

/**
 * Adds a new redirect to the current project and stages the changes for production.
 */
export default async function add(client: Client, argv: string[]) {
  const parsed = await parseSubcommandArgs(argv, addSubcommand);
  if (typeof parsed === 'number') return parsed;

  const link = await requireProjectContext(
    client,
    'redirects',
    parsed.flags['--project']
  );
  if (typeof link === 'number') return link;

  const { project, org } = link;
  const teamId = org.type === 'team' ? org.id : undefined;

  const { versions } = await getRedirectVersions(client, project.id, teamId);
  const existingStagingVersion = versions.find(v => v.isStaging);

  const { args, flags } = parsed;
  const skipPrompts = flags['--yes'] || client.nonInteractive;

  if (client.nonInteractive && (!args[0] || !args[1])) {
    const sourcePart = args[0] || '<source>';
    const destPart =
      args[1] !== undefined && args[1] !== '' ? args[1] : '<destination>';
    const flagParts = buildRedirectsSuggestionFlags(
      client.argv.slice(2),
      'add'
    );
    const cmd = getCommandNamePlain(
      `redirects add ${sourcePart} ${destPart} ${flagParts.join(' ')}`.trim()
    );
    outputActionRequired(
      client,
      {
        status: AGENT_STATUS.ACTION_REQUIRED,
        reason: AGENT_REASON.MISSING_ARGUMENTS,
        action: AGENT_ACTION.MISSING_ARGUMENTS,
        message: `In non-interactive mode source and destination are required. Run: ${cmd}`,
        next: [{ command: cmd, when: 'to add a redirect' }],
      },
      2
    );
    return 2;
  }

  let source: string;
  if (args[0]) {
    source = args[0];
    if (!isValidUrl(source)) {
      output.error(
        'Source must be a relative path (starting with /) or an absolute URL'
      );
      return 2;
    }
  } else {
    if (skipPrompts) {
      output.error(
        'Source and destination are required when using --yes. Use: vercel redirects add <source> <destination> --yes'
      );
      return 2;
    }
    output.log('Add a new redirect\n');
    source = await client.input.text({
      message: 'What is the source URL?',
      validate: val => {
        if (!val) {
          return 'Source URL cannot be empty';
        }
        if (!isValidUrl(val)) {
          return 'Must be a relative path (starting with /) or an absolute URL';
        }
        return true;
      },
    });
  }

  let destination: string;
  if (args[1]) {
    destination = args[1];
    if (!isValidUrl(destination)) {
      output.error(
        'Destination must be a relative path (starting with /) or an absolute URL'
      );
      return 2;
    }
  } else {
    if (skipPrompts) {
      output.error(
        'Source and destination are required when using --yes. Use: vercel redirects add <source> <destination> --yes'
      );
      return 2;
    }
    if (!args[0]) {
      output.log('Add a new redirect\n');
    }
    destination = await client.input.text({
      message: 'What is the destination URL?',
      validate: val => {
        if (!val) {
          return 'Destination URL cannot be empty';
        }
        if (!isValidUrl(val)) {
          return 'Must be a relative path (starting with /) or an absolute URL';
        }
        return true;
      },
    });
  }

  let statusCode: number;
  if (flags['--status']) {
    statusCode = flags['--status'];
    if (![301, 302, 307, 308].includes(statusCode)) {
      output.error('Status code must be 301, 302, 307, or 308');
      return 1;
    }
  } else if (skipPrompts) {
    statusCode = 307;
  } else {
    statusCode = await client.input.select({
      message: 'Select the status code:',
      choices: [
        {
          name: '307 - Temporary Redirect (preserves request method)',
          value: 307,
        },
        {
          name: '308 - Permanent Redirect (preserves request method)',
          value: 308,
        },
        {
          name: '301 - Moved Permanently (cached by browsers)',
          value: 301,
        },
        {
          name: '302 - Found (temporary redirect, not cached)',
          value: 302,
        },
      ],
    });
  }

  let caseSensitive: boolean;
  if (flags['--case-sensitive'] !== undefined) {
    caseSensitive = flags['--case-sensitive'];
  } else if (skipPrompts) {
    caseSensitive = false;
  } else {
    caseSensitive = await client.input.confirm(
      'Should the redirect be case sensitive?',
      false
    );
  }

  let preserveQueryParams: boolean;
  if (flags['--preserve-query-params'] !== undefined) {
    preserveQueryParams = flags['--preserve-query-params'];
  } else if (skipPrompts) {
    preserveQueryParams = false;
  } else {
    preserveQueryParams = await client.input.confirm(
      'Should query parameters be preserved?',
      false
    );
  }

  let versionName: string | undefined;
  if (flags['--name']) {
    versionName = flags['--name'];
    if (versionName && versionName.length > 256) {
      output.error('Name must be 256 characters or less');
      return 1;
    }
  } else if (skipPrompts) {
    versionName = undefined;
  } else {
    const provideName = await client.input.confirm(
      'Do you want to provide a name for this version?',
      false
    );

    if (provideName) {
      versionName = await client.input.text({
        message: 'Version name (max 256 characters):',
        validate: val => {
          if (val && val.length > 256) {
            return 'Name must be 256 characters or less';
          }
          return true;
        },
      });
      if (!versionName) {
        versionName = undefined;
      }
    }
  }

  const addStamp = stamp();
  output.spinner('Adding redirect');

  const { alias, version } = await putRedirects(
    client,
    project.id,
    [
      {
        source,
        destination,
        statusCode,
        caseSensitive,
        preserveQueryParams,
      },
    ],
    teamId,
    versionName
  );
  trackCreatedId(client, 'redirect-version', version?.id);

  if (client.nonInteractive) {
    output.stopSpinner();
    const testUrl = alias
      ? source.startsWith('/')
        ? `https://${alias}${source}`
        : `https://${alias}`
      : undefined;
    const fullArgs = client.argv.slice(2);
    const afterAdd = getArgsAfterRedirectsSubcommand(fullArgs, 'add');
    // Only forward global flags into list/promote suggestions; add-only flags
    // (--status, --name, etc.) would break parsing on those subcommands.
    const globalFlags = getRedirectGlobalFlagsOnly(afterAdd);
    const flagsSuffix =
      globalFlags.length > 0 ? ` ${globalFlags.join(' ')}` : '';
    const listStagingCmd = getCommandNamePlain(
      `redirects list --staging${flagsSuffix}`.trim()
    );
    const promoteFlagParts = getRedirectPromoteSuggestionFlags(afterAdd);
    const promoteCmd = getCommandNamePlain(
      `redirects promote ${version.id} ${promoteFlagParts.join(' ')}`.trim()
    );
    const jsonOutput: Record<string, unknown> = {
      status: AGENT_STATUS.OK,
      redirect: {
        source,
        destination,
        statusCode,
        caseSensitive,
        preserveQueryParams,
      },
      version: { id: version.id, name: version.name || version.id },
      ...(alias && { alias, testUrl }),
      /** Redirect exists only in staging until promote; production list stays unchanged. */
      stagingOnly: true,
      inProduction: false,
      message:
        'Redirect was added to a staging version only—not live in production yet. ' +
        '`vercel redirects list` (without --staging) shows production redirects only, so you may see 0 until you promote. ' +
        `Use ${listStagingCmd} to see staged redirects including this one, then ${promoteCmd} to promote this staging version to production.`,
      next: [
        {
          command: listStagingCmd,
          when: 'To list staged redirects (includes this redirect)',
        },
        {
          command: promoteCmd,
          when: 'To promote this staging version to production',
        },
      ],
    };
    client.stdout.write(`${JSON.stringify(jsonOutput, null, 2)}\n`);
    return 0;
  }

  output.log(`${chalk.cyan('✓')} Redirect added ${chalk.gray(addStamp())}`);

  output.print(`\n  ${chalk.bold('Redirect:')}\n`);
  output.print(`    ${chalk.cyan(source)} → ${chalk.cyan(destination)}\n`);
  output.print(`    Status: ${statusCode}\n`);
  output.print(`    Case sensitive: ${caseSensitive ? 'Yes' : 'No'}\n`);
  output.print(
    `    Preserve query params: ${preserveQueryParams ? 'Yes' : 'No'}\n`
  );

  if (alias) {
    const testUrl = source.startsWith('/')
      ? `https://${alias}${source}`
      : `https://${alias}`;
    output.print(
      `\n  ${chalk.bold('Test your changes:')} ${chalk.cyan(testUrl)}\n`
    );
  }

  const newVersionName = version.name || version.id;
  output.print(`  ${chalk.bold('New staging version:')} ${newVersionName}\n\n`);

  if (!existingStagingVersion) {
    const shouldPromote = await client.input.confirm(
      'This is the only staged change. Do you want to promote it to production now?',
      false
    );

    if (shouldPromote) {
      const promoteStamp = stamp();
      output.spinner('Promoting to production');

      await updateRedirectVersion(
        client,
        project.id,
        version.id,
        'promote',
        teamId
      );

      output.log(
        `${chalk.cyan('✓')} Version promoted to production ${chalk.gray(promoteStamp())}`
      );
    }
  } else {
    output.warn(
      `There are other staged changes. Please review all changes with ${chalk.cyan('vercel redirects list --staging')} before promoting to production.`
    );
  }

  return 0;
}
