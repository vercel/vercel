import chalk from 'chalk';
import type Client from '../../util/client';
import { requireProjectContext } from '../../util/projects/require-project-context';
import output from '../../output-manager';
import {
  outputActionRequired,
  outputAgentError,
  quoteSuggestionToken,
} from '../../util/agent-output';
import {
  AGENT_STATUS,
  AGENT_REASON,
  AGENT_ACTION,
} from '../../util/agent-output-constants';
import { restoreSubcommand } from './command';
import {
  parseSubcommandArgs,
  getArgsAfterRedirectsSubcommand,
  getRedirectGlobalFlagsOnly,
  REDIRECTS_LEGACY,
  validateRedirectVersionIdForApproval,
} from './shared';
import { projectApprovalTarget } from '../routes/shared';
import { validateRequiredArguments } from '../../util/command-arguments';
import { getCommandNamePlain } from '../../util/pkg-name';
import getRedirectVersions from '../../util/redirects/get-redirect-versions';
import updateRedirectVersion from '../../util/redirects/update-redirect-version';
import getRedirects from '../../util/redirects/get-redirects';
import stamp from '../../util/output/stamp';
import plural from 'pluralize';
import { effectsDigest, requireApproval } from '../../util/approval';
import { remoteText } from '../../util/output/remote-text';
import { fetchAllPages, PaginationError } from '../../util/pagination';
import type { Redirect } from '../../util/redirects/get-redirects';
import type { RedirectsTelemetryClient } from '../../util/telemetry/commands/redirects';

export default async function restore(
  client: Client,
  argv: string[],
  telemetry?: RedirectsTelemetryClient
) {
  const parsed = await parseSubcommandArgs(argv, restoreSubcommand);
  if (typeof parsed === 'number') return parsed;

  telemetry?.trackCliOptionConfirmName(parsed.flags['--confirm-name']);
  telemetry?.trackCliFlagYes(parsed.flags['--yes']);

  const error = validateRequiredArguments(parsed.args, ['version-id']);
  if (error) {
    if (client.nonInteractive) {
      const afterRestore = getArgsAfterRedirectsSubcommand(
        client.argv.slice(2),
        'restore'
      );
      const globalFlags =
        getRedirectGlobalFlagsOnly(afterRestore).map(quoteSuggestionToken);
      const listVersionsCmd = getCommandNamePlain(
        `redirects list-versions ${globalFlags.join(' ')}`.trim()
      );
      // The next step names --confirm-name once a person approves, never --yes.
      const restoreFlags = globalFlags.join(' ');
      const restoreCmd = getCommandNamePlain(
        `redirects restore <version-id> ${restoreFlags}`.trim()
      );
      outputActionRequired(
        client,
        {
          status: AGENT_STATUS.ACTION_REQUIRED,
          reason: AGENT_REASON.MISSING_ARGUMENTS,
          action: AGENT_ACTION.MISSING_ARGUMENTS,
          message: `${error} Run ${listVersionsCmd} to list version IDs and names, then ${restoreCmd} (replace <version-id> with a non-live, non-staging version).`,
          next: [
            {
              command: listVersionsCmd,
              when: 'To list redirect version IDs to restore',
            },
            {
              command: restoreCmd,
              when: 'To restore a previous version (substitute version-id)',
            },
          ],
        },
        2
      );
    }
    output.error(error);
    return 2;
  }

  // The project lookup must not run `git` from the checkout before approval.
  client.filesystemOnlyRepoDiscovery = true;
  const link = await requireProjectContext(
    client,
    'redirects',
    parsed.flags['--project']
  );
  if (typeof link === 'number') return link;

  const { project, org } = link;
  const teamId = org.type === 'team' ? org.id : undefined;

  const [versionIdentifier] = parsed.args;

  output.spinner(`Fetching redirect versions for ${chalk.bold(project.name)}`);

  const { versions } = await getRedirectVersions(client, project.id, teamId);

  // An exact ID wins over a version whose name looks like one.
  const version =
    versions.find(v => v.id === versionIdentifier) ??
    versions.find(v => v.name === versionIdentifier);

  if (!version) {
    if (client.nonInteractive) {
      const afterRestore = getArgsAfterRedirectsSubcommand(
        client.argv.slice(2),
        'restore'
      );
      const globalFlags =
        getRedirectGlobalFlagsOnly(afterRestore).map(quoteSuggestionToken);
      const listCmd = getCommandNamePlain(
        `redirects list-versions ${globalFlags.join(' ')}`.trim()
      );
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.VERSION_NOT_FOUND,
          message: `Version with ID or name "${versionIdentifier}" not found. Run ${listCmd} to see available versions.`,
          next: [{ command: listCmd }],
        },
        1
      );
    }
    output.error(
      `Version with ID or name "${versionIdentifier}" not found. Run ${chalk.cyan(
        'vercel redirects list-versions'
      )} to see available versions.`
    );
    return 1;
  }

  if (version.isLive) {
    if (client.nonInteractive) {
      const afterRestore = getArgsAfterRedirectsSubcommand(
        client.argv.slice(2),
        'restore'
      );
      const globalFlags =
        getRedirectGlobalFlagsOnly(afterRestore).map(quoteSuggestionToken);
      const listCmd = getCommandNamePlain(
        `redirects list-versions ${globalFlags.join(' ')}`.trim()
      );
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.VERSION_ALREADY_LIVE,
          message: `Version ${version.name || version.id} is currently live. You cannot restore the live version. Run ${listCmd} to see previous versions you can restore.`,
          next: [{ command: listCmd }],
        },
        1
      );
    }
    output.error(
      `Version ${chalk.bold(
        remoteText(version.name || version.id)
      )} is currently live. You cannot restore the live version.\nRun ${chalk.cyan(
        'vercel redirects list-versions'
      )} to see previous versions you can restore.`
    );
    return 1;
  }

  if (version.isStaging) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.VERSION_IS_STAGING,
          message: `Version ${version.name || version.id} is staged. You can only restore previous (non-staging, non-live) versions.`,
        },
        1
      );
    }
    output.error(
      `Version ${chalk.bold(
        remoteText(version.name || version.id)
      )} is staged. You can only restore previous versions.`
    );
    return 1;
  }

  const versionName = version.name || version.id;

  // An agent's next step names the version by the ID the API returned, so an
  // ID that isn't safe to put in a command is refused for agents.
  if (
    client.isAgent &&
    !validateRedirectVersionIdForApproval(client, version.id)
  ) {
    return 1;
  }

  output.spinner('Fetching changes');
  let restoreRead: Awaited<ReturnType<typeof readRestore>>;
  try {
    restoreRead = await readRestore(
      client,
      project.id,
      teamId,
      version.id,
      versions
    );
  } catch (err) {
    if (err instanceof PaginationError) {
      return incompleteList(client, err.message);
    }
    throw err;
  }
  const { changedRedirects, changeCount, digest } = restoreRead;

  if (changeCount > 0) {
    output.print(`\n${chalk.bold('Changes to be restored:')}\n\n`);

    const displayRedirects = changedRedirects.slice(0, 20);
    for (const redirect of displayRedirects) {
      const status = redirect.statusCode || (redirect.permanent ? 308 : 307);
      const symbol =
        redirect.action === '+'
          ? chalk.green('+')
          : redirect.action === '~'
            ? chalk.yellow('~')
            : chalk.red('-');
      output.print(
        `  ${symbol} ${remoteText(redirect.source)} → ${remoteText(redirect.destination)} (${status})\n`
      );
    }

    if (changeCount > 20) {
      output.print(
        chalk.gray(
          `\n  ... and ${plural('more change', changeCount - 20, true)}\n`
        )
      );
    }

    output.print('\n');
  } else {
    output.print(
      `\n${chalk.gray('No changes detected from current production version.')}\n\n`
    );
  }

  const approval = await requireApproval(
    client,
    restoreSubcommand.consequence,
    {
      kind: 'change',
      action: `restore redirects version ${version.id}`,
      ...projectApprovalTarget(project),
      effects: [
        `Makes version ${version.id} the live redirects of project ${project.name}, immediately.`,
        ...(changeCount > 0
          ? [
              `Makes ${plural('change', changeCount, true)} to the live redirects.`,
            ]
          : []),
      ],
      // An approval covers the version, the live version it replaces, and the
      // changes the preview showed. Promoting first makes it stale.
      digest,
    },
    parsed.flags,
    { legacy: REDIRECTS_LEGACY }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  const updateStamp = stamp();
  output.spinner(`Restoring version ${chalk.bold(remoteText(versionName))}`);

  const { version: newVersion } = await updateRedirectVersion(
    client,
    project.id,
    version.id,
    'restore',
    teamId
  );

  output.log(
    `${chalk.cyan('✓')} Version ${chalk.bold(
      remoteText(newVersion.name || newVersion.id)
    )} restored to production ${chalk.gray(updateStamp())}`
  );

  return 0;
}

