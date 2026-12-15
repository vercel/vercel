import chalk from 'chalk';
import output from '../../output-manager';
import type Client from '../../util/client';
import stamp from '../../util/output/stamp';
import { removeFromGroupSubcommand } from './command';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { parseArguments } from '../../util/get-args';
import { printError } from '../../util/error';
import { isAPIError } from '../../util/errors-ts';
import {
  ensureMicrofrontendsContext,
  fetchMicrofrontendsGroups,
} from './utils';
import {
  requireApproval,
  trackApprovalOutcome,
  type ApprovalResult,
} from '../../util/approval';
import { remoteText } from '../../util/output/remote-text';
import type { MicrofrontendsTelemetryClient } from '../../util/telemetry/commands/microfrontends';

export default async function removeFromGroup(
  client: Client,
  telemetry: MicrofrontendsTelemetryClient
): Promise<number> {
  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(
    removeFromGroupSubcommand.options
  );
  try {
    parsedArgs = parseArguments(client.argv.slice(2), flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }

  const { flags } = parsedArgs;
  const autoConfirm = !!flags['--yes'];
  const confirmName = flags['--confirm-name'] as string | undefined;
  telemetry.trackCliOptionConfirmName(confirmName);
  telemetry.trackCliFlagYes(autoConfirm);
  if (client.isAgent || confirmName !== undefined) {
    // These runs find the link before anyone approves, so they read files
    // instead of running a `git` from the checkout.
    client.filesystemOnlyRepoDiscovery = true;
  }
  // `--yes` links the directory without asking, as before. An agent's `--yes`
  // doesn't approve, so an agent needs a link already.
  const context = await ensureMicrofrontendsContext(client, {
    autoConfirm: autoConfirm && !client.isAgent,
    requireExistingLink: client.isAgent,
  });
  if (typeof context === 'number') {
    return context;
  }

  const { project, team } = context;
  const teamSlug = team.slug;

  const groupsResponse = await fetchMicrofrontendsGroups(client, team.id);

  const { groups } = groupsResponse;

  const projectGroup = groups.find(g =>
    g.projects.some(p => p.id === project.id)
  );

  if (!projectGroup) {
    output.error(
      `Project "${project.name}" is not part of any microfrontends group.`
    );
    return 1;
  }

  // Default apps cannot be removed from a group
  const projectEntry = projectGroup.projects.find(p => p.id === project.id);
  if (projectEntry?.microfrontends?.isDefaultApp) {
    output.error(
      `Project "${project.name}" is the default app for group "${projectGroup.group.name}" and cannot be removed. To remove it, first change the default app in the dashboard.`
    );
    return 1;
  }

  const groupName = projectGroup.group.name;
  const config = projectGroup.config;
  const isReferencedInConfig = !!config?.applications?.[project.name];
  const approve = (): Promise<ApprovalResult> =>
    requireApproval(
      client,
      removeFromGroupSubcommand.consequence,
      {
        kind: 'remove',
        noun: 'project',
        target: project.name,
        team: teamSlug,
        effects: [
          `Removes project ${project.name} from microfrontends group ${remoteText(groupName)}. It's no longer part of the composed application.`,
          ...(isReferencedInConfig
            ? [
                `microfrontends.json still lists ${project.name}, so the group's other projects fail to deploy until it's updated.`,
              ]
            : []),
        ],
      },
      flags,
      {
        legacy: {
          stopExitCode: 1,
          stopStatus: 'action_required',
          declineExitCode: 0,
        },
      }
    );

  // Agents and `--confirm-name` approve here, and so does a script without a
  // confirmation stop here, where it stopped before. People and `--yes` keep
  // the questions below.
  if (
    client.isAgent ||
    confirmName !== undefined ||
    (client.nonInteractive && !autoConfirm)
  ) {
    const approval = await approve();
    if (!approval.approved) {
      return approval.exitCode;
    }
    return removeProject(client, project, teamSlug, groupName, {
      isReferencedInConfig,
    });
  }

  output.log(
    `Removing project ${chalk.bold(project.name)} from microfrontends group ${chalk.bold(projectGroup.group.name)} on ${chalk.bold(teamSlug)}.`
  );
  output.log(
    `After removal, "${project.name}" will no longer be a child app in the group and will not be part of the composed application.`
  );

  // Warn and confirm if the microfrontends.json config still references this
  // project. This question stays the command's own, as before.
  if (isReferencedInConfig) {
    output.log('');
    output.warn(
      `The microfrontends.json configuration still contains an entry for "${project.name}".`
    );
    output.warn(
      `Removing this project will cause other microfrontends projects in the group to fail deploying until the configuration is updated.`
    );

    if (!autoConfirm) {
      if (!client.stdin.isTTY) {
        trackApprovalOutcome(
          client,
          removeFromGroupSubcommand.consequence,
          'stopped'
        );
        output.error(
          'Cannot remove a project that is still referenced in microfrontends.json in non-interactive mode.'
        );
        return 1;
      }
      output.log('');
      const configConfirmed = await client.input.confirm(
        `Remove "${project.name}" even though it is still referenced in microfrontends.json?`,
        false
      );
      if (!configConfirmed) {
        trackApprovalOutcome(
          client,
          removeFromGroupSubcommand.consequence,
          'declined'
        );
        output.log('Aborted.');
        return 0;
      }
    }
  }

  output.log('');

  if (autoConfirm) {
    // `--yes` still works for people and scripts, with a deprecation warning.
    const approval = await approve();
    if (!approval.approved) {
      return approval.exitCode;
    }
  } else {
    // People get the removal question they got before, and its outcome is
    // recorded here.
    if (!client.stdin.isTTY) {
      trackApprovalOutcome(
        client,
        removeFromGroupSubcommand.consequence,
        'stopped'
      );
      output.error(
        'This command must be run interactively to confirm removal.'
      );
      return 1;
    }
    const confirmed = await client.input.confirm(
      `Remove "${project.name}" from "${groupName}"?`,
      false
    );
    if (!confirmed) {
      trackApprovalOutcome(
        client,
        removeFromGroupSubcommand.consequence,
        'declined'
      );
      output.log('Aborted.');
      return 0;
    }
    trackApprovalOutcome(
      client,
      removeFromGroupSubcommand.consequence,
      'prompt'
    );
  }

  return removeProject(client, project, teamSlug, groupName, {
    isReferencedInConfig,
  });
}

async function removeProject(
  client: Client,
  project: { id: string; name: string },
  teamSlug: string,
  groupName: string,
  { isReferencedInConfig }: { isReferencedInConfig: boolean }
): Promise<number> {
  const removeStamp = stamp();
  output.spinner('Removing project from microfrontends group…');

  try {
    await client.fetch(
      `/v10/projects/${project.id}/microfrontends?teamId=${teamSlug}`,
      {
        method: 'PATCH',
        body: {
          enabled: false,
        },
      }
    );
  } catch (error) {
    output.stopSpinner();
    if (isAPIError(error) && error.status === 403) {
      output.error(
        'You must be an Owner to create or modify microfrontends groups.'
      );
      return 1;
    }
    printError(error);
    return 1;
  }

  output.stopSpinner();

  output.success(
    `Project "${project.name}" removed from group "${groupName}" ${chalk.gray(removeStamp())}`
  );
  if (isReferencedInConfig) {
    output.log(
      `Remember to remove "${project.name}" from your microfrontends.json configuration.`
    );
  }

  return 0;
}
