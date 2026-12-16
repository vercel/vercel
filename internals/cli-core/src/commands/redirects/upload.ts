import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { basename } from 'path';
import chalk from 'chalk';
import plural from 'pluralize';
import type Client from '../../util/client';
import { requireProjectContext } from '../../util/projects/require-project-context';
import output from '../../output-manager';
import {
  outputActionRequired,
  buildCommandWithYes,
} from '../../util/agent-output';
import {
  AGENT_STATUS,
  AGENT_REASON,
  AGENT_ACTION,
} from '../../util/agent-output-constants';
import { outputAgentError } from '../../util/agent-output';
import {
  effectsDigest,
  requireApproval,
  type LegacyBehavior,
} from '../../util/approval';
import { remoteText } from '../../util/output/remote-text';
import { projectApprovalTarget } from '../routes/shared';
import { uploadSubcommand } from './command';
import {
  parseSubcommandArgs,
  getArgsAfterRedirectsSubcommand,
  getRedirectPromoteSuggestionFlags,
  getRedirectGlobalFlagsOnly,
  buildRedirectsSuggestionFlags,
  withGlobalFlags,
} from './shared';
import { getCommandNamePlain } from '../../util/pkg-name';
import {
  getRenamedOption,
  renameOptionInArgs,
  reportRenamedOptionError,
  withWarnings,
  type DeprecatedOptionWarning,
} from '../../util/renamed-option';
import stamp from '../../util/output/stamp';
import getRedirectVersions, {
  type RedirectVersion,
} from '../../util/redirects/get-redirect-versions';
import updateRedirectVersion from '../../util/redirects/update-redirect-version';
import getRedirects from '../../util/redirects/get-redirects';
import formatTable from '../../util/format-table';
import {
  validateUploadFile,
  validateRedirectsArray,
  validateCSVStructure,
  validateVersionName,
} from './validate-redirects';
import { trackCreatedId } from '../../util/telemetry/created-id';
import type { RedirectsTelemetryClient } from '../../util/telemetry/commands/redirects';

// The options that approve a `--force` import.
const APPROVAL_FLAGS = ['--confirm-name', '--effects-digest'];

interface UploadResult {
  alias?: string;
  version: {
    id: string;
    name?: string;
    isStaging?: boolean;
    isLive?: boolean;
    redirectCount?: number;
  };
}

/**
 * Uploads bulk redirects from a CSV or JSON file to the current project.
 * `subcommandName` is the spelling that was typed, `import` or the old
 * `upload`, so suggestions keep the options typed after it.
 */
