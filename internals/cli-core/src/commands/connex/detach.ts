import chalk from 'chalk';
import output from '../../output-manager';
import type Client from '../../util/client';
import { validateJsonOutput } from '../../util/output-format';
import { printError } from '../../util/error';
import { selectConnexTeam } from '../../util/connex/select-team';
import { getLinkedProject } from '../../util/projects/link';
import getProjectByNameOrId from '../../util/projects/get-project-by-id-or-name';
import { ProjectNotFound } from '../../util/errors-ts';
import { sanitizeForTerminal } from '../../util/connex/sanitize';
import { packageName } from '../../util/pkg-name';
import { connectorApprovalArgv } from '../../util/connex/approval-argv';
import { requireApproval } from '../../util/approval';
import { getContextName } from '../../util/get-scope';
import { remoteText } from '../../util/output/remote-text';
import { withWarnings } from '../../util/renamed-option';
import { detachSubcommand } from './command';
import type { ConnexClientIdentity, ConnexClientProject } from './types';

export async function detach(
  client: Client,
  args: string[],
  flags: {
    '--project'?: string;
    '--yes'?: boolean;
    '--confirm-name'?: string;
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

  const clientIdOrUid = args[0];
  if (!clientIdOrUid) {
    output.error(
      'Missing connector ID or UID. Usage: vercel connect detach <connector>'
    );
    return 2;
  }

  // These commands only talk to the API, and a run that stops for approval
  // reaches here too, so finding a repository link in an untrusted checkout
  // must not start a `git` process from it (on Windows, a checkout's git.exe).
  client.filesystemOnlyRepoDiscovery = true;

  // Resolve project — explicit --project takes priority over the linked one.
  let projectId: string;
  let projectName: string;
  // The name as the API has it, for `--confirm-name`.
  let projectConfirmName: string;

  const projectFlag = flags['--project'];
  if (projectFlag) {
    await selectConnexTeam(client, 'Select the team that owns this project');
    const team = client.config.currentTeam;

    output.spinner('Looking up project…');
    let resolvedProject;
    try {
      resolvedProject = await getProjectByNameOrId(client, projectFlag, team);
    } catch (err: unknown) {
      output.stopSpinner();
      printError(err, client);
      return 1;
    }
    output.stopSpinner();

    if (resolvedProject instanceof ProjectNotFound) {
      output.error(
        `Project ${chalk.bold(projectFlag)} was not found. Check the name/ID and try again.`
      );
      return 1;
    }

    projectId = resolvedProject.id;
    projectName = sanitizeForTerminal(resolvedProject.name);
    projectConfirmName = resolvedProject.name;
  } else {
    const linked = await getLinkedProject(client);
    if (linked.status === 'error') {
      return linked.exitCode;
    }
    if (linked.status === 'not_linked') {
      output.error(
        `No linked project found. Run \`${packageName} link\` first or pass --project=<name_or_id>.`
      );
      return 1;
    }
    if (linked.org.type === 'team') {
      client.config.currentTeam = linked.org.id;
    } else {
      client.config.currentTeam = undefined;
    }
    projectId = linked.project.id;
    projectName = sanitizeForTerminal(linked.project.name);
    projectConfirmName = linked.project.name;
  }

  // Resolve client identity → canonical id + display name.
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
    printError(err, client);
    return 1;
  }
  output.stopSpinner();

  const displayName = sanitizeForTerminal(
    target.uid || target.name || target.id
  );

  // Pre-fetch existing attachment. If absent, treat as a no-op success.
  let existingAttachment: ConnexClientProject | undefined;
  try {
    existingAttachment = await client.fetch<ConnexClientProject>(
      `/v1/connect/connectors/${encodeURIComponent(target.id)}/projects/${encodeURIComponent(projectId)}`
    );
  } catch (err: unknown) {
    const status = (err as { status?: number }).status;
    if (status !== 404) {
      printError(err, client);
      return 1;
    }
  }

  if (!existingAttachment) {
    if (asJson) {
      client.stdout.write(
        `${JSON.stringify(
          {
            clientId: target.id,
            uid: target.uid,
            projectId,
            unchanged: true,
          },
          null,
          2
        )}\n`
      );
      return 0;
    }
    output.log(
      `Connector ${chalk.bold(displayName)} is not attached to ${chalk.bold(
        projectName
      )}. Nothing to do.`
    );
    return 0;
  }

  // `--json` never prompts: without an approval it stops, as it did before.
  if (asJson) {
    client.nonInteractive = true;
  }
  const envs = existingAttachment.environments ?? [];
  const approval = await requireApproval(
    client,
    detachSubcommand.consequence,
    {
      kind: 'remove',
      // Reads as `Remove connector from project my-app?`: the project is what
      // the connector comes off, and it may come from the link.
      noun: 'connector from project',
      label: 'Project',
      target: projectConfirmName,
      team: () => getContextName(client),
      effects: [
        `Detaches connector ${remoteText(target.uid || target.name || target.id)} from project ${remoteText(projectConfirmName)}${
          envs.length > 0 ? ` (${envs.join(', ')})` : ''
        }.`,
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
        detachSubcommand,
        clientIdOrUid,
        target.id
      ),
    }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  // Detach.
  output.spinner('Detaching project…');
  try {
    await client.fetch<unknown>(
      `/v1/connect/connectors/${encodeURIComponent(target.id)}/projects/${encodeURIComponent(projectId)}`,
      { method: 'DELETE' }
    );
  } catch (err: unknown) {
    output.stopSpinner();
    const status = (err as { status?: number }).status;
    if (status === 403) {
      output.error(
        `You don't have permission to detach projects on this team. Owner or Member role required.`
      );
      return 1;
    }
    if (status === 404) {
      // Race: the attachment disappeared between pre-fetch and DELETE. Treat as success.
      if (asJson) {
        client.stdout.write(
          `${JSON.stringify(
            {
              clientId: target.id,
              uid: target.uid,
              projectId,
              unchanged: true,
            },
            null,
            2
          )}\n`
        );
        return 0;
      }
      output.log(
        `Connector ${chalk.bold(displayName)} is not attached to ${chalk.bold(
          projectName
        )}. Nothing to do.`
      );
      return 0;
    }
    printError(err, client);
    return 1;
  }
  output.stopSpinner();

  if (asJson) {
    client.stdout.write(
      `${JSON.stringify(
        withWarnings(
          {
            clientId: target.id,
            uid: target.uid,
            projectId,
            detached: true,
          },
          approval.warnings
        ),
        null,
        2
      )}\n`
    );
    return 0;
  }

  output.success(
    `Detached connector ${chalk.bold(displayName)} from ${chalk.bold(projectName)}.`
  );
  return 0;
}