const DIFF_PAGE_SIZE = 250;

/**
 * The changes restoring `versionId` makes and their digest, read across every
 * page of the diff. A later page that fails throws `PaginationError`, so an
 * approval never covers part of the changes. The digest also covers the live
 * version, since the diff only carries the restored side of each redirect: a
 * promote that touches a redirect already in the diff would not change it.
 */
async function readRestore(
  client: Client,
  projectId: string,
  teamId: string | undefined,
  versionId: string,
  versions: Awaited<ReturnType<typeof getRedirectVersions>>['versions']
) {
  let diffCount: number | undefined;
  const changedRedirects = await fetchAllPages<Redirect>(async next => {
    const page = next ? Number(next) : 1;
    let response: Awaited<ReturnType<typeof getRedirects>>;
    try {
      response = await getRedirects(client, projectId, {
        teamId,
        versionId,
        diff: 'only',
        diffPage: { page, perPage: DIFF_PAGE_SIZE },
      });
    } catch (err) {
      if (page === 1) {
        throw err;
      }
      throw new PaginationError(
        `Page ${page} of the changes failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    diffCount ??= response.diffCount;
    const { pagination } = response;
    const more = pagination && page < pagination.numPages;
    return { items: response.redirects, next: more ? String(page + 1) : null };
  });
  const live = versions.find(v => v.isLive);
  output.stopSpinner();
  return {
    changedRedirects,
    changeCount: diffCount ?? changedRedirects.length,
    digest: effectsDigest({
      versionId,
      live: live ? { id: live.id, lastModified: live.lastModified } : null,
      changes: changedRedirects,
    }),
  };
}

function incompleteList(client: Client, detail: string): number {
  output.stopSpinner();
  const message = `Couldn't read every change, so nothing was restored. ${detail}`;
  if (client.nonInteractive) {
    outputAgentError(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.API_ERROR,
        message,
      },
      1
    );
  }
  output.error(message);
  return 1;
}