export default async function upload(
  client: Client,
  argv: string[],
  subcommandName: string,
  telemetry?: RedirectsTelemetryClient
) {
  const parsed = await parseSubcommandArgs(argv, uploadSubcommand);
  if (typeof parsed === 'number') return parsed;
  telemetry?.trackCliOptionConfirmName(parsed.flags['--confirm-name']);

  const force = getRenamedOption<boolean>(
    parsed.flags,
    '--force',
    '--overwrite'
  );
  if ('error' in force) {
    return reportRenamedOptionError(client, force.error);
  }
  // Suggested commands teach `--force`.
  const suggestionArgv = renameOptionInArgs(
    client.argv,
    '--overwrite',
    '--force'
  );
  const overwrite = force.value || false;
  // The approval options only approve a `--force` import, so they'd
  // otherwise be ignored without a word.
  if (
    !overwrite &&
    (parsed.flags['--confirm-name'] !== undefined ||
      parsed.flags['--effects-digest'] !== undefined)
  ) {
    const message =
      '--confirm-name and --effects-digest only apply with --force. Remove them, or add --force to replace all redirects.';
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.INVALID_ARGUMENTS,
          message,
        },
        2
      );
    }
    output.error(message);
    return 2;
  }
  // A `--force` run reads the project before anyone approves it, so it finds
  // the linked project without starting Git.
  if (overwrite) {
    client.filesystemOnlyRepoDiscovery = true;
  }

  const link = await requireProjectContext(
    client,
    'redirects',
    parsed.flags['--project']
  );
  if (typeof link === 'number') return link;

  const { project, org } = link;
  const teamId = org.type === 'team' ? org.id : undefined;

  const { args, flags } = parsed;
  let skipPrompts = flags['--yes'] || false;

  const filePath = args[0];

  if (!filePath) {
    if (client.nonInteractive) {
      // `--force` is approved with `--confirm-name`, never `--yes`, and the
      // approval's values belong to a file that hasn't been named yet.
      const flagParts = buildRedirectsSuggestionFlags(
        suggestionArgv.slice(2),
        subcommandName,
        { ensureYes: !overwrite }
      ).filter(
        flag =>
          !APPROVAL_FLAGS.some(
            name => flag === name || flag.startsWith(`${name}=`)
          )
      );
      const cmd = getCommandNamePlain(
        `redirects import <file> ${flagParts.join(' ')}`.trim()
      );
      outputActionRequired(
        client,
        {
          status: AGENT_STATUS.ACTION_REQUIRED,
          reason: AGENT_REASON.MISSING_ARGUMENTS,
          action: AGENT_ACTION.MISSING_ARGUMENTS,
          message: `File path is required. Run: ${cmd}`,
          next: [
            {
              command: cmd,
              when: 'to import redirects from a CSV or JSON file',
            },
          ],
        },
        2
      );
    }
    output.error('File path is required. Use: vercel redirects import <file>');
    return 2;
  }

  // `--force` asks for its approval below, once it knows what it replaces.
  if (!overwrite && client.nonInteractive && !skipPrompts) {
    const cmd = buildCommandWithYes(suggestionArgv);
    outputActionRequired(
      client,
      {
        status: AGENT_STATUS.ACTION_REQUIRED,
        reason: AGENT_REASON.CONFIRMATION_REQUIRED,
        action: AGENT_ACTION.CONFIRMATION_REQUIRED,
        message: `In non-interactive mode use --yes to confirm import. Run: ${cmd}`,
        next: [{ command: cmd, when: 'to confirm import' }],
      },
      1
    );
    return 1;
  }

  const fileValidation = validateUploadFile(filePath);
  if (!fileValidation.valid) {
    output.error(fileValidation.error!);
    return 1;
  }

  const { versions } = await getRedirectVersions(client, project.id, teamId);
  const existingStagingVersion = versions.find(v => v.isStaging);

  // The file as approved: the bytes the preview counted are the ones sent.
  let approvedBytes: Buffer | undefined;
  let approvalWarnings: DeprecatedOptionWarning[] = [];
  if (overwrite) {
    const target = readOverwriteTarget(project.id, filePath, versions);
    if ('error' in target) {
      output.error(target.error);
      return 1;
    }
    const approval = await requireApproval(
      client,
      uploadSubcommand.consequence,
      {
        kind: 'change',
        action: 'replace all redirects',
        ...projectApprovalTarget(project),
        effects: overwriteEffects(project.name, filePath, target),
        // An approval covers this file and the versions the preview read.
        // A new version, or a different file, makes it stale.
        digest: target.digest,
      },
      flags,
      { legacy: IMPORT_LEGACY, argv: suggestionArgv }
    );
    if (!approval.approved) {
      return approval.exitCode;
    }
    // Everyone imports the file as it was read for the preview, so a file
    // changed while someone answers the prompts isn't what gets imported.
    approvedBytes = target.bytes;
    approvalWarnings = approval.warnings;
    // A run approved without a prompt doesn't ask the questions after it.
    skipPrompts = !approval.prompted;
  } else if (!skipPrompts) {
    const fileName = basename(filePath);
    const fileType = filePath.endsWith('.csv') ? 'CSV' : 'JSON';
    const message = `Import ${fileType} file "${fileName}"?`;

    const confirmed = await client.input.confirm(message, true);
    if (!confirmed) {
      output.log('Import cancelled');
      return 0;
    }
  }

  let versionName: string | undefined;
  if (!skipPrompts) {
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
      const { valid, error } = validateVersionName(versionName);
      if (!valid) {
        output.error(error!);
        return 1;
      }
    }
  }

  const uploadStamp = stamp();
  output.spinner('Importing redirects');

  try {
    let result: UploadResult;
    const url = '/v1/bulk-redirects';

    if (filePath.endsWith('.csv')) {
      const csvContent = approvedBytes ?? readFileSync(filePath);
      const fileName = basename(filePath);

      const csvValidation = validateCSVStructure(csvContent.toString());
      if (!csvValidation.valid) {
        output.error(`Invalid CSV: ${csvValidation.error}`);
        return 1;
      }

      const form = new FormData();
      form.append('teamId', teamId || org.id);
      form.append('projectId', project.id);
      form.append('overwrite', String(overwrite));

      if (versionName) {
        form.append('name', versionName);
      }

      form.append(
        'bulkRedirectsFile',
        new Blob([new Uint8Array(csvContent)], { type: 'text/csv' }),
        fileName
      );

      result = await client.fetch(url, {
        method: 'PUT',
        body: form,
      });
    } else {
      const content = approvedBytes
        ? approvedBytes.toString('utf8')
        : readFileSync(filePath, 'utf8');
      let redirects;

      try {
        redirects = JSON.parse(content);
      } catch (_err) {
        output.error('Invalid JSON file format');
        return 1;
      }

      const redirectsValidation = validateRedirectsArray(redirects);
      if (!redirectsValidation.valid) {
        output.error(redirectsValidation.error!);
        return 1;
      }

      const body: Record<string, any> = {
        projectId: project.id,
        redirects,
        overwrite,
      };

      if (teamId) {
        body.teamId = teamId;
      }

      if (versionName) {
        body.versionName = versionName;
      }

      result = await client.fetch(url, {
        method: 'PUT',
        body,
      });
    }
    trackCreatedId(client, 'redirect-version', result.version?.id);

    if (client.nonInteractive) {
      output.stopSpinner();
      const afterUpload = getArgsAfterRedirectsSubcommand(
        client.argv.slice(2),
        subcommandName
      );
      // After a `--force` import, promoting is the step that makes it live, so
      // the suggestion leaves the confirmation to the user rather than
      // adding `--yes`.
      const promoteFlagParts = overwrite
        ? getRedirectGlobalFlagsOnly(afterUpload).filter(
            p => p !== '--yes' && p !== '-y'
          )
        : getRedirectPromoteSuggestionFlags(afterUpload);
      const promoteCmd = getCommandNamePlain(
        `redirects promote ${result.version.id} ${promoteFlagParts.join(' ')}`.trim()
      );
      const jsonOutput: Record<string, unknown> = {
        status: AGENT_STATUS.OK,
        version: {
          id: result.version.id,
          name: result.version.name || result.version.id,
          ...(result.version.redirectCount !== undefined && {
            redirectCount: result.version.redirectCount,
          }),
        },
        ...(result.alias && {
          alias: result.alias,
          testUrl: `https://${result.alias}`,
        }),
        ...(!existingStagingVersion && {
          next: [
            {
              command: promoteCmd,
              when: overwrite
                ? 'Only after the user agrees to make it live: promoting replaces the production redirects with this version'
                : 'To promote this staging version to production',
            },
          ],
        }),
        ...(existingStagingVersion && {
          hint: `Review staged changes with ${withGlobalFlags(client, 'redirects list --staging')} before promoting.`,
        }),
      };
      client.stdout.write(
        `${JSON.stringify(withWarnings(jsonOutput, approvalWarnings), null, 2)}\n`
      );
      return 0;
    }

    output.log(
      `${chalk.cyan('✓')} Redirects imported ${chalk.gray(uploadStamp())}`
    );

    output.spinner('Fetching diff');

    // Fetch the redirects with diff=only to show what was added
    const { redirects } = await getRedirects(client, project.id, {
      teamId,
      versionId: result.version.id,
      diff: 'only',
    });

    const redirectCount = redirects.length;
    output.print(`\n  ${chalk.bold('Summary:')}\n`);
    output.print(
      `    Imported ${redirectCount} redirect${redirectCount === 1 ? '' : 's'}\n`
    );

    if (redirectCount > 0) {
      const added = redirects.filter(r => r.action === '+');
      const deleted = redirects.filter(r => r.action === '-');
      const edited = redirects.filter(r => r.action === '~');

      output.print(`\n  ${chalk.bold('Changes:')}\n`);

      if (added.length > 0) {
        output.print(`    ${chalk.green(`Added: ${added.length}`)}\n`);
      }
      if (deleted.length > 0) {
        output.print(`    ${chalk.red(`Deleted: ${deleted.length}`)}\n`);
      }
      if (edited.length > 0) {
        output.print(`    ${chalk.yellow(`Modified: ${edited.length}`)}\n`);
      }

      output.print(`\n  ${chalk.bold('Redirect changes:')}\n`);

      const displayRedirects = redirects.slice(0, 100);
      const rows: string[][] = displayRedirects.map(redirect => {
        const status = redirect.statusCode || (redirect.permanent ? 308 : 307);
        const action = redirect.action || '+';

        let colorFn: (str: string) => string;
        let actionSymbol: string;

        switch (action) {
          case '+':
            colorFn = chalk.green;
            actionSymbol = '+';
            break;
          case '-':
            colorFn = chalk.red;
            actionSymbol = '-';
            break;
          case '~':
            colorFn = chalk.yellow;
            actionSymbol = '~';
            break;
          default:
            colorFn = (s: string) => s;
            actionSymbol = ' ';
        }

        return [
          colorFn(`${actionSymbol} ${redirect.source}`),
          colorFn(redirect.destination),
          colorFn(status.toString()),
        ];
      });

      output.print(
        formatTable(
          ['Source', 'Destination', 'Status'],
          ['l', 'l', 'l'],
          [{ rows }]
        )
      );

      if (redirectCount > 100) {
        output.print(
          `\n  ${chalk.gray(`... and ${redirectCount - 100} more redirect${redirectCount - 100 === 1 ? '' : 's'}`)}\n`
        );
      }
    }

    if (result.alias) {
      const testUrl = `https://${result.alias}`;
      output.print(
        `\n  ${chalk.bold('Test your changes:')} ${chalk.cyan(testUrl)}\n`
      );
    }

    const newVersionName = result.version.name || result.version.id;
    output.print(
      `  ${chalk.bold('New staging version:')} ${newVersionName}\n\n`
    );

    if (existingStagingVersion) {
      output.warn(
        `There are other staged changes. Please review all changes with ${chalk.cyan('vercel redirects list --staging')} before promoting to production.`
      );
    } else if (!skipPrompts && !client.nonInteractive) {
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
          result.version.id,
          'promote',
          teamId
        );

        output.log(
          `${chalk.cyan('✓')} Version promoted to production ${chalk.gray(promoteStamp())}`
        );
      }
    } else if (!existingStagingVersion && client.nonInteractive) {
      output.print(
        `  Run ${chalk.cyan(`vercel redirects promote ${result.version.id} --yes`)} to promote this staging version to production.\n\n`
      );
    }

    return 0;
  } catch (error: any) {
    output.error(`Failed to import redirects: ${error.message}`);
    return 1;
  }
}

