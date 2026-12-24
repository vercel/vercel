import chalk from 'chalk';
import output from '../../output-manager';
import type Client from '../../util/client';
import { validateJsonOutput } from '../../util/output-format';
import { sanitizeForTerminal } from '../../util/connex/sanitize';
import { selectConnexTeam } from '../../util/connex/select-team';
import { connectorApprovalArgv } from '../../util/connex/approval-argv';
import { effectsDigest, requireApproval } from '../../util/approval';
import { remoteText } from '../../util/output/remote-text';
import { withWarnings } from '../../util/renamed-option';
import { fetchAllPages } from '../../util/pagination';
import { removeSubcommand } from './command';
import type {
  ConnexClientIdentity,
  ConnexClientProject,
  ConnexClientProjectListResponse,
} from './types';

export async function remove(
  client: Client,
  args: string[],
  flags: {
    '--yes'?: boolean;
    '--confirm-name'?: string;
    '--effects-digest'?: string;
    '--disconnect-all'?: boolean;
    '--format'?: string;
    '--json'?: boolean;
  }
): Promise<number> {
  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  // What people and scripts got before this command took an approval: `--json`
  // without `--yes` stops here, before any request. Agents and a run that
  // passes the new `--confirm-name` go on to the approval below.
  if (
    asJson &&
    !flags['--yes'] &&
    flags['--confirm-name'] === undefined &&
    !client.isAgent
  ) {
    output.error('--json requires --yes to skip confirmation prompts');
    return 2;
  }

  const disconnectAll = !!flags['--disconnect-all'];

  const clientIdOrUid = args[0];
  if (!clientIdOrUid) {
    output.error(
      'Missing connector ID or UID. Usage: vercel connect delete <connector>'
    );
    return 2;
  }

  // These commands only talk to the API, and a run that stops for approval
  // reaches here too, so finding a repository link in an untrusted checkout
  // must not start a `git` process from it (on Windows, a checkout's git.exe).
  client.filesystemOnlyRepoDiscovery = true;
  await selectConnexTeam(client, 'Select the team for this connector');

  output.spinner('Retrieving connector…');
  let target: ConnexClientIdentity;
  try {
    target = await client.fetch<ConnexClientIdentity>(
      `/v1/connect/connectors/${encodeURIComponent(clientIdOrUid)}`
    );
  } catch (err: unknown) {
    output.stopSpinner();
    const status = (err as { status?: number }).status;
    if (status === 404) {
      output.error(`No connector found for ${chalk.bold(clientIdOrUid)}.`);
      return 1;
    }
    output.error(
      `Failed to look up ${chalk.bold(clientIdOrUid)}: ${(err as Error).message}`
    );
    return 1;
  }
  output.stopSpinner();

  const displayName = sanitizeForTerminal(target.uid || target.id);

  let projectLinks: ConnexClientProject[];
  try {
    output.spinner('Checking connected projects…');
    const projectsPath = `/v1/connect/connectors/${encodeURIComponent(target.id)}/projects`;
    // Every page: the delete disconnects every project, so the preview and
    // its digest must name every one, the same for agents and people, and a
    // list that can't be read whole stops here. A person or script passing
    // `--yes` without a digest sees no preview, so it reads once, as before.
    const legacyYes =
      !client.isAgent &&
      Boolean(flags['--yes']) &&
      flags['--effects-digest'] === undefined;
    projectLinks = legacyYes
      ? ((await client.fetch<ConnexClientProjectListResponse>(projectsPath))
          .projects ?? [])
      : await fetchAllPages(async next => {
          const query = next ? `?cursor=${encodeURIComponent(next)}` : '';
          const res = await client.fetch<ConnexClientProjectListResponse>(
            `${projectsPath}${query}`
          );
          return { items: res.projects ?? [], next: res.cursor || null };
        });
  } catch (err: unknown) {
    output.stopSpinner();
    output.error(
      `Failed to list connected projects for ${chalk.bold(displayName)}: ${(err as Error).message}`
    );
    return 1;
  }
  output.stopSpinner();

  const count = projectLinks.length;
  if (count > 0 && !disconnectAll) {
    const plural = count === 1 ? 'project' : 'projects';
    output.error(
      `Cannot delete connector ${chalk.bold(displayName)} while it has ${count} connected ${plural}. Please disconnect any projects using this connector first or use the \`--disconnect-all\` option.`
    );
    return 1;
  }

  // `--json` never prompts: without an approval it stops, as it did before.
  if (asJson) {
    client.nonInteractive = true;
  }
  const approval = await requireApproval(
    client,
    removeSubcommand.consequence,
    {
      kind: 'delete',
      noun: 'connector',
      identifier: 'ID',
      target: target.id,
      // Disconnecting projects acts on a set, so an agent's continuation must
      // carry this: it can't disconnect projects connected after the preview.
      ...(count > 0 && {
        digest: effectsDigest({
          connectorId: target.id,
          projectIds: projectLinks.map(link => link.projectId).sort(),
        }),
      }),
      effects: [
        `Deletes connector ${remoteText(target.uid || target.id)}.`,
        ...(count > 0
          ? [
              `Disconnects ${count} connected ${count === 1 ? 'project' : 'projects'}.`,
            ]
          : []),
        'This cannot be undone.',
      ],
    },
    flags,
    {
      // What people and scripts got before: an error and no JSON without a
      // terminal (exit 1; `--json` without approval already stopped above
      // with exit 2), and exit 0 when they answer no.
      legacy: {
        stopExitCode: 1,
        stopStatus: false,
        declineExitCode: 0,
      },
      argv: connectorApprovalArgv(
        client.argv,
        removeSubcommand,
        clientIdOrUid,
        target.id
      ),
    }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  try {
    output.spinner('Deleting connector…');
    await client.fetch<unknown>(
      `/v1/connect/connectors/${encodeURIComponent(target.id)}`,
      { method: 'DELETE' }
    );
  } catch (err: unknown) {
    output.stopSpinner();
    output.error(
      `A problem occurred when attempting to delete ${chalk.bold(displayName)}: ${(err as Error).message}`
    );
    return 1;
  }
  output.stopSpinner();

  if (asJson) {
    client.stdout.write(
      `${JSON.stringify(
        withWarnings(
          { id: target.id, uid: target.uid, removed: true },
          approval.warnings
        ),
        null,
        2
      )}\n`
    );
    return 0;
  }

  output.success(`Connector ${chalk.bold(displayName)} successfully deleted.`);
  return 0;
}
