import chalk from 'chalk';
import type Client from '../../util/client';
import { requireProjectContext } from '../../util/projects/require-project-context';
import output from '../../output-manager';
import {
  outputActionRequired,
  outputAgentError,
} from '../../util/agent-output';
import {
  AGENT_STATUS,
  AGENT_REASON,
  AGENT_ACTION,
} from '../../util/agent-output-constants';
import { removeSubcommand } from './command';
import {
  parseSubcommandArgs,
  buildRedirectsSuggestionFlags,
  getArgsAfterRedirectsSubcommand,
  getRedirectGlobalFlagsOnly,
  getRedirectPromoteSuggestionFlags,
  REDIRECTS_LEGACY,
  withGlobalFlags,
} from './shared';
import { projectApprovalTarget } from '../routes/shared';
import { validateRequiredArguments } from '../../util/command-arguments';
import { getCommandNamePlain } from '../../util/pkg-name';
import deleteRedirects from '../../util/redirects/delete-redirects';
import getRedirects, {
  type Redirect,
} from '../../util/redirects/get-redirects';
import getRedirectVersions, {
  type RedirectVersion,
} from '../../util/redirects/get-redirect-versions';
import updateRedirectVersion from '../../util/redirects/update-redirect-version';
import { fetchAllPages, PaginationError } from '../../util/pagination';
import { effectsDigest, requireApproval } from '../../util/approval';
import { remoteText } from '../../util/output/remote-text';
import { printNextSteps } from '../../util/output/next-steps';
import { withWarnings } from '../../util/renamed-option';
import type { RedirectsTelemetryClient } from '../../util/telemetry/commands/redirects';
import stamp from '../../util/output/stamp';