// What people and scripts got before: `action_required` with exit 1 without
// a terminal, exit 0 when they answer no, a piped answer, and yes as the
// default answer.
const IMPORT_LEGACY: LegacyBehavior = {
  stopExitCode: 1,
  stopStatus: 'action_required',
  declineExitCode: 0,
  pipedAnswer: true,
  defaultYes: true,
};

interface OverwriteTarget {
  bytes: Buffer;
  redirectCount: number;
  live?: RedirectVersion;
  staging?: RedirectVersion;
  digest: string;
}

/**
 * The file a `--force` import sends, checked before anyone approves it, with
 * the number of redirects in it and a digest of it and the current versions.
 */
function readOverwriteTarget(
  projectId: string,
  filePath: string,
  versions: RedirectVersion[]
): OverwriteTarget | { error: string } {
  const bytes = readFileSync(filePath);
  const content = bytes.toString('utf8');
  let redirectCount: number;
  if (filePath.endsWith('.csv')) {
    const csvValidation = validateCSVStructure(content);
    if (!csvValidation.valid) {
      return { error: `Invalid CSV: ${csvValidation.error}` };
    }
    redirectCount = content
      .trim()
      .split('\n')
      .slice(1)
      .filter(line => line.trim()).length;
  } else {
    let redirects: unknown;
    try {
      redirects = JSON.parse(content);
    } catch (_err) {
      return { error: 'Invalid JSON file format' };
    }
    const redirectsValidation = validateRedirectsArray(redirects);
    if (!redirectsValidation.valid) {
      return { error: redirectsValidation.error! };
    }
    redirectCount = (redirects as unknown[]).length;
  }
  const live = versions.find(v => v.isLive);
  const staging = versions.find(v => v.isStaging);
  return {
    bytes,
    redirectCount,
    live,
    staging,
    digest: effectsDigest({
      projectId,
      liveVersionId: live?.id ?? null,
      stagingVersionId: staging?.id ?? null,
      file: createHash('sha256').update(new Uint8Array(bytes)).digest('hex'),
    }),
  };
}

function overwriteEffects(
  projectName: string,
  filePath: string,
  target: OverwriteTarget
): string[] {
  const fileName = remoteText(basename(filePath));
  const liveCount = target.live?.redirectCount;
  return [
    `Stages a version of the redirects of project ${projectName} with only the ${plural('redirect', target.redirectCount, true)} in "${fileName}".`,
    liveCount === undefined
      ? 'It replaces all existing redirects.'
      : `It replaces all existing redirects (${plural('redirect', liveCount, true)} ${liveCount === 1 ? 'is' : 'are'} live now).`,
    // The new version holds only the file's redirects, so it doesn't keep
    // what was staged before it.
    ...(target.staging
      ? [
          `It also replaces the staged version ${remoteText(target.staging.name || target.staging.id)} and discards its changes.`,
        ]
      : []),
    'Nothing is live until the version is promoted.',
  ];
}