export default async function remove(
  client: Client,
  argv: string[],
  telemetry?: RedirectsTelemetryClient
) {
  const parsed = await parseSubcommandArgs(argv, removeSubcommand);
  if (typeof parsed === 'number') return parsed;

  telemetry?.trackCliOptionConfirmName(parsed.flags['--confirm-name']);
  telemetry?.trackCliOptionEffectsDigest(parsed.flags['--effects-digest']);
  telemetry?.trackCliFlagYes(parsed.flags['--yes']);

  const error = validateRequiredArguments(parsed.args, ['source']);
  if (error) {
    if (client.nonInteractive) {
      // The next step names --confirm-name once a person approves, never --yes.
      const flagParts = buildRedirectsSuggestionFlags(
        client.argv.slice(2),
        'remove',
        { ensureYes: false }
      ).filter(flag => flag !== '--yes' && flag !== '-y');
      const cmd = getCommandNamePlain(
        `redirects remove <source> ${flagParts.join(' ')}`.trim()
      );
      outputActionRequired(
        client,
        {
          status: AGENT_STATUS.ACTION_REQUIRED,
          reason: AGENT_REASON.MISSING_ARGUMENTS,
          action: AGENT_ACTION.MISSING_ARGUMENTS,
          message: `${error} Run: ${cmd}`,
          next: [{ command: cmd, when: 'to remove a redirect' }],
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

  const [source] = parsed.args;

  output.spinner('Fetching redirect information');
  let redirectToRemove: Redirect | undefined;
  let removedFrom: RedirectVersion | undefined;
  // The search reads the staged version when there is one, so the redirects
  // to point people at are the staged ones.
  const listCommand = () =>
    removedFrom?.isStaging ? 'redirects list --staging' : 'redirects list';
  try {
    ({ redirect: redirectToRemove, version: removedFrom } = await findTarget(
      client,
      project.id,
      teamId,
      source
    ));
  } catch (err) {
    if (err instanceof PaginationError) {
      return incompleteList(client, err.message);
    }
    throw err;
  }
  output.stopSpinner();

  if (!redirectToRemove) {
    if (client.nonInteractive) {
      const afterRemove = getArgsAfterRedirectsSubcommand(
        client.argv.slice(2),
        'remove'
      );
      const globalFlags = getRedirectGlobalFlagsOnly(afterRemove);
      const listCmd = getCommandNamePlain(
        `${listCommand()} ${globalFlags.join(' ')}`.trim()
      );
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.REDIRECT_NOT_FOUND,
          message: `Redirect with source "${source}" not found. Run ${listCmd} to see available redirects.`,
          next: [{ command: listCmd }],
        },
        1
      );
    }
    output.error(
      `Redirect with source "${source}" not found. Run ${chalk.cyan(
        getCommandNamePlain(listCommand())
      )} to see available redirects.`
    );
    return 1;
  }

  const status = statusOf(redirectToRemove);
  output.print(`\n  ${chalk.bold('Removing redirect:')}\n`);
  output.print(
    `    ${chalk.cyan(remoteText(redirectToRemove.source))} → ${chalk.cyan(remoteText(redirectToRemove.destination))}\n`
  );
  output.print(`    Status: ${status}\n\n`);

  // The source and destination are free text that anyone who can edit the
  // project's redirects sets, so they are only shown. `--confirm-name` names
  // the project, and the digest ties an agent's approval to this redirect.
  const digest = redirectDigest(project.id, removedFrom, redirectToRemove);
  const approval = await requireApproval(
    client,
    removeSubcommand.consequence,
    {
      kind: 'change',
      action: 'remove a redirect',
      ...projectApprovalTarget(project),
      effects: [
        `Stages the removal of redirect "${remoteText(redirectToRemove.source)}" (to "${remoteText(redirectToRemove.destination)}", ${status}) for project ${project.name}.`,
        'Nothing is live until the staged changes are promoted.',
      ],
      digest,
    },
    parsed.flags,
    { legacy: REDIRECTS_LEGACY }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  // Whether this will be the only staged change, for the offer to promote.
  // Read after the approval: someone else's change staged meanwhile must not
  // be promoted along with this one.
  const { versions } = await getRedirectVersions(client, project.id, teamId);
  const existingStagingVersion = versions.find(v => v.isStaging);

  const removeStamp = stamp();
  output.spinner(`Removing redirect for ${chalk.bold(remoteText(source))}`);

  const { alias, version } = await deleteRedirects(
    client,
    project.id,
    [source],
    teamId
  );

  if (client.nonInteractive) {
    output.stopSpinner();
    const testUrl = alias
      ? source.startsWith('/')
        ? `https://${alias}${source}`
        : `https://${alias}`
      : undefined;
    const afterRemove = getArgsAfterRedirectsSubcommand(
      client.argv.slice(2),
      'remove'
    );
    const promoteFlagParts = getRedirectPromoteSuggestionFlags(afterRemove);
    const promoteCmd = getCommandNamePlain(
      `redirects promote ${version.id} ${promoteFlagParts.join(' ')}`.trim()
    );
    const jsonOutput: Record<string, unknown> = {
      status: AGENT_STATUS.OK,
      removed: { source },
      version: { id: version.id, name: version.name || version.id },
      ...(alias && { alias, testUrl }),
      ...(!existingStagingVersion && {
        next: [
          {
            command: promoteCmd,
            when: 'To promote this staging version to production',
          },
        ],
      }),
      ...(existingStagingVersion && {
        hint: `Review staged changes with ${withGlobalFlags(client, 'redirects list --staging')} before promoting.`,
      }),
    };
    client.stdout.write(
      `${JSON.stringify(withWarnings(jsonOutput, approval.warnings), null, 2)}\n`
    );
    return 0;
  }

  output.log(
    `${chalk.cyan('✓')} Redirect removed ${chalk.gray(removeStamp())}`
  );

  if (alias) {
    const testUrl = source.startsWith('/')
      ? `https://${alias}${source}`
      : `https://${alias}`;
    output.print(
      `\n  ${chalk.bold('Test your changes:')} ${chalk.cyan(remoteText(testUrl))}\n`
    );
    output.print(
      `  This URL should no longer redirect to the above destination.\n`
    );
  }

  const versionName = version.name || version.id;
  output.print(
    `  ${chalk.bold('New staging version:')} ${remoteText(versionName)}\n\n`
  );

  if (!existingStagingVersion) {
    // Promoting is offered to a person who answered the approval prompt, and
    // to legacy `--yes` runs as before. An approval given with
    // `--confirm-name` covered staging the removal, not going live, so those
    // runs get the command to promote instead of a prompt.
    if (client.isAgent || (!approval.prompted && !parsed.flags['--yes'])) {
      const promoteCmd = withGlobalFlags(
        client,
        `redirects promote ${version.id}`
      );
      printNextSteps([
        {
          label: 'To promote this staging version to production, run',
          command: promoteCmd,
        },
      ]);
      return 0;
    }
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
    output.warning(
      `There are other staged changes. Review them with ${chalk.cyan('vercel redirects list --staging')} before promoting to production.`
    );
  }

  return 0;
}

function statusOf(redirect: Redirect): number {
  return redirect.statusCode || (redirect.permanent ? 308 : 307);
}

/**
 * A digest of the redirect an approval removes and the version it is removed
 * from, so an edit to the redirect, or any newly staged change, makes it stale.
 */
function redirectDigest(
  projectId: string,
  version: RedirectVersion | undefined,
  redirect: Redirect
): string {
  return effectsDigest({
    projectId,
    version: version
      ? { id: version.id, lastModified: version.lastModified }
      : null,
    source: redirect.source,
    destination: redirect.destination,
    statusCode: statusOf(redirect),
    caseSensitive: redirect.caseSensitive ?? false,
  });
}

/**
 * The version a removal acts on and the redirect in it. The API removes from
 * the staged version when there is one and production otherwise, while a read
 * without a version returns production, so the staged version is read by ID.
 */
async function findTarget(
  client: Client,
  projectId: string,
  teamId: string | undefined,
  source: string
): Promise<{ version?: RedirectVersion; redirect?: Redirect }> {
  const { versions } = await getRedirectVersions(client, projectId, teamId);
  const version =
    versions.find(v => v.isStaging) ?? versions.find(v => v.isLive);
  const redirect = await findRedirect(client, projectId, teamId, source, {
    versionId: version?.isStaging ? version.id : undefined,
  });
  return { version, redirect };
}

/**
 * The redirect whose source is exactly `source`, read across every page of
 * the search for it. A page that fails throws, so a missing redirect is never
 * reported from a partial list.
 */
async function findRedirect(
  client: Client,
  projectId: string,
  teamId: string | undefined,
  source: string,
  { versionId }: { versionId?: string } = {}
): Promise<Redirect | undefined> {
  const redirects = await fetchAllPages<Redirect>(async next => {
    const page = next ? Number(next) : 1;
    let response: Awaited<ReturnType<typeof getRedirects>>;
    try {
      response = await getRedirects(client, projectId, {
        teamId,
        search: source,
        page,
        versionId,
      });
    } catch (err) {
      if (page === 1) {
        throw err;
      }
      throw new PaginationError(
        `Page ${page} of the search failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    const { redirects, pagination } = response;
    const more = pagination && page < pagination.numPages;
    return { items: redirects, next: more ? String(page + 1) : null };
  });
  return redirects.find(r => r.source === source);
}

function incompleteList(client: Client, detail: string): number {
  output.stopSpinner();
  const message = `Couldn't read every redirect, so nothing was removed. ${detail}`;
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
